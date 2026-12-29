/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { IChatMLFetcher } from '../../../platform/chat/common/chatMLFetcher';
import { IConfigurationService } from '../../../platform/configuration/common/configurationService';
import { IDomainService } from '../../../platform/endpoint/common/domainService';
import { IChatModelInformation, ModelSupportedEndpoint } from '../../../platform/endpoint/common/endpointProvider';
import { ILogService } from '../../../platform/log/common/logService';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';
import { IChatEndpoint, IEndpointBody } from '../../../platform/networking/common/networking';

import { IChatWebSocketManager } from '../../../platform/networking/node/chatWebSocketManager';
import { IExperimentationService } from '../../../platform/telemetry/common/nullExperimentationService';
import { ITokenizerProvider } from '../../../platform/tokenizer/node/tokenizer';
import { IInstantiationService } from '../../../util/vs/platform/instantiation/common/instantiation';
import { BYOKModelCapabilities } from '../common/byokProvider';
import { fitImagesToRequestBudget } from '../common/requestImageBudget';
import { OpenAIEndpoint } from '../node/openAIEndpoint';
import { AbstractOpenAICompatibleLMProvider, LanguageModelChatConfiguration, OpenAICompatibleLanguageModelChatInformation } from './abstractLanguageModelChatProvider';
import { IBYOKStorageService } from './byokStorageService';
import * as vscode from 'vscode';
import { CancellationToken, LanguageModelChatMessage, LanguageModelChatMessage2, LanguageModelResponsePart2, PrepareLanguageModelChatModelOptions, Progress, ProvideLanguageModelChatResponseOptions } from 'vscode';
import { byokKnownModelsToAPIInfoWithEffort } from './byokModelInfo';
import { DisposableStore } from '../../../util/vs/base/common/lifecycle';
import { ARNI_CHOOSE_IMAGE_KIND_COMMAND, ArniImageKinds } from './arniImageKind';
import { ARNI_IMAGE_TOOL, ArniImageTool } from './arniImageTool';
import { IArniBudgetError, isNonRetryableBYOKError, parseArniBudgetError } from '../common/byokErrorPolicy';
import { ARNI_EXCHANGE_WEB_SEARCH_SESSION_COMMAND, exchangeArniWebSearchSession } from './arniWebSearchSession';

interface ArniBudgetWindow {
	usedMicros: number;
	limitMicros: number;
	requests: number;
	requestLimit: number;
	resetsAt: string | null;
}

interface ArniModelBonus {
	readonly balanceMicros: number;
	readonly expiresAt: string;
	readonly expired?: boolean;
}

function activeModelBonus(bonus: ArniModelBonus | null | undefined): ArniModelBonus | undefined {
	return bonus && !bonus.expired && bonus.balanceMicros > 0 && Date.parse(bonus.expiresAt) > Date.now() ? bonus : undefined;
}

interface ArniTariffPlan {
	readonly id: string;
	readonly title: string;
	readonly active?: boolean;
	readonly paidUntil: string | null;
	readonly periodEndsAt: string | null;
	readonly periodLeftMicros: number;
	readonly periodGrantedMicros: number;
	readonly amazonLeftMicros: number;
	readonly amazonGrantedMicros?: number;
}

function activeArniPlan(plan: ArniTariffPlan | null | undefined): ArniTariffPlan | undefined {
	if (!plan) { return undefined; }
	const active = typeof plan.active === 'boolean' ? plan.active : Boolean(plan.paidUntil && Date.parse(plan.paidUntil) > Date.now());
	return active ? plan : undefined;
}

interface ArniBudget {
	enabled: boolean;
	expired: boolean;
	limitsEnabled?: boolean;
	balanceMicros: number;
	validUntil: string;
	fiveHour: ArniBudgetWindow;
	weekly: ArniBudgetWindow;
	bonus?: ArniModelBonus | null;
}

type ArniBillingRates = Partial<Record<'RUB' | 'KZT', number | null>>;

interface ArniAccount {
	budget?: ArniBudget | null;
	tariffPlan?: ArniTariffPlan | null;
	plansOpen?: boolean;
	freeSteps?: { used: number; limit: number; remaining: number; resetsAt: string; total: number };
	billingRates?: ArniBillingRates;
}

interface OpenRouterModelData {
	id: string;
	name: string;
	arni_provider?: 'bedrock' | 'openrouter';
	arni_free?: boolean;
	arni_bonus?: ArniModelBonus;
	/** The backend recommends this model; the picker leads with it. */
	arni_recommended?: boolean;
	arni_cache?: 'explicit' | 'automatic';
	/** Red means the API will hand this free model's requests to another free model. */
	arni_traffic?: 'green' | 'yellow' | 'red' | 'unknown';
	pricing?: { prompt?: string; completion?: string };
	supported_parameters?: string[];
	architecture?: {
		input_modalities?: string[];
	};
	/**
	 * The model's actual maximum context window, independent of which provider
	 * OpenRouter ranks highest. Prefer this over `top_provider.context_length`,
	 * which only reflects the primary provider and can be far smaller for
	 * multi-provider models.
	 * @see https://openrouter.ai/docs/guides/overview/models
	 */
	context_length?: number;
	top_provider: {
		context_length: number;
		/** Maximum tokens the primary provider will produce in a response. */
		max_completion_tokens?: number;
	};
}

/**
 * Fallback output-token budget used only when OpenRouter does not report
 * `top_provider.max_completion_tokens` for a model. The value is heuristic — most
 * tool-capable models do report an explicit budget, in which case this is unused.
 */
const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;
// vercel.app is blocked in Russia; api.arnion.ru is a proxy in Russia that
// forwards to the Vercel backend (arni-backend/deploy/ru-proxy).
const DEFAULT_ARNI_BACKEND_ORIGIN = 'https://api.arnion.ru';

/**
 * Backends tried in order when the user has not set their own `arni.backendUrl`:
 * the Russian proxy first, then Vercel directly, which works abroad and over VPN.
 */
const ARNI_BACKEND_ORIGINS = [DEFAULT_ARNI_BACKEND_ORIGIN, 'https://arni-backend.vercel.app'] as const;

/**
 * Normalize `arni.backendUrl` to the origin. The setting default is the
 * origin; some callers historically stored a trailing `/api`.
 */
export function resolveArniBackendOrigin(backendUrl: string | undefined): string {
	const raw = (backendUrl && backendUrl.trim()) || DEFAULT_ARNI_BACKEND_ORIGIN;
	return raw.replace(/\/+$/, '').replace(/\/api$/i, '');
}

/** OpenAI-compatible Arni proxy base (`…/api`), used for `/chat/completions`. */
export function resolveArniApiBaseUrl(backendUrl: string | undefined): string {
	return `${resolveArniBackendOrigin(backendUrl)}/api`;
}

/** Context key with the catalog ids the backend marks `arni_recommended`; mirrored in the workbench model picker. */
const ARNI_RECOMMENDED_MODELS_CONTEXT_KEY = 'arni.recommendedModels';

/** Free OpenRouter coding/agent models, preferred first for Arni's default picker. */
export const PREFERRED_FREE_OPENROUTER_MODELS = [
	'nvidia/nemotron-3-ultra-550b-a55b:free',
	'poolside/laguna-s-2.1:free',
	'cohere/north-mini-code:free',
	'nex-agi/nex-n2.5-mini:free',
] as const;

export const DEFAULT_OPENROUTER_MODEL_ID = PREFERRED_FREE_OPENROUTER_MODELS[0];

export interface OpenRouterTrafficModel {
	readonly id: string;
	readonly arni_default?: boolean;
	readonly arni_traffic?: 'green' | 'yellow' | 'red' | 'unknown';
}

/**
 * The model a new chat should start on. Without traffic lights this stays the
 * historical default. A red light moves to the next preferred model that is not red.
 */
export function preferredDefaultModelId(models: readonly OpenRouterTrafficModel[]): string {
	const managedDefault = models.find(model => model.arni_default)?.id;
	if (managedDefault) {
		return managedDefault;
	}
	if (!models.some(model => model.arni_traffic)) {
		return DEFAULT_OPENROUTER_MODEL_ID;
	}
	for (const id of PREFERRED_FREE_OPENROUTER_MODELS) {
		const model = models.find(item => item.id === id);
		if (model && model.arni_traffic !== 'red') {
			return id;
		}
	}
	return DEFAULT_OPENROUTER_MODEL_ID;
}

/**
 * A usage row's model. When the API replaced a busy free model, the row names both,
 * so the user sees why the answer came from a model they did not pick.
 */
export function routedModelLabel(model: string, requestedModel: string | null | undefined): string {
	return requestedModel && requestedModel !== model && requestedModel.endsWith(':free')
		? vscode.l10n.t('{0} (вместо {1})', model, requestedModel)
		: model;
}

/** Direct OpenRouter catalog. It refuses requests from Russia, so it is only a fallback. */
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models?supported_parameters=tools';

/**
 * Last resort when neither the Arni backend nor OpenRouter returns a catalog:
 * without any model the agent host falls back to demanding GitHub sign-in.
 * Context lengths are conservative, not exact.
 */
const FALLBACK_OPENROUTER_MODELS: readonly OpenRouterModelData[] = PREFERRED_FREE_OPENROUTER_MODELS.map(id => ({
	id,
	name: id,
	supported_parameters: ['tools'],
	context_length: 131_072,
	top_provider: { context_length: 131_072 },
}));

/**
 * Marks an error the user should read as is. The agent host's BYOK proxy
 * (`byokLmProxyService.ts`) strips it and answers 400 instead of 502, so the
 * agent shows the text once instead of retrying the request.
 */
const ARNI_USER_ERROR_PREFIX = '[arni-user-error] ';

/** Command that adds the signed-in user to the Pro plan waitlist. */
export const JOIN_PRO_WAITLIST_COMMAND = 'arni.joinProWaitlist';

/**
 * Only OpenRouter's free models are offered until the Pro plan exists; the
 * backend also refuses paid models for FREE users.
 */
function isFreeOpenRouterModel(model: OpenRouterModelData): boolean {
	return model.id.endsWith(':free');
}

export function rankOpenRouterModelId(id: string): number {
	const preferred = (PREFERRED_FREE_OPENROUTER_MODELS as readonly string[]).indexOf(id);
	if (preferred !== -1) {
		return preferred;
	}
	return id.endsWith(':free') ? PREFERRED_FREE_OPENROUTER_MODELS.length : PREFERRED_FREE_OPENROUTER_MODELS.length + 1;
}

export class OpenRouterLMProvider extends AbstractOpenAICompatibleLMProvider {

	public static readonly providerName = 'OpenRouter';
	public static readonly providerId = this.providerName.toLowerCase();

	private _arniJwt: string | undefined;
	/** The backend `/api` base that last answered; tried first next time. */
	private _reachableApiBase: string | undefined;
	private _freeStepsItem: vscode.StatusBarItem | undefined;
	private _activeChatId: string | undefined;
	private _billingRates: ArniBillingRates | undefined;
	private _managedAccount: boolean | undefined;
	private _bonusLabelKey: string | undefined;
	private _planKey: string | undefined;
	private _plansOpen = false;
	private _accountRefresh = 0;
	private readonly _disposables = new DisposableStore();
	private readonly _onDidChangeLanguageModelChatInformation = this._disposables.add(new vscode.EventEmitter<void>());
	public readonly onDidChangeLanguageModelChatInformation = this._onDidChangeLanguageModelChatInformation.event;

	constructor(
		byokStorageService: IBYOKStorageService,
		@IFetcherService fetcherService: IFetcherService,
		@ILogService logService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService
	) {
		super(
			OpenRouterLMProvider.providerId,
			OpenRouterLMProvider.providerName,
			undefined,
			byokStorageService,
			fetcherService,
			logService,
			instantiationService,
			configurationService,
			expService
		);
		try {
			this._disposables.add(vscode.commands.registerCommand(JOIN_PRO_WAITLIST_COMMAND, () => this.joinProWaitlist()));
			this._disposables.add(vscode.commands.registerCommand('arni.showApiUsage', () => this.showApiUsage()));
			this._disposables.add(vscode.commands.registerCommand('arni.getAccountSummary', () => this.getAccountSummary()));
			this._disposables.add(vscode.commands.registerCommand(ARNI_EXCHANGE_WEB_SEARCH_SESSION_COMMAND, (provider: string, token: string) => exchangeArniWebSearchSession(provider, token)));
		} catch {
			// vscode.commands is unavailable in unit tests
		}
		try {
			this._disposables.add(vscode.authentication.onDidChangeSessions(e => {
				if ((OpenRouterLMProvider._arniAuthProviders as readonly string[]).includes(e.provider.id)) {
					this._arniJwt = undefined;
					this._activeChatId = undefined;
					this._managedAccount = undefined;
					this._bonusLabelKey = undefined;
					this._planKey = undefined;
					this._plansOpen = false;
					this._accountRefresh++;
					this._freeStepsItem?.hide();
					this._onDidChangeLanguageModelChatInformation.fire();
				}
			}));
		} catch {
			// vscode.authentication is unavailable in unit tests
		}
		this._disposables.add(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('arni.billing.displayCurrency')) {
				this._onDidChangeLanguageModelChatInformation.fire();
				if (this._arniJwt) { void this.refreshFreeSteps(this._arniJwt); }
			}
		}));
		if (vscode.window?.onDidChangeWindowState) {
			this._disposables.add(vscode.window.onDidChangeWindowState(state => {
				if (state.focused && this._arniJwt) { void this.refreshFreeSteps(this._arniJwt); }
			}));
		}
	}

	dispose(): void {
		this._disposables.dispose();
	}

	/** `kindFile` keeps the picked kind of pictures; the agent window reads the same file. */
	public registerImageTool(kindFile: string): vscode.Disposable {
		const authorize = async () => {
			const token = await this.resolveArniApiKey(false);
			if (!token) { throw new Error(vscode.l10n.t('Sign in to ArniCode to generate images.')); }
			return { token, apiBase: this._reachableApiBase ?? this.getBackendApiCandidates()[0] };
		};
		const kinds = new ArniImageKinds(this._fetcherService, kindFile);
		return vscode.Disposable.from(
			vscode.lm.registerTool(ARNI_IMAGE_TOOL, new ArniImageTool(this._fetcherService, authorize, kinds)),
			vscode.commands.registerCommand(ARNI_CHOOSE_IMAGE_KIND_COMMAND, async () => {
				try {
					await kinds.change(await authorize());
				} catch (error) {
					void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
				}
			}),
		);
	}

	override async provideLanguageModelChatInformation(options: PrepareLanguageModelChatModelOptions, token: CancellationToken): Promise<OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>[]> {
		const apiKey = await this.resolveArniApiKey(options.silent, options.configuration?.apiKey);
		if (apiKey && !this._freeStepsItem?.text) {
			void this.refreshFreeSteps(apiKey);
		}
		const configuration: LanguageModelChatConfiguration = { ...options.configuration, apiKey };
		const models = await this.getAllModels(options.silent, apiKey, configuration);
		return models.map(model => ({
			...model,
			isBYOK: true,
			configuration
		}));
	}

	override async provideLanguageModelChatResponse(model: OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>, messages: Array<LanguageModelChatMessage | LanguageModelChatMessage2>, options: ProvideLanguageModelChatResponseOptions, progress: Progress<LanguageModelResponsePart2>, token: CancellationToken): Promise<void> {
		const storedKey = model.configuration?.apiKey || options.modelConfiguration?.apiKey;
		const apiKey = await this.resolveArniApiKey(false, storedKey);
		if (!apiKey) {
			throw new Error('Sign in with Yandex or VK to use OpenRouter models.');
		}
		try {
			const chatId = options.modelOptions?.arniChatId ?? options.modelOptions?._conversationId;
			const arniChatId = typeof chatId === 'string' && /^[a-zA-Z0-9:._/-]{1,200}$/.test(chatId) ? chatId : undefined;
			if (arniChatId) { this._activeChatId = arniChatId; }
			const configuration = { ...model.configuration, apiKey, arniChatId };
			const result = await super.provideLanguageModelChatResponse({ ...model, configuration }, messages, options, progress, token);
			void this.refreshFreeSteps(apiKey);
			return result;
		} catch (error) {
			void this.refreshFreeSteps(apiKey);
			throw this.toUserFacingError(error);
		}
	}

	private money(micros: number, fractionDigits = 2): string {
		const preferred = this._configurationService.getNonExtensionConfig<string>('arni.billing.displayCurrency') ?? 'RUB';
		const localCurrency = preferred === 'RUB' || preferred === 'KZT' ? preferred : undefined;
		const rate = localCurrency ? this._billingRates?.[localCurrency] : undefined;
		const converted = typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
		const currency = (converted || micros === 0) && localCurrency ? localCurrency : 'USD';
		const amount = micros / 1_000_000 * (converted ? rate : 1);
		const locale = { USD: 'en-US', RUB: 'ru-RU', KZT: 'ru-KZ' }[currency];
		// Rubles and tenge are shown to the kopeck; only dollars keep the finer digits.
		const digits = currency === 'USD' ? fractionDigits : 2;
		const format = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
		if (currency !== 'USD' && amount > 0 && amount < 0.005) {
			return '< ' + format.format(0.01);
		}
		const formatted = format.format(amount);
		return converted && micros !== 0 ? '≈ ' + formatted : formatted;
	}

	private showFreeSteps(steps: ArniAccount['freeSteps']): void {
		if (!steps) {
			return;
		}
		try {
			if (!this._freeStepsItem) {
				this._freeStepsItem = this._disposables.add(vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100));
				this._freeStepsItem.name = vscode.l10n.t('Баланс Arni');
			}
			const reset = steps.resetsAt.slice(11, 16);
			this._freeStepsItem.text = steps.remaining > 0
				? `$(sparkle) ${steps.remaining} шагов`
				: `$(warning) 0 шагов`;
			this._freeStepsItem.tooltip = steps.remaining > 0
				? `Бесплатные шаги: ${steps.used} из ${steps.limit} сегодня, осталось ${steps.remaining}. Сброс в ${reset} UTC. Всего использовано ${steps.total}.`
				: `Дневной лимит бесплатных шагов исчерпан. Сброс в ${reset} UTC. Всего использовано ${steps.total}.`;
			this._freeStepsItem.command = 'arni.showApiUsage';
			this._freeStepsItem.show();
		} catch {
			// vscode.window is unavailable in unit tests
		}
	}

	private showBudget(budget: ArniBudget, tariffPlan?: ArniTariffPlan | null): void {
		try {
			if (!this._freeStepsItem) {
				this._freeStepsItem = this._disposables.add(vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100));
				this._freeStepsItem.name = vscode.l10n.t('Баланс Arni');
			}
			const money = (micros: number) => this.money(micros);
			this._freeStepsItem.command = 'arni.showApiUsage';
			const activePlan = activeArniPlan(tariffPlan);
			const remainingPct = (left: number, total: number) => total > 0 ? Math.max(0, Math.min(100, Math.round(left / total * 100))) : 0;
			const totalSpendable = Math.max(0, budget.balanceMicros) + (activePlan ? Math.max(0, activePlan.periodLeftMicros) : 0);
			const available = budget.limitsEnabled === false
				? totalSpendable
				: Math.max(0, Math.min(totalSpendable, budget.fiveHour.limitMicros - budget.fiveHour.usedMicros, budget.weekly.limitMicros - budget.weekly.usedMicros));
			const periodPct = activePlan ? remainingPct(activePlan.periodLeftMicros, activePlan.periodGrantedMicros) : 0;
			this._freeStepsItem.text = budget.expired
				? `$(warning) ${vscode.l10n.t('Срок доступа истёк')}` : !budget.enabled
					? `$(warning) ${vscode.l10n.t('Доступ приостановлен')}`
					: activePlan
						? `$(sparkle) ${activePlan.title} · ${periodPct}%`
						: `$(sparkle) ${vscode.l10n.t('API {0}', money(available))}`;
			const windowText = (window: ArniBudgetWindow) => activePlan
				? vscode.l10n.t('осталось {0}% · сброс: {1}',
					remainingPct(window.limitMicros - window.usedMicros, window.limitMicros),
					window.resetsAt ? new Date(window.resetsAt).toLocaleString() : vscode.l10n.t('после первого запроса'))
				: vscode.l10n.t('{0} из {1}; запросы {2}/{3}; сброс: {4}',
					money(window.usedMicros), money(window.limitMicros), window.requests, window.requestLimit,
					window.resetsAt ? new Date(window.resetsAt).toLocaleString() : vscode.l10n.t('после первого запроса'));
			const lines: string[] = [];
			if (activePlan) {
				lines.push(vscode.l10n.t('Тариф «{0}»: осталось {1}%', activePlan.title, periodPct));
				if (activePlan.amazonLeftMicros > 0) {
					lines.push((activePlan.amazonGrantedMicros ?? 0) > 0
						? vscode.l10n.t('Бонус Amazon: осталось {0}%', remainingPct(activePlan.amazonLeftMicros, activePlan.amazonGrantedMicros!))
						: vscode.l10n.t('Бонус Amazon: {0}', money(activePlan.amazonLeftMicros)));
				}
				if (budget.balanceMicros > 0) {
					lines.push(vscode.l10n.t('Доп. баланс: {0}', money(budget.balanceMicros)));
				}
			} else {
				lines.push(vscode.l10n.t('Бюджет API: {0}', money(budget.balanceMicros)));
			}
			if (budget.limitsEnabled !== false) {
				lines.push(vscode.l10n.t('5 часов: {0}', windowText(budget.fiveHour)));
				lines.push(vscode.l10n.t('Неделя: {0}', windowText(budget.weekly)));
			}
			const untilIso = activePlan?.paidUntil ?? budget.validUntil;
			if (untilIso) {
				lines.push(vscode.l10n.t('Доступ до: {0}', new Date(untilIso).toLocaleString()));
			}
			this._freeStepsItem.tooltip = lines.join('\n');
			this._freeStepsItem.show();
		} catch { /* vscode.window is unavailable in unit tests. */ }
	}

	private async showApiUsage(): Promise<void> {
		const apiKey = await this.resolveArniApiKey(false);
		if (!apiKey) { return; }
		const base = this._reachableApiBase ?? this.getBackendApiCandidates()[0];
		const selection = await vscode.window.showQuickPick([
			...(this._activeChatId ? [{ label: vscode.l10n.t('Последний чат'), chatId: this._activeChatId }] : []),
			{ label: vscode.l10n.t('Все запросы аккаунта'), chatId: undefined },
		], { title: vscode.l10n.t('Расходы API') });
		if (!selection) { return; }
		try {
			const response = await fetch(`${base}/account/usage${selection.chatId ? `?chatId=${encodeURIComponent(selection.chatId)}` : ''}`, { headers: { Authorization: `Bearer ${apiKey}` } });
			if (!response.ok) { throw new Error(vscode.l10n.t('Не удалось загрузить расходы API ({0})', response.status)); }
			const data = await response.json() as { totalMicros: number; requestCount: number; requests: { model: string; requestedModel?: string | null; createdAt: string; costMicros: number | null; accounting: string; promptTokens: number; completionTokens: number; cacheReadTokens: number }[] };
			await vscode.window.showQuickPick(data.requests.map(row => ({
				label: `${row.costMicros == null ? '—' : this.money(row.costMicros, 6)} · ${routedModelLabel(row.model, row.requestedModel)}`,
				description: `${new Date(row.createdAt).toLocaleString()} · ${row.accounting}`,
				detail: vscode.l10n.t('Вход: {0}; выход: {1}; из кэша: {2}', row.promptTokens, row.completionTokens, row.cacheReadTokens),
			})), { title: vscode.l10n.t('Всего {0} · {1} запросов; показаны последние 100', this.money(data.totalMicros, 6), data.requestCount) });
		} catch (error) { void vscode.window.showErrorMessage(String(error)); }
	}

	private async refreshFreeSteps(apiKey: string): Promise<void> {
		const refresh = ++this._accountRefresh;
		for (const apiBase of this.getBackendApiCandidates()) {
			try {
				const response = await fetch(`${apiBase}/account`, {
					headers: { Authorization: `Bearer ${apiKey}` },
				});
				if (!response.ok) {
					continue;
				}
				this._reachableApiBase = apiBase;
				const data = await response.json() as { user?: ArniAccount };
				if (refresh !== this._accountRefresh) { return; }
				this._billingRates = data.user?.billingRates;
				this._plansOpen = Boolean(data.user?.plansOpen);
				const wasManaged = this._managedAccount;
				const previousBonusLabelKey = this._bonusLabelKey;
				const previousPlanKey = this._planKey;
				this._managedAccount = Boolean(data.user?.budget);
				const bonus = data.user?.budget?.enabled ? activeModelBonus(data.user.budget.bonus) : undefined;
				this._bonusLabelKey = bonus ? '1' : undefined;
				this._planKey = data.user?.tariffPlan ? `${data.user.tariffPlan.id}|${data.user.tariffPlan.active ?? ''}|${data.user.tariffPlan.amazonLeftMicros > 0}` : undefined;
				if (wasManaged !== undefined && (wasManaged !== this._managedAccount || previousBonusLabelKey !== this._bonusLabelKey || previousPlanKey !== this._planKey)) {
					this._onDidChangeLanguageModelChatInformation.fire();
				}
				if (data.user?.budget) { this.showBudget(data.user.budget, data.user.tariffPlan); }
				else { this.showFreeSteps(data.user?.freeSteps); }
				const chatId = this._activeChatId;
				if (chatId) {
					const cost = await this.getChatCost(apiBase, apiKey, chatId);
					if (cost !== undefined && refresh === this._accountRefresh && this._activeChatId === chatId && this._freeStepsItem) {
						const label = vscode.l10n.t('Последний чат: {0}', this.money(cost, 6));
						this._freeStepsItem.text += ` · ${label}`;
						this._freeStepsItem.tooltip = `${this._freeStepsItem.tooltip ?? ''}\n${label}`;
					}
				}
				return;
			} catch (error) {
				this._logService.warn(`Unable to load free steps from ${apiBase}: ${String(error)}`);
			}
		}
	}

	private async getChatCost(base: string, apiKey: string, chatId: string): Promise<number | undefined> {
		try {
			const usage = await fetch(`${base}/account/usage?summary=1&chatId=${encodeURIComponent(chatId)}`, {
				headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000),
			});
			if (!usage.ok) { return undefined; }
			const data = await usage.json() as { totalMicros: number | null; requestCount: number; pricedRequests?: number };
			return data.requestCount > 0 && data.pricedRequests === data.requestCount ? data.totalMicros ?? undefined : undefined;
		} catch { return undefined; }
	}

	/** Read-only bridge for the always-visible Agents account widget. Never returns credentials. */
	private async getAccountSummary(): Promise<unknown> {
		const apiKey = await this.resolveArniApiKey(true);
		if (!apiKey) { return undefined; }
		const base = this._reachableApiBase ?? this.getBackendApiCandidates()[0];
		const headers = { Authorization: `Bearer ${apiKey}` };
		const response = await fetch(`${base}/account`, { headers, signal: AbortSignal.timeout(10_000) });
		if (!response.ok) { throw new Error(`Account HTTP ${response.status}`); }
		const data = await response.json() as { user: ArniAccount };
		const chatId = this._activeChatId;
		const chatCostMicros = chatId ? await this.getChatCost(base, apiKey, chatId) : undefined;
		return { ...data.user, chatCostMicros };
	}

	/**
	 * The backend answers 402 for paid models without the Pro plan and 429 for
	 * the free daily limit, with a Russian message. Pass those on as is and
	 * offer the Pro waitlist when a paid model was refused.
	 */
	private toUserFacingError(error: unknown): unknown {
		if (!(error instanceof Error)) {
			return error;
		}
		const budgetError = parseArniBudgetError(error.message);
		if (budgetError) {
			void this.offerFreeModel();
			return new Error(ARNI_USER_ERROR_PREFIX + this.budgetErrorText(budgetError));
		}
		if (isNonRetryableBYOKError(error.message)) {
			return new Error(ARNI_USER_ERROR_PREFIX + error.message);
		}
		if (error.name === 'ChatQuotaExceeded') {
			if (this._plansOpen) {
				void this.offerPlanChoice();
				return new Error(ARNI_USER_ERROR_PREFIX + vscode.l10n.t('Эта модель доступна по тарифу. Выберите тариф или бесплатную модель.'));
			}
			// The 402 message is replaced by Copilot's quota text on the way here.
			void this.offerProWaitlist();
			return new Error(ARNI_USER_ERROR_PREFIX + vscode.l10n.t('Эта модель будет доступна в тарифе Pro. Выберите бесплатную модель.'));
		}
		if (error.name === 'ChatRateLimited' && error.message) {
			return new Error(ARNI_USER_ERROR_PREFIX + error.message);
		}
		return error;
	}

	private budgetErrorText(error: IArniBudgetError): string {
		if (error.code === 'insufficient_budget') {
			return vscode.l10n.t('Бюджета API не хватает на этот запрос. Выберите бесплатную модель или откройте тариф.');
		}
		const reset = error.resetsAt ? vscode.l10n.t('Сброс: {0}.', error.resetsAt.toLocaleString()) : '';
		return error.code === 'five_hour_limit'
			? vscode.l10n.t('Лимит API на 5 часов: не хватает на этот запрос. {0} Пока можно выбрать бесплатную модель.', reset)
			: vscode.l10n.t('Лимит API на неделю: не хватает на этот запрос. {0} Пока можно выбрать бесплатную модель.', reset);
	}

	private async offerFreeModel(): Promise<void> {
		try {
			const choose = vscode.l10n.t('Выбрать модель');
			const plan = vscode.l10n.t('Тариф');
			const usage = vscode.l10n.t('Расходы API');
			const choice = await vscode.window.showWarningMessage(vscode.l10n.t('Лимит API исчерпан. Бесплатные модели продолжают работать.'), choose, plan, usage);
			if (choice === choose) {
				await vscode.commands.executeCommand('workbench.action.chat.openModelPicker');
			} else if (choice === plan) {
				await vscode.env.openExternal(vscode.Uri.parse('https://chat.arnion.kz/#plan'));
			} else if (choice === usage) {
				await this.showApiUsage();
			}
		} catch {
			// vscode.window is unavailable in unit tests
		}
	}

	private async offerPlanChoice(): Promise<void> {
		try {
			const openPlan = vscode.l10n.t('Выбрать тариф');
			const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Платные модели доступны по тарифу.'), openPlan);
			if (choice === openPlan) {
				await vscode.env.openExternal(vscode.Uri.parse('https://chat.arnion.kz/#plan'));
			}
		} catch {
			// vscode.window is unavailable in unit tests
		}
	}

	private async offerProWaitlist(): Promise<void> {
		const notify = vscode.l10n.t('Сообщить о запуске');
		const choice = await vscode.window.showInformationMessage(vscode.l10n.t('Платные модели (Claude, GPT и другие) появятся в тарифе Pro.'), notify);
		if (choice === notify) {
			await this.joinProWaitlist();
		}
	}

	/** Adds the user to the Pro waitlist, asking for a contact when the account has no email. */
	private async joinProWaitlist(): Promise<void> {
		const apiKey = await this.resolveArniApiKey(false);
		if (!apiKey) {
			return;
		}
		let status = await this.postProWaitlist(apiKey, undefined);
		if (status?.needsContact) {
			const contact = await vscode.window.showInputBox({
				title: vscode.l10n.t('Сообщить о запуске Pro'),
				prompt: vscode.l10n.t('Куда написать, когда Pro откроется? Почта или Telegram.'),
				placeHolder: vscode.l10n.t('name@example.ru или @username'),
				ignoreFocusOut: true,
			});
			if (contact?.trim()) {
				status = await this.postProWaitlist(apiKey, contact.trim());
			}
		}
		if (status?.joined) {
			void vscode.window.showInformationMessage(vscode.l10n.t('Готово! Напишем, когда тариф Pro откроется.'));
		} else {
			void vscode.window.showWarningMessage(vscode.l10n.t('Не получилось записаться. Попробуйте позже.'));
		}
	}

	private async postProWaitlist(apiKey: string, contact: string | undefined): Promise<{ joined: boolean; needsContact: boolean } | undefined> {
		try {
			const response = await fetch(`${this.getModelsBaseUrl()}/waitlist`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
				body: JSON.stringify(contact ? { contact } : {}),
			});
			if (!response.ok) {
				this._logService.warn(`Pro waitlist request failed: ${response.status}`);
				return undefined;
			}
			return await response.json() as { joined: boolean; needsContact: boolean };
		} catch (e) {
			this._logService.warn(`Pro waitlist request failed: ${String(e)}`);
			return undefined;
		}
	}

	private getConfiguredBackendUrl(): string | undefined {
		return vscode.workspace.getConfiguration('arni').get<string>('backendUrl');
	}

	/**
	 * `/api` bases to try, the last reachable one first. A custom
	 * `arni.backendUrl` is used alone.
	 */
	protected getBackendApiCandidates(): string[] {
		const configured = resolveArniBackendOrigin(this.getConfiguredBackendUrl());
		const origins: readonly string[] = configured === DEFAULT_ARNI_BACKEND_ORIGIN ? ARNI_BACKEND_ORIGINS : [configured];
		const bases = origins.map(origin => `${origin}/api`);
		const reachable = this._reachableApiBase;
		return reachable && bases.includes(reachable) ? [reachable, ...bases.filter(base => base !== reachable)] : bases;
	}

	private static readonly _arniAuthProviders = ['yandex', 'vk', 'google'] as const;

	private async exchangeArniSession(provider: (typeof OpenRouterLMProvider._arniAuthProviders)[number], accessToken: string): Promise<string | undefined> {
		let response: Response | undefined;
		for (const apiBase of this.getBackendApiCandidates()) {
			try {
				response = await fetch(`${apiBase}/auth/exchange`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ provider, token: accessToken })
				});
				this._reachableApiBase = apiBase;
				break;
			} catch (e) {
				this._logService.warn(`Arni backend unreachable at ${apiBase}: ${String(e)}`);
			}
		}
		if (!response) {
			this._logService.error(`Failed to exchange ${provider} token: no Arni backend is reachable`);
			return undefined;
		}
		if (response.ok) {
			const data = await response.json() as { token?: string; user?: { freeSteps?: { used: number; limit: number; remaining: number; resetsAt: string; total: number } } };
			if (data.token) {
				this._arniJwt = data.token;
				this.showFreeSteps(data.user?.freeSteps);
				return data.token;
			}
			return undefined;
		}
		this._logService.error(`Failed to exchange ${provider} token: ` + await response.text());
		this._arniJwt = undefined;
		return undefined;
	}

	private async pickArniAuthProvider(): Promise<(typeof OpenRouterLMProvider._arniAuthProviders)[number] | undefined> {
		const labels: Record<(typeof OpenRouterLMProvider._arniAuthProviders)[number], string> = {
			yandex: vscode.l10n.t('Войти через Яндекс'),
			vk: vscode.l10n.t('Войти через VK'),
			google: vscode.l10n.t('Войти через Google'),
		};
		const picked = await vscode.window.showQuickPick(
			OpenRouterLMProvider._arniAuthProviders.map(provider => ({ label: labels[provider], provider })),
			{ placeHolder: vscode.l10n.t('Войдите, чтобы пользоваться Arni') }
		);
		return picked?.provider;
	}

	private async resolveArniApiKey(silent: boolean, storedApiKey?: string): Promise<string | undefined> {
		if (this._arniJwt) {
			return this._arniJwt;
		}

		try {
			const signedInProviders: (typeof OpenRouterLMProvider._arniAuthProviders)[number][] = [];
			for (const provider of OpenRouterLMProvider._arniAuthProviders) {
				try {
					if ((await vscode.authentication.getAccounts(provider)).length > 0) {
						signedInProviders.push(provider);
					}
				} catch (error) {
					this._logService.warn(`Unable to inspect ${provider} accounts: ${String(error)}`);
				}
			}

			// A signed-in product account may not yet be available to this extension.
			// Probe without requesting access, then ask only for the provider the user chose.
			for (const provider of signedInProviders) {
				const session = await vscode.authentication.getSession(provider, [], { silent: true });
				if (session) {
					const token = await this.exchangeArniSession(provider, session.accessToken);
					if (token) {
						return token;
					}
				}
			}

			if (!silent) {
				// Nobody is signed in (or the provider has not registered yet): let the
				// user pick a provider instead of starting a Yandex sign-in unasked.
				const chosen = signedInProviders.length > 0 ? undefined : await this.pickArniAuthProvider();
				if (signedInProviders.length === 0 && !chosen) {
					return storedApiKey;
				}
				const providersToPrompt = chosen ? [chosen] : signedInProviders;
				for (const provider of providersToPrompt) {
					const session = await vscode.authentication.getSession(provider, [], { createIfNone: true });
					if (session) {
						const token = await this.exchangeArniSession(provider, session.accessToken);
						if (token) {
							return token;
						}
					}
				}
			}
		} catch (e) {
			this._logService.error(e as Error, 'Arni product auth error');
		}

		if (storedApiKey) {
			return storedApiKey;
		}
		return silent ? undefined : this.configureDefaultGroupWithApiKeyOnly();
	}

	protected override async getAllModels(silent: boolean, apiKey: string | undefined, configuration: any | undefined): Promise<OpenAICompatibleLanguageModelChatInformation<any>[]> {
		const catalog = await this.fetchModelCatalog(apiKey);
		// Chat requests go to whichever backend answered the catalog request.
		const modelsUrl = this.getModelsBaseUrl();
		const models: any = {};
		for (const m of catalog) {
			models[m.id] = this.resolveModelCapabilities(m) || {
				name: m.name || m.id,
				toolCalling: false,
				vision: false,
				maxInputTokens: 8000,
				maxOutputTokens: 4000
			};
		}

		// This override bypasses the base discovery path, which is what normally
		// records capabilities. Without them `resolveModelInfo` reports
		// `tool_calls: false` and `interceptBody` strips the tools from every
		// request, so models can only imitate tool calls in chat text.
		this._knownModels = { ...this._knownModels, ...models };

		const byokModels = byokKnownModelsToAPIInfoWithEffort(this._name, models);
		const defaultModelId = preferredDefaultModelId(catalog);
		return byokModels
			.map(model => ({
				...model,
				url: modelsUrl!,
				isDefault: model.id === defaultModelId
			}))
			.sort((a, b) => {
				const rank = rankOpenRouterModelId(a.id) - rankOpenRouterModelId(b.id);
				return rank !== 0 ? rank : a.id.localeCompare(b.id);
			}) as OpenAICompatibleLanguageModelChatInformation<any>[];
	}

	/**
	 * The catalog is public, so it needs no key. The Arni backend proxies it
	 * because openrouter.ai refuses requests from Russia; the direct URL and a
	 * built-in list keep the picker usable if the backend is unreachable.
	 */
	private async fetchModelCatalog(apiKey?: string): Promise<readonly OpenRouterModelData[]> {
		const backendUrls = this.getBackendApiCandidates().map(apiBase => ({ url: `${apiBase}/models`, apiBase }));
		for (const { url, apiBase } of [...backendUrls, { url: OPENROUTER_MODELS_URL, apiBase: undefined }]) {
			try {
				const res = await fetch(url, apiBase && apiKey ? { headers: { Authorization: `Bearer ${apiKey}` } } : undefined);
				if (res.ok) {
					const json = await res.json() as { data?: OpenRouterModelData[]; arni_managed?: boolean; billingRates?: ArniBillingRates };
					if (apiBase) { this._billingRates = json.billingRates; }
					// The backend already sends only free models; the direct OpenRouter catalog does not.
					const managed = apiBase && apiKey && json.arni_managed;
					const models = managed ? json.data : json.data?.filter(isFreeOpenRouterModel);
					if (managed && !models?.length) { this._reachableApiBase = apiBase; return []; }
					if (models?.length) {
						if (apiBase) {
							this._reachableApiBase = apiBase;
						}
						this.publishRecommendedModels(models);
						return models;
					}
				}
				this._logService.warn(`OpenRouter model catalog unavailable from ${url}: ${res.status}`);
			} catch (e) {
				this._logService.warn(`OpenRouter model catalog unavailable from ${url}: ${String(e)}`);
			}
		}
		this._logService.warn('Using the built-in list of free OpenRouter models');
		return FALLBACK_OPENROUTER_MODELS;
	}

	/**
	 * Tells the workbench model picker which models to lead with. Best effort:
	 * a failure only costs the picker its ordering hint, never the catalog.
	 */
	private publishRecommendedModels(models: readonly OpenRouterModelData[]): void {
		const ids = models.filter(model => model.arni_recommended).map(model => model.id);
		Promise.resolve()
			.then(() => vscode.commands.executeCommand('setContext', ARNI_RECOMMENDED_MODELS_CONTEXT_KEY, ids))
			.catch(error => this._logService.warn(`Could not publish recommended models: ${String(error)}`));
	}

	protected override getModelsBaseUrl(): string | undefined {
		return this._reachableApiBase ?? this.getBackendApiCandidates()[0];
	}

	protected override getModelsDiscoveryUrl(_modelsBaseUrl: string): string {
		return `${this.getModelsBaseUrl()}/models`;
	}

	protected override resolveModelCapabilities(modelData: unknown): BYOKModelCapabilities | undefined {
		const openRouterModelData = modelData as OpenRouterModelData;
		const supportedParameters = openRouterModelData.supported_parameters ?? [];
		// OpenRouter reports reasoning support per model via `supported_parameters`. The unified `reasoning` parameter and
		// the OpenAI-style `reasoning_effort` alias both indicate the model accepts an effort level.
		// See https://openrouter.ai/docs/use-cases/reasoning-tokens
		const supportsReasoningEffort = supportedParameters.includes('reasoning') || supportedParameters.includes('reasoning_effort')
			? ['low', 'medium', 'high']
			: undefined;
		// Prefer the model-level `context_length` (the real capability) over
		// `top_provider.context_length`, which only reflects OpenRouter's
		// highest-ranked provider and can be much smaller for multi-provider models.
		const contextWindow = openRouterModelData.context_length ?? openRouterModelData.top_provider.context_length;
		// Reserve output tokens from the window. Clamp the reserve so a small-context
		// model (or a missing/oversized `max_completion_tokens`) never yields a
		// non-positive prompt budget.
		const requestedMaxOutputTokens = openRouterModelData.top_provider.max_completion_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
		const maxOutputTokens = Math.min(requestedMaxOutputTokens, Math.floor(contextWindow / 2));
		const free = openRouterModelData.arni_free ?? isFreeOpenRouterModel(openRouterModelData);
		const bonus = activeModelBonus(openRouterModelData.arni_bonus);
		const tierLabel = free
			? vscode.l10n.t('Бесплатно')
			: bonus
				? vscode.l10n.t('Бесплатный бонус')
				: vscode.l10n.t('По тарифу');
		const modalities = openRouterModelData.architecture?.input_modalities;
		const labels = openRouterModelData.arni_provider || free ? [
			tierLabel,
			// Say so up front: sending a picture to a text-only model fails with "vision_unavailable". An older backend sends no modalities and gets no label.
			...(modalities?.includes('image') ? [vscode.l10n.t('Изображения')] : modalities ? [vscode.l10n.t('Без изображений')] : []),
			...(openRouterModelData.arni_cache ? [vscode.l10n.t('Кэш')] : []),
			// The API answers a red free model with another free model; say so before the user picks it.
			...(free && openRouterModelData.arni_traffic === 'red' ? [vscode.l10n.t('Перегружена, ответит другая')] : []),
		].join(' · ') : '';
		const source = openRouterModelData.arni_provider === 'bedrock' ? 'Amazon' : openRouterModelData.arni_provider === 'openrouter' ? 'OpenRouter' : undefined;
		const modelName = openRouterModelData.arni_bonus
			? openRouterModelData.name.replace(/ · бонус \$[\d.]+ до \d{2}\.\d{2}$/, '')
			: openRouterModelData.name;
		const name = source ? vscode.l10n.t('{0} · {1}', source, modelName) : modelName;
		return {
			name: name + (labels ? ` · ${labels}` : ''),
			toolCalling: supportedParameters.includes('tools'),
			vision: openRouterModelData.architecture?.input_modalities?.includes('image') ?? false,
			maxInputTokens: contextWindow - maxOutputTokens,
			maxOutputTokens,
			supportsReasoningEffort
		};
	}

	protected override async createOpenAIEndPoint(model: OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>): Promise<OpenAIEndpoint> {
		const modelInfo = this.getModelInfo(model.id, model.url);
		const chatId = (model.configuration as LanguageModelChatConfiguration & { arniChatId?: string } | undefined)?.arniChatId;
		if (!isOpenRouterBaseUrl(model.url)) {
			modelInfo.requestHeaders = {
				...modelInfo.requestHeaders,
				'X-Arni-Client': 'arni-code',
				...(chatId ? { 'X-Arni-Chat-Id': chatId } : {}),
			};
		}
		// The Arni proxy exposes only an OpenAI-compatible `/chat/completions`
		// route, so Anthropic's native Messages API is reachable solely when
		// requests go straight to OpenRouter.
		const useMessagesApi = isAnthropicModelId(model.id) && isOpenRouterBaseUrl(model.url);

		if (useMessagesApi) {
			// The native Messages API provides full cache_control, thinking, and
			// tool support identical to the direct Anthropic API.
			modelInfo.supported_endpoints = [ModelSupportedEndpoint.Messages];
		}

		const url = useMessagesApi
			? `${model.url}/messages`
			: `${model.url}/chat/completions`;

		const apiKey = model.configuration?.apiKey ?? this._arniJwt ?? '';
		return this._instantiationService.createInstance(OpenRouterEndpoint, modelInfo, apiKey, url);
	}
}

/**
 * Checks whether an OpenRouter model ID refers to an Anthropic model.
 * OpenRouter model IDs follow the format `provider/model-name`, e.g.
 * `anthropic/claude-sonnet-4` or `anthropic/claude-opus-4`.
 */
function isAnthropicModelId(modelId: string): boolean {
	return modelId.startsWith('anthropic/');
}

/** True when requests go directly to OpenRouter rather than through a proxy. */
export function isOpenRouterBaseUrl(baseUrl: string): boolean {
	try {
		const hostname = new URL(baseUrl).hostname.toLowerCase();
		return hostname === 'openrouter.ai' || hostname.endsWith('.openrouter.ai');
	} catch {
		return false;
	}
}

/**
 * OpenRouter-specific endpoint that routes Anthropic models through the native
 * Messages API (`/api/v1/messages`) for full prompt caching, thinking, and tool
 * support identical to the direct Anthropic API.
 *
 * @see https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-messages
 */
export class OpenRouterEndpoint extends OpenAIEndpoint {
	constructor(
		modelMetadata: IChatModelInformation,
		apiKey: string,
		modelUrl: string,
		@IDomainService domainService: IDomainService,
		@IChatMLFetcher chatMLFetcher: IChatMLFetcher,
		@ITokenizerProvider tokenizerProvider: ITokenizerProvider,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExperimentationService expService: IExperimentationService,
		@IChatWebSocketManager chatWebSocketService: IChatWebSocketManager,
		@ILogService logService: ILogService,
	) {
		super(modelMetadata, apiKey, modelUrl, domainService, chatMLFetcher, tokenizerProvider, instantiationService, configurationService, expService, chatWebSocketService, logService);
	}

	/**
	 * Enable the Messages API path for Anthropic models. This bypasses the
	 * experiment flag check in the base class because BYOK models are always
	 * user-controlled — the `supported_endpoints` metadata is already set
	 * correctly by {@link OpenRouterLMProvider.createOpenAIEndPoint}.
	 */
	protected override get useMessagesApi(): boolean {
		return !!this.modelMetadata.supported_endpoints?.includes(ModelSupportedEndpoint.Messages);
	}

	/** Fits images to the Arni limits after the base class finishes preparing the HTTP body. */
	override interceptBody(body: IEndpointBody | undefined): void {
		super.interceptBody(body);
		if (body && !isOpenRouterBaseUrl(this.urlOrRequestMetadata)) {
			const removed = fitImagesToRequestBudget(body);
			if (removed) {
				this.logService.debug(`[Arni] Omitted ${removed} image(s) from the request to fit the image and body limits.`);
			}
		}
	}

	override cloneWithTokenOverride(modelMaxPromptTokens: number): IChatEndpoint {
		// Keep the clone an OpenRouterEndpoint so it also keeps the request size guard.
		const newModelInfo = { ...this.modelMetadata, maxInputTokens: modelMaxPromptTokens };
		return this.instantiationService.createInstance(OpenRouterEndpoint, newModelInfo, this._apiKey, this._modelUrl);
	}

	public override getExtraHeaders(): Record<string, string> {
		const headers = super.getExtraHeaders();
		if (this.useMessagesApi) {
			Object.assign(headers, this.getAnthropicBetaHeader());
		}
		return headers;
	}
}
