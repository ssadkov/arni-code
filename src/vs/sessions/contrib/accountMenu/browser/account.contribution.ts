/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../browser/media/sidebarActionButton.css';
import './media/accountWidget.css';
import './media/accountTitleBarWidget.css';
import '../../../../workbench/contrib/chat/browser/chatStatus/media/chatStatus.css';
import Severity from '../../../../base/common/severity.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IObservable, runOnChange } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuRegistry, registerAction2, IMenuService } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDefaultAccountService } from '../../../../platform/defaultAccount/common/defaultAccount.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { appendUpdateMenuItems as registerUpdateMenuItems } from '../../../../workbench/contrib/update/browser/update.js';
import { Menus } from '../../../browser/menus.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { fillInActionBarActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { $, addDisposableListener, append, clearNode, disposableWindowInterval, EventType, getDomNodePagePosition } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { AGENTIC_SIGN_IN_COMMAND_ID } from '../../../common/sessionCommands.js';
import { activeArniDeepSeekBonus, activeArniTariffPlan, ArniBillingRates, arniBudgetAvailability, arniBudgetTotalMicros, arniBudgetWindowLimits, arniBudgetWindowRemainingMicros, arniBudgetWindowRemainingPercent, arniBudgetWindowRemainingShare, arniBudgetWindowShare, arniRemainingPercent, arniTariffPeriodShare, canShowArniTopUp, formatArniMoney, IArniBudget, IArniBudgetWindow, IArniTariffPlan } from '../common/arniBudgetDisplay.js';
import { ActionBar, ActionsOrientation } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action, IAction, Separator, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { registerUpdateTitleBarMenuPlacement } from '../../../../workbench/contrib/update/browser/updateTitleBarEntry.js';
import { ChatEntitlement, ChatEntitlementService, getChatPlanName, getQuotaReset, getQuotaUsage, IChatEntitlementService, IQuotaSnapshot, QuotaUsageKind } from '../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ChatStatusDashboard, IChatStatusDashboardOptions } from '../../../../workbench/contrib/chat/browser/chatStatus/chatStatusDashboard.js';
import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import type { IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ARNI_PRODUCT_AUTH_PROVIDERS, ArniAccountSignedInContext, hasArniProductSignIn, isArniProductAuthProvider } from '../../../../workbench/services/authentication/common/arniProductAuth.js';
import { getAccountProfileImageUrl, getAccountTitleBarBadgeKey, getAccountTitleBarState, IAccountTitleBarState, resolveAccountInfo } from '../../../browser/accountTitleBarState.js';
import { observeAllowSignedOutWhenUsable } from '../../../browser/sessionsAuthGate.js';
import { IsPhoneLayoutContext, SessionsWelcomeVisibleContext } from '../../../common/contextkeys.js';
import { IsAuxiliaryWindowContext } from '../../../../workbench/common/contextkeys.js';
import { IAuthenticationAccessService } from '../../../../workbench/services/authentication/browser/authenticationAccessService.js';
import { IAuthenticationUsageService } from '../../../../workbench/services/authentication/browser/authenticationUsageService.js';
import { ACCOUNTS_AVATAR_SETTING, IAuthenticationService } from '../../../../workbench/services/authentication/common/authentication.js';
import { URI } from '../../../../base/common/uri.js';
import { IChatDashboardService } from '../../../browser/chatDashboardService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createCodexAccountMenuActions, hasSignedInCodexChatGPTAccount, ICodexAccountService, shouldShowCodexAccount, type ICodexAccountViewInfo } from '../../../../workbench/services/agentHost/browser/codexAccountService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { MANAGE_CHAT_COMMAND_ID } from '../../../../workbench/contrib/chat/common/constants.js';
import { AICustomizationManagementCommands } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagement.js';
import { AICustomizationManagementSection } from '../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { SessionType } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { fromNow, safeIntl } from '../../../../base/common/date.js';
import { language } from '../../../../base/common/platform.js';
import { AgentHostCodexAgentEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { SessionsChatPetAchievementBadges } from './chatPetAchievementBadges.js';
import { CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID } from '../../../../workbench/contrib/chat/browser/chatPetAchievements.js';

// --- Account Menu Items --- //
const AccountMenu = Menus.AccountMenu;
const signedOutAccountMenuWhen = ArniAccountSignedInContext.negate();
const SessionsTitleBarAccountWidgetAction = 'sessions.action.titleBarAccountWidget';
const SESSIONS_ACCOUNT_TITLEBAR_PANEL_WIDTH = 400;

interface IArniAccountSummary {
	email: string;
	plan: string;
	tariffPlan?: IArniTariffPlan | null;
	plansOpen?: boolean;
	freeSteps: { remaining: number; limit: number };
	budget?: IArniBudget;
	billingRates?: ArniBillingRates;
	chatCostMicros?: number;
}

export interface IArniBillingLink {
	readonly section: 'plan' | 'topup' | 'expenses';
	readonly label: string;
	readonly primary: boolean;
}

/** Billing links in the account menu: Тариф is always primary first, Пополнить is hidden when tariffs are open without an active plan. */
export function getArniBillingLinks(plansOpen: boolean | undefined, plan: IArniTariffPlan | null | undefined): IArniBillingLink[] {
	const links: IArniBillingLink[] = [
		{ section: 'plan', label: localize('arni.billingPlan', "Тариф"), primary: true },
	];
	if (canShowArniTopUp(plansOpen, plan)) {
		links.push({ section: 'topup', label: localize('arni.billingTopUp', "Пополнить"), primary: false });
	}
	links.push({ section: 'expenses', label: localize('arni.billingExpenses', "Расходы"), primary: false });
	return links;
}

/** Paused or expired budgets cannot be spent, even when they retain funds. */
export function getArniAvailableBalance(budget: IArniAccountSummary['budget']): number {
	return budget?.enabled && !budget.expired && Number.isFinite(budget.balanceMicros) ? Math.max(0, budget.balanceMicros) / 1_000_000 : 0;
}

const PERSONALIZE_ACTION_IDS: readonly string[] = [
	'arni.openUserProfile',
	'workbench.action.openSettings',
];
const SIGN_OUT_ACTION_ID = 'workbench.action.agenticSignOut';
const ARNI_UPDATE_ACTION_LABELS: Readonly<Record<string, string>> = {
	'update.check': localize('arni.update.check', 'Проверить обновления'),
	'update.checking': localize('arni.update.checking', 'Проверка обновлений…'),
	'update.downloadNow': localize('arni.update.download', 'Скачать обновление'),
	'update.downloading': localize('arni.update.downloading', 'Загрузка обновления…'),
	'update.install': localize('arni.update.install', 'Установить обновление'),
	'update.updating': localize('arni.update.installing', 'Установка обновления…'),
	'update.cancelling': localize('arni.update.cancelling', 'Отмена обновления…'),
	'update.restart': localize('arni.update.restart', 'Перезапустить и обновить'),
};
const accountDateFormatter = safeIntl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const accountTimeFormatter = safeIntl.DateTimeFormat(language, { hour: 'numeric', minute: 'numeric' });

export function shouldShowAccountPanelSummary(state: Pick<IAccountTitleBarState, 'source' | 'kind'>, hasCopilotDashboard: boolean, isAccountLoading: boolean): boolean {
	return !hasCopilotDashboard && !isAccountLoading && !(state.source === 'copilot' && state.kind === 'prominent');
}

/** Quiet product version. Activating it opens the full About dialog. */
export function renderAccountProductVersion(panel: HTMLElement, productName: string, version: string, store: Pick<DisposableStore, 'add'>, onOpen: () => void): void {
	const normalizedName = productName.replace(/\bArni Code\b/g, 'ArniCode');
	const label = `${normalizedName} ${version}`.trim();
	const about = append(panel, $('button.arni-product-version', {
		type: 'button',
		title: localize('arni.aboutProductVersion', "About"),
		'aria-label': localize('arni.aboutProductVersionLabel', "About {0}", label),
	}));
	about.textContent = label;
	store.add(addDisposableListener(about, EventType.CLICK, event => {
		event.preventDefault();
		onOpen();
	}));
}

/** Render personal actions as visible text entries, alongside the remaining account menu commands. */
export function renderAccountPanelActions(panel: HTMLElement, personalize: readonly IAction[], other: readonly IAction[], store: Pick<DisposableStore, 'add'>, onWillRun: () => void): void {
	const actions = [...personalize, ...other];
	if (!actions.some(action => !(action instanceof Separator))) { return; }
	const section = append(panel, $('.sessions-account-titlebar-panel-actions'));
	const actionBar = store.add(new ActionBar(section, { orientation: ActionsOrientation.VERTICAL }));
	store.add(actionBar.onWillRun(onWillRun));
	let lastWasSeparator = true;
	for (const action of actions) {
		if (action instanceof Separator) {
			if (!lastWasSeparator) { actionBar.push(action); lastWasSeparator = true; }
			continue;
		}
		lastWasSeparator = false;
		actionBar.push(action, { icon: false, label: true });
	}
}

// Register the shared VS Code update entry in the Agents left titlebar actions.
registerUpdateTitleBarMenuPlacement(Menus.TitleBarLeftLayout, {
	group: 'navigation',
	order: 2,
	when: ContextKeyExpr.and(
		IsAuxiliaryWindowContext.toNegated(),
		SessionsWelcomeVisibleContext.toNegated()
	),
});

// Sign In — Yandex, VK and Google only
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agenticSignInYandex',
			title: localize2('signInYandex', "Войти через Яндекс"),
			menu: {
				id: AccountMenu,
				when: signedOutAccountMenuWhen,
				group: '1_account',
				order: 1,
			}
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand('yandex.signIn');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agenticSignInVk',
			title: localize2('signInVk', "Войти через VK"),
			menu: {
				id: AccountMenu,
				when: signedOutAccountMenuWhen,
				group: '1_account',
				order: 2,
			}
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand('vk.signIn');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agenticSignInGoogle',
			title: localize2('signInGoogle', "Войти через Google"),
			menu: {
				id: AccountMenu,
				when: signedOutAccountMenuWhen,
				group: '1_account',
				order: 3,
			}
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand('google.signIn');
	}
});

// Sign Out (shown when signed in)
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.agenticSignOut',
			title: localize2('signOut', 'Выйти'),
			icon: Codicon.signOut,
			menu: {
				id: AccountMenu,
				when: ArniAccountSignedInContext,
				group: '1_account',
				order: 1,
			}
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const defaultAccountService = accessor.get(IDefaultAccountService);
		const dialogService = accessor.get(IDialogService);
		const authenticationService = accessor.get(IAuthenticationService);
		const authenticationUsageService = accessor.get(IAuthenticationUsageService);
		const authenticationAccessService = accessor.get(IAuthenticationAccessService);
		const productSessions: { providerId: string; sessionId: string; label: string }[] = [];
		for (const provider of ARNI_PRODUCT_AUTH_PROVIDERS) {
			try {
				const sessions = await authenticationService.getSessions(provider.id);
				for (const session of sessions) {
					productSessions.push({ providerId: provider.id, sessionId: session.id, label: session.account.label });
				}
			} catch {
				// Provider is not registered.
			}
		}

		const defaultAccount = await defaultAccountService.getDefaultAccount();
		if (!defaultAccount && productSessions.length === 0) {
			return;
		}

		const providerId = defaultAccount?.authenticationProvider.id;
		const accountLabel = defaultAccount?.accountName ?? productSessions[0].label;
		const { confirmed } = await dialogService.confirm({
			type: Severity.Info,
			message: localize('agenticSignOutMessage', "Выйти из аккаунта Arni?"),
			detail: localize('agenticSignOutDetail', "Будет выполнен выход из аккаунта «{0}».", accountLabel),
			primaryButton: localize({ key: 'agenticSignOutButton', comment: ['&& denotes a mnemonic'] }, "&&Выйти")
		});

		if (!confirmed) {
			return;
		}

		await Promise.all(productSessions.map(session => authenticationService.removeSession(session.providerId, session.sessionId)));
		if (providerId && defaultAccount) {
			const allSessions = await authenticationService.getSessions(providerId);
			const sessions = allSessions.filter(session => session.account.label === accountLabel);
			await Promise.all(sessions.map(session => authenticationService.removeSession(providerId, session.id)));
			authenticationUsageService.removeAccountUsage(providerId, accountLabel);
			authenticationAccessService.removeAllowedExtensions(providerId, accountLabel);
		}
	}
});

// Settings (hidden on phone — no settings UI on mobile)
MenuRegistry.appendMenuItem(AccountMenu, {
	command: {
		id: 'workbench.action.openSettings',
		title: localize('settings', "Настройки"),
		icon: Codicon.settingsGear,
	},
	when: IsPhoneLayoutContext.negate(),
	group: '2_settings',
	order: 1,
});

// Update actions
registerUpdateMenuItems(AccountMenu, '3_updates');

class TitleBarAccountWidget extends BaseActionViewItem {

	private container: HTMLElement | undefined;
	private avatarElement: HTMLImageElement | undefined;
	private iconElement: HTMLElement | undefined;
	private codexPanelAvatarElement: HTMLImageElement | undefined;
	private codexPanelIconElement: HTMLElement | undefined;
	private labelElement: HTMLElement | undefined;
	private badgeElement: HTMLElement | undefined;
	private accountName: string | undefined;
	private arniAccount: IArniAccountSummary | undefined;
	private arniAccountRefreshing = false;
	private accountProviderId: string | undefined;
	private accountProviderLabel: string | undefined;
	private accountIcon: URI | undefined;
	private isAccountLoading = true;
	private accountRequestCounter = 0;
	private avatarRequestCounter = 0;
	private currentAvatarUrl: string | undefined;
	private loadedAvatarUrl: string | undefined;
	private codexAvatarRequestCounter = 0;
	private currentCodexAvatarUrl: string | undefined;
	private loadedCodexAvatarUrl: string | undefined;
	private lastCodexAccount: ICodexAccountViewInfo;
	private lastState: ReturnType<typeof getAccountTitleBarState>;
	private isMenuVisible = false;
	private lastBadgeKey: string | undefined;
	private dismissedBadgeKey: string | undefined;
	private readonly copilotDashboardStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly clickPanelDisposable = this._register(new MutableDisposable<DisposableStore>());
	private readonly arniBalanceHover = this._register(new MutableDisposable<IManagedHover>());
	private readonly avatarLoadDisposable = this._register(new MutableDisposable());
	private readonly codexAvatarLoadDisposable = this._register(new MutableDisposable());
	/** Whether the conditional-auth opt-in permits signed-out operation. */
	private readonly allowSignedOutWhenUsable: IObservable<boolean>;

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@IDefaultAccountService private readonly defaultAccountService: IDefaultAccountService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IMenuService private readonly menuService: IMenuService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IChatEntitlementService private readonly chatEntitlementService: ChatEntitlementService,
		@ICodexAccountService private readonly codexAccountService: ICodexAccountService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IProductService private readonly productService: IProductService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super(undefined, action, options);
		this.lastCodexAccount = this.codexAccountService.account;
		this.allowSignedOutWhenUsable = observeAllowSignedOutWhenUsable(configurationService);
		this.lastState = getAccountTitleBarState({
			isAccountLoading: true,
			entitlement: this.chatEntitlementService.entitlement,
			sentiment: this.chatEntitlementService.sentiment,
			quotas: this.chatEntitlementService.quotas,
			allowSignedOutWhenUsable: false,
		});

		this._register(this.defaultAccountService.onDidChangeDefaultAccount(() => this.refreshAccount()));
		this._register(this.authenticationService.onDidChangeSessions(() => this.refreshAccount()));
		this._register(this.chatEntitlementService.onDidChangeEntitlement(() => this.renderState()));
		this._register(this.chatEntitlementService.onDidChangeSentiment(() => this.renderState()));
		this._register(this.chatEntitlementService.onDidChangeQuotaExceeded(() => this.renderState()));
		this._register(this.chatEntitlementService.onDidChangeQuotaRemaining(() => this.renderState()));
		this._register(this.codexAccountService.onDidChangeAccount(account => {
			if (hasCodexAccountPanelContentChanged(this.lastCodexAccount, account)) {
				this.clickPanelDisposable.clear();
			}
			this.lastCodexAccount = account;
			this.refreshCodexAvatar();
			this.renderState();
		}));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AgentHostCodexAgentEnabledSettingId) || event.affectsConfiguration(ChatAIDisabledSettingId) || event.affectsConfiguration('arni.billing.displayCurrency')) {
				this.clickPanelDisposable.clear();
				this.renderState();
			}
			if (event.affectsConfiguration(ACCOUNTS_AVATAR_SETTING)) {
				this.refreshAvatar();
				this.refreshCodexAvatar();
			}
		}));
		// A signed-out user sees either a quiet "Sign In" (the opt-in is on, so signing
		// in is optional) or a prominent "Agents Signed Out". Re-render so toggling the
		// setting switches between them while the window is open.
		this._register(runOnChange(this.allowSignedOutWhenUsable, () => this.renderState()));
		this.refreshAccount();
		this.refreshCodexAvatar();
		this._register(disposableWindowInterval(mainWindow, () => { void this.refreshArniAccount(); }, 30_000));
		this._register(addDisposableListener(mainWindow, EventType.FOCUS, () => { void this.refreshArniAccount(); }));
	}

	override setFocusable(_focusable: boolean): void {
		// Don't let the ActionBar remove focusability - this widget must
		// always be reachable via Tab even when a sibling item is hidden.
	}

	override render(container: HTMLElement): void {
		super.render(container);

		this.container = container;
		container.classList.add('sessions-account-titlebar-widget');
		container.setAttribute('role', 'button');
		container.tabIndex = 0;

		this.avatarElement = append(container, $('img.sessions-account-titlebar-widget-avatar', { alt: localize('accountAvatarAltFallback', "Изображение профиля"), draggable: 'false' })) as HTMLImageElement;
		this.avatarElement.decoding = 'async';
		this.avatarElement.referrerPolicy = 'no-referrer';
		this.iconElement = append(container, $('.sessions-account-titlebar-widget-icon'));
		this.labelElement = append(container, $('span.sessions-account-titlebar-widget-label'));
		this.badgeElement = append(container, $('span.sessions-account-titlebar-widget-badge'));

		this.renderState();
	}

	override onClick(): void {
		if (!this.container) {
			return;
		}

		this.showCombinedPanel();
	}

	private async refreshAccount(): Promise<void> {
		const requestId = ++this.accountRequestCounter;
		this.arniAccount = undefined;
		this.isAccountLoading = true;
		this.renderState();

		const info = await resolveAccountInfo(this.defaultAccountService, this.authenticationService);
		if (requestId !== this.accountRequestCounter || this._store.isDisposed) {
			return;
		}

		this.accountName = info?.accountName;
		this.accountProviderId = info?.accountProviderId;
		this.accountProviderLabel = info?.accountProviderLabel;
		this.accountIcon = info?.accountIcon;
		this.isAccountLoading = false;
		void this.refreshArniAccount();
		this.refreshAvatar();
		this.renderState();
	}

	private renderState(): void {
		if (!this.container || !this.avatarElement || !this.iconElement || !this.labelElement || !this.badgeElement) {
			return;
		}

		// When we have a session but entitlement hasn't resolved yet,
		// treat as Unresolved to avoid showing "Agents Signed Out".
		const entitlement = this.accountName && this.chatEntitlementService.entitlement === ChatEntitlement.Unknown
			? ChatEntitlement.Unresolved
			: this.chatEntitlementService.entitlement;
		const state = getAccountTitleBarState({
			isAccountLoading: this.isAccountLoading,
			accountName: this.accountName,
			accountProviderLabel: this.accountProviderLabel,
			entitlement,
			sentiment: this.chatEntitlementService.sentiment,
			quotas: this.chatEntitlementService.quotas,
			allowSignedOutWhenUsable: this.allowSignedOutWhenUsable.get(),
		});
		this.lastState = state;

		this.container.classList.remove('kind-default', 'kind-accent', 'kind-warning', 'kind-prominent');
		this.container.classList.add(`kind-${state.kind}`);
		this.container.classList.toggle('menu-visible', this.isMenuVisible);
		this.container.setAttribute('aria-label', state.ariaLabel);

		const badgeKey = getAccountTitleBarBadgeKey(state);
		if (badgeKey !== this.lastBadgeKey) {
			this.lastBadgeKey = badgeKey;
			this.dismissedBadgeKey = undefined;
		}

		const shouldShowDotBadge = !!badgeKey && badgeKey !== this.dismissedBadgeKey;
		const loadedAvatarUrl = !this.isAccountLoading ? this.loadedAvatarUrl : undefined;
		const hasLoadedAvatar = !!loadedAvatarUrl;
		const titleBarIcon = this.arniAccount || isArniProductAuthProvider(this.accountProviderId ?? '') ? Codicon.account : state.dotBadge ? Codicon.account : state.icon;

		this.avatarElement.classList.toggle('visible', hasLoadedAvatar);
		this.avatarElement.alt = this.getAvatarAltText(hasLoadedAvatar);
		if (hasLoadedAvatar) {
			if (this.avatarElement.src !== loadedAvatarUrl) {
				this.avatarElement.src = loadedAvatarUrl;
			}
		} else {
			this.avatarElement.removeAttribute('src');
		}

		const providerMark = this.getArniProviderMark();
		this.iconElement.className = providerMark
			? `sessions-account-titlebar-widget-icon arni-provider-mark ${providerMark}`
			: `sessions-account-titlebar-widget-icon ${ThemeIcon.asClassName(titleBarIcon)}`;
		this.iconElement.classList.toggle('hidden', hasLoadedAvatar);
		const arni = this.arniAccount;
		this.container.classList.toggle('arni-account-visible', !!arni);
		const activeBudget = arni?.budget?.enabled && !arni.budget.expired ? arni.budget : undefined;
		const activePlan = activeArniTariffPlan(arni?.tariffPlan);
		const mainBalance = activeBudget ? arniBudgetTotalMicros(activeBudget, activePlan) : (activePlan ? Math.max(0, activePlan.periodLeftMicros) : 0);
		const bonus = activeArniDeepSeekBonus(arni?.budget);
		const availability = activeBudget ? arniBudgetAvailability(activeBudget, activePlan) : undefined;
		const limitName = availability?.limit === 'fiveHour' ? localize('arni.limitFiveHour', "5 ч") : availability?.limit === 'weekly' ? localize('arni.limitWeekly', "неделя") : undefined;
		// The whole balance comes first; the rate-window cap is shown only when it is what limits spending now.
		const availableNow = limitName ? localize('arni.availableNowTitle', " (сейчас доступно {0} · {1})", this.formatArniAmount(availability?.availableMicros ?? 0), limitName) : '';
		const planPeriodPct = activePlan ? arniRemainingPercent(activePlan.periodLeftMicros, activePlan.periodGrantedMicros) : undefined;
		if (bonus) {
			this.labelElement.textContent = localize('arni.balanceWithBonus', "{0}*", this.formatArniAmount(mainBalance + bonus.balanceMicros));
		} else if (arni && activePlan) {
			const periodPct = planPeriodPct ?? 0;
			const limitingWindow = availability?.limit === 'fiveHour' ? activeBudget?.fiveHour : availability?.limit === 'weekly' ? activeBudget?.weekly : undefined;
			const winPct = limitingWindow ? arniBudgetWindowRemainingPercent(limitingWindow, true) : undefined;
			if (limitName && winPct !== undefined && winPct < periodPct) {
				this.labelElement.textContent = localize('arni.planTitleBarLimited', "{0} · осталось {1}% ({2}: {3}%)", activePlan.title, periodPct, limitName, winPct);
			} else {
				this.labelElement.textContent = localize('arni.planTitleBarPercent', "{0} · осталось {1}%", activePlan.title, periodPct);
			}
		} else {
			this.labelElement.textContent = arni ? localize('arni.balanceTitle', "Баланс: {0}{1} · {2}", this.formatArniAmount(mainBalance), availableNow, arni.email) : '';
		}
		const isExhausted = !bonus && (availability?.level === 'exhausted' || (planPeriodPct !== undefined && planPeriodPct <= 0));
		const isWarning = !bonus && !isExhausted && (availability?.level === 'warning' || (planPeriodPct !== undefined && planPeriodPct <= 20));
		this.labelElement.classList.toggle('arni-budget-warning', isWarning);
		this.labelElement.classList.toggle('arni-budget-exhausted', isExhausted);
		const bonusTooltip = bonus
			? localize('arni.deepSeekBonusTooltip', "* Из этой суммы {0} доступны только для DeepSeek V4.1 Flash.", this.formatArniAmount(bonus.balanceMicros))
			: undefined;
		if (bonusTooltip) {
			this.container.removeAttribute('title');
			if (this.arniBalanceHover.value) {
				this.arniBalanceHover.value.update(bonusTooltip);
			} else {
				this.arniBalanceHover.value = this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.container, bonusTooltip);
			}
		} else {
			this.arniBalanceHover.clear();
		}
		if (arni) {
			if (!bonusTooltip) {
				this.container.title = activePlan
					? localize('arni.planTitleBarTooltip', "Тариф «{0}» · осталось {1}% · {2}", activePlan.title, planPeriodPct ?? 0, arni.email)
					: this.labelElement.textContent;
			}
			this.container.setAttribute('aria-label', bonusTooltip
				? localize('arni.balanceWithBonusAria', "Баланс {0}. {1}", this.labelElement.textContent, bonusTooltip)
				: this.labelElement.textContent);
		} else {
			this.container.removeAttribute('title');
		}
		this.badgeElement.textContent = '';
		this.badgeElement.classList.toggle('dot-badge', shouldShowDotBadge);
		this.badgeElement.classList.toggle('dot-badge-warning', shouldShowDotBadge && state.dotBadge === 'warning');
		this.badgeElement.classList.toggle('dot-badge-error', shouldShowDotBadge && state.dotBadge === 'error');
		this.badgeElement.style.display = shouldShowDotBadge ? '' : 'none';
		this.renderCodexPanelAvatar();
	}

	private async refreshArniAccount(): Promise<void> {
		if (this.arniAccountRefreshing || !isArniProductAuthProvider(this.accountProviderId ?? '')) { return; }
		this.arniAccountRefreshing = true;
		const request = this.accountRequestCounter;
		try {
			const account = await this.commandService.executeCommand<IArniAccountSummary | undefined>('arni.getAccountSummary');
			if (request === this.accountRequestCounter && !this._store.isDisposed) {
				this.arniAccount = account;
				this.renderState();
			}
		} catch {
			// Keep account controls usable while the extension starts or the API is offline.
		} finally {
			this.arniAccountRefreshing = false;
		}
	}

	private getAvatarAltText(hasLoadedAvatar: boolean): string {
		if (hasLoadedAvatar && this.accountProviderId === 'github' && this.accountName) {
			return localize('accountAvatarAlt', "Изображение профиля {0}", this.accountName);
		}

		return localize('accountAvatarAltFallback', "Изображение профиля");
	}

	private getCodexAvatarAltText(): string {
		return this.codexAccountService.account.email
			? localize('chatGPTAvatarAlt', "ChatGPT profile image for {0}", this.codexAccountService.account.email)
			: localize('chatGPTAvatarAltFallback', "ChatGPT profile image");
	}

	private renderCodexPanelAvatar(): void {
		if (!this.codexPanelAvatarElement || !this.codexPanelIconElement) {
			return;
		}
		const avatarUrl = this.loadedCodexAvatarUrl;
		this.codexPanelAvatarElement.classList.toggle('hidden', !avatarUrl);
		this.codexPanelIconElement.classList.toggle('hidden', !!avatarUrl);
		this.codexPanelAvatarElement.alt = this.getCodexAvatarAltText();
		if (avatarUrl) {
			if (this.codexPanelAvatarElement.src !== avatarUrl) {
				this.codexPanelAvatarElement.src = avatarUrl;
			}
		} else {
			this.codexPanelAvatarElement.removeAttribute('src');
		}
	}

	private refreshAvatar(): void {
		const avatarUrl = this.configurationService.getValue<boolean>(ACCOUNTS_AVATAR_SETTING)
			? getAccountProfileImageUrl(this.accountProviderId, this.accountName, this.accountIcon)
			: undefined;
		if (avatarUrl === this.currentAvatarUrl) {
			return;
		}

		this.currentAvatarUrl = avatarUrl;
		this.loadedAvatarUrl = undefined;
		this.avatarLoadDisposable.clear();
		const requestId = ++this.avatarRequestCounter;

		if (!avatarUrl) {
			this.renderState();
			return;
		}

		const image = new Image();
		image.referrerPolicy = 'no-referrer';
		const clearHandlers = () => {
			image.onload = null;
			image.onerror = null;
		};
		image.onload = () => {
			if (requestId !== this.avatarRequestCounter) {
				return;
			}

			this.loadedAvatarUrl = avatarUrl;
			this.renderState();
			clearHandlers();
		};
		image.onerror = () => {
			if (requestId !== this.avatarRequestCounter) {
				return;
			}

			this.loadedAvatarUrl = undefined;
			this.renderState();
			clearHandlers();
		};
		this.avatarLoadDisposable.value = toDisposable(() => {
			clearHandlers();
			image.src = '';
		});
		image.src = avatarUrl;
		this.renderState();
	}

	private refreshCodexAvatar(): void {
		const account = this.codexAccountService.account;
		const avatarUrl = this.configurationService.getValue<boolean>(ACCOUNTS_AVATAR_SETTING) && account.status === 'signedIn'
			? account.profileImageDataUri
			: undefined;
		if (avatarUrl === this.currentCodexAvatarUrl) {
			return;
		}

		this.currentCodexAvatarUrl = avatarUrl;
		this.loadedCodexAvatarUrl = undefined;
		this.codexAvatarLoadDisposable.clear();
		const requestId = ++this.codexAvatarRequestCounter;

		if (!avatarUrl) {
			this.renderState();
			return;
		}

		const image = new Image();
		image.referrerPolicy = 'no-referrer';
		const clearHandlers = () => {
			image.onload = null;
			image.onerror = null;
		};
		image.onload = () => {
			if (requestId !== this.codexAvatarRequestCounter) {
				return;
			}

			this.loadedCodexAvatarUrl = avatarUrl;
			this.renderState();
			clearHandlers();
		};
		image.onerror = () => {
			if (requestId !== this.codexAvatarRequestCounter) {
				return;
			}

			this.loadedCodexAvatarUrl = undefined;
			this.renderState();
			clearHandlers();
		};
		this.codexAvatarLoadDisposable.value = toDisposable(() => {
			clearHandlers();
			image.src = '';
		});
		image.src = avatarUrl;
		this.renderState();
	}

	private getHoverTarget(): { targetElements: HTMLElement[]; x: number } {
		const { left, width } = getDomNodePagePosition(this.container!);
		return {
			targetElements: [this.container!],
			x: left + width - SESSIONS_ACCOUNT_TITLEBAR_PANEL_WIDTH,
		};
	}

	private showCombinedPanel(): void {
		if (!this.container) {
			return;
		}

		if (this.isMenuVisible) {
			this.hoverService.hideHover(true);
			this.clickPanelDisposable.clear();
			return;
		}

		this.hoverService.hideHover(true);
		this.clickPanelDisposable.clear();

		const panelStore = new DisposableStore();
		this.clickPanelDisposable.value = panelStore;

		const badgeKey = getAccountTitleBarBadgeKey(this.lastState);
		if (badgeKey) {
			this.dismissedBadgeKey = badgeKey;
		}

		this.isMenuVisible = true;
		this.container.classList.add('menu-visible');
		this.renderState();

		panelStore.add({
			dispose: () => {
				this.isMenuVisible = false;
				this.container?.classList.remove('menu-visible');
				this.renderState();
				this.container?.focus();
			}
		});

		const panelContent = this.createCombinedPanelContent(panelStore);
		const hoverWidget = this.hoverService.showInstantHover({
			content: panelContent,
			target: this.getHoverTarget(),
			additionalClasses: ['sessions-account-titlebar-panel-hover'],
			position: { hoverPosition: HoverPosition.BELOW },
			persistence: { sticky: true, hideOnHover: false },
			appearance: { showPointer: false, skipFadeInAnimation: true, maxHeightRatio: 0.8 },
		}, true);

		if (hoverWidget) {
			panelStore.add(hoverWidget);
		}

		panelStore.add(disposableWindowInterval(mainWindow, () => {
			if (!panelContent.isConnected || hoverWidget?.isDisposed) {
				this.clickPanelDisposable.clear();
			}
		}, 500));
	}

	private formatArniAmount(micros: number, fractionDigits = 2): string {
		return formatArniMoney(micros, this.configurationService.getValue<string>('arni.billing.displayCurrency'), this.arniAccount?.billingRates, fractionDigits);
	}

	private renderArniBudgetWindow(parent: HTMLElement, label: string, budgetWindow: IArniBudgetWindow, budget: IArniBudget, plan?: IArniTariffPlan | null): void {
		const row = append(parent, $('.arni-budget-window'));
		const ignoreRequests = Boolean(activeArniTariffPlan(plan));
		const reset = budgetWindow.resetsAt
			? localize('arni.windowReset', "сброс {0}", safeIntl.DateTimeFormat(language, { weekday: 'short', hour: '2-digit', minute: '2-digit' }).value.format(new Date(budgetWindow.resetsAt)))
			: localize('arni.windowNotStarted', "начнётся с первого запроса");
		if (ignoreRequests) {
			const remShare = arniBudgetWindowRemainingShare(budgetWindow, true);
			const remPct = Math.round(remShare * 100);
			const headerRow = append(row, $('.arni-quota-row'));
			append(headerRow, $('span.arni-quota-label')).textContent = label;
			append(headerRow, $('span.arni-quota-pct')).textContent = `${remPct}%`;
			const bar = append(row, $('.arni-budget-bar'));
			bar.setAttribute('role', 'progressbar');
			bar.setAttribute('aria-label', label);
			bar.setAttribute('aria-valuenow', String(remPct));
			const fill = append(bar, $('.arni-budget-bar-fill'));
			fill.style.width = `${remPct}%`;
			fill.classList.toggle('arni-budget-warning', remShare > 0 && remShare <= 0.2);
			fill.classList.toggle('arni-budget-exhausted', remShare <= 0);
			append(row, $('.arni-quota-meta')).textContent = reset;
			return;
		}
		// A window limit above the remaining balance is only a ceiling; saying "of 822 ₽" next to a 238 ₽ balance reads as money that is not there.
		const limiting = arniBudgetWindowLimits(budget, budgetWindow, plan);
		append(row, $('div')).textContent = limiting
			? localize('arni.windowUsageLimiting', "{0}: потрачено {1} из {2} · можно ещё {3} · запросы {4} из {5} · {6}", label, this.formatArniAmount(budgetWindow.usedMicros), this.formatArniAmount(budgetWindow.limitMicros), this.formatArniAmount(arniBudgetWindowRemainingMicros(budgetWindow)), budgetWindow.requests, budgetWindow.requestLimit, reset)
			: localize('arni.windowUsageCeiling', "{0}: потрачено {1} · лимит {2} выше остатка и не ограничивает · запросы {3} из {4} · {5}", label, this.formatArniAmount(budgetWindow.usedMicros), this.formatArniAmount(budgetWindow.limitMicros), budgetWindow.requests, budgetWindow.requestLimit, reset);
		const share = arniBudgetWindowShare(budgetWindow, false);
		const bar = append(row, $('.arni-budget-bar'));
		bar.setAttribute('role', 'progressbar');
		bar.setAttribute('aria-label', label);
		bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
		const fill = append(bar, $('.arni-budget-bar-fill'));
		fill.style.width = `${Math.round(share * 100)}%`;
		fill.classList.toggle('arni-budget-warning', share >= 0.8 && share < 1);
		fill.classList.toggle('arni-budget-exhausted', share >= 1);
	}

	private createCombinedPanelContent(panelStore: DisposableStore): HTMLElement {
		const panel = $('div.sessions-account-titlebar-panel');
		if (this.arniAccount) {
			const arni = this.arniAccount;
			const summary = append(panel, $('.arni-account-summary'));
			const panelBudget = arni.budget?.enabled && !arni.budget.expired ? arni.budget : undefined;
			const activePlan = activeArniTariffPlan(arni.tariffPlan);
			const dateFormatter = safeIntl.DateTimeFormat(language, { day: 'numeric', month: 'long', year: 'numeric' });
			const shortDateFormatter = safeIntl.DateTimeFormat(language, { day: 'numeric', month: 'short', year: 'numeric' });
			if (activePlan) {
				const paidUntil = activePlan.paidUntil ? new Date(activePlan.paidUntil) : undefined;
				const header = append(summary, $('.arni-plan-header'));
				append(header, $('strong.arni-plan-title')).textContent = localize('arni.activePlanTitle', "Тариф «{0}»", activePlan.title);
				if (paidUntil && !Number.isNaN(paidUntil.getTime())) {
					append(header, $('span.arni-plan-until')).textContent = localize('arni.planUntilShort', "до {0}", shortDateFormatter.value.format(paidUntil));
				}

				// Card 1: 30-day main plan period
				const periodCard = append(summary, $('.arni-quota-card'));
				const periodRow = append(periodCard, $('.arni-quota-row'));
				append(periodRow, $('span.arni-quota-label')).textContent = localize('arni.planPeriodTitle', "Основной лимит · 30 дней");
				const pct = arniRemainingPercent(activePlan.periodLeftMicros, activePlan.periodGrantedMicros);
				append(periodRow, $('span.arni-quota-pct')).textContent = `${pct}%`;
				const share = arniTariffPeriodShare(activePlan);
				const bar = append(periodCard, $('.arni-budget-bar'));
				bar.setAttribute('role', 'progressbar');
				bar.setAttribute('aria-label', localize('arni.planPeriodProgress', "Основной лимит на 30 дней"));
				bar.setAttribute('aria-valuenow', String(pct));
				const fill = append(bar, $('.arni-budget-bar-fill'));
				fill.style.width = `${pct}%`;
				fill.classList.toggle('arni-budget-warning', share > 0 && share <= 0.2);
				fill.classList.toggle('arni-budget-exhausted', share <= 0);
				const periodEndsAt = activePlan.periodEndsAt ? new Date(activePlan.periodEndsAt) : undefined;
				if (periodEndsAt && !Number.isNaN(periodEndsAt.getTime())) {
					append(periodCard, $('.arni-quota-meta')).textContent = localize('arni.planPeriodRenewsAt', "Обновится {0}", dateFormatter.value.format(periodEndsAt));
				}
				if (panelBudget && panelBudget.balanceMicros > 0) {
					append(periodCard, $('.arni-quota-meta')).textContent = localize('arni.extraTopUpBalance', "Доп. баланс (докупка): {0}", this.formatArniAmount(panelBudget.balanceMicros));
				}

				// Card 2: Amazon bonus
				if (activePlan.amazonLeftMicros > 0) {
					const amazonCard = append(summary, $('.arni-quota-card.arni-quota-card-bonus'));
					const amazonRow = append(amazonCard, $('.arni-quota-row'));
					const titleGroup = append(amazonRow, $('.arni-quota-title-group'));
					append(titleGroup, $('span.arni-quota-label')).textContent = localize('arni.amazonBonusTitle', "Бонус Amazon");
					append(titleGroup, $('span.arni-bonus-pill')).textContent = localize('arni.amazonBonusFreePill', "Бесплатно");
					if ((activePlan.amazonGrantedMicros ?? 0) > 0) {
						const amazonPct = arniRemainingPercent(activePlan.amazonLeftMicros, activePlan.amazonGrantedMicros!);
						append(amazonRow, $('span.arni-quota-pct')).textContent = `${amazonPct}%`;
						const amazonBar = append(amazonCard, $('.arni-budget-bar'));
						amazonBar.setAttribute('role', 'progressbar');
						amazonBar.setAttribute('aria-label', localize('arni.amazonBonusProgress', "Бонус Amazon"));
						amazonBar.setAttribute('aria-valuenow', String(amazonPct));
						const amazonFill = append(amazonBar, $('.arni-budget-bar-fill.arni-budget-bonus'));
						amazonFill.style.width = `${amazonPct}%`;
						amazonFill.classList.toggle('arni-budget-warning', amazonPct > 0 && amazonPct <= 20);
						amazonFill.classList.toggle('arni-budget-exhausted', amazonPct <= 0);
					} else {
						append(amazonRow, $('span.arni-quota-pct')).textContent = this.formatArniAmount(activePlan.amazonLeftMicros);
					}
					append(amazonCard, $('.arni-quota-meta')).textContent = localize('arni.amazonBonusHint', "Списывается первым на моделях Amazon");
				}
			} else if (arni.tariffPlan) {
				append(summary, $('strong')).textContent = arni.email;
				const ended = arni.tariffPlan.paidUntil ? new Date(arni.tariffPlan.paidUntil) : undefined;
				const endedText = ended && !Number.isNaN(ended.getTime())
					? localize('arni.planEndedAt', " {0}", dateFormatter.value.format(ended))
					: '';
				append(summary, $('strong.arni-account-balance')).textContent = localize('arni.expiredPlanHeader', "Тариф «{0}» закончился{1}", arni.tariffPlan.title, endedText);
				if (panelBudget && panelBudget.balanceMicros > 0) {
					append(summary, $('div')).textContent = localize('arni.totalBalance', "Остаток на счёте: {0}", this.formatArniAmount(panelBudget.balanceMicros));
				}
			} else {
				append(summary, $('strong')).textContent = arni.email;
				append(summary, $('strong.arni-account-balance')).textContent = localize('arni.totalBalance', "Остаток на счёте: {0}", this.formatArniAmount(panelBudget ? arniBudgetTotalMicros(panelBudget) : 0));
			}
			const bonus = activeArniDeepSeekBonus(arni.budget);
			if (bonus) {
				const expiresAt = safeIntl.DateTimeFormat(language, {
					day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
					timeZone: 'Asia/Almaty', timeZoneName: 'short',
				}).value.format(new Date(bonus.expiresAt));
				append(summary, $('div')).textContent = localize('arni.deepSeekBonusBalance', "Бонус DeepSeek V4.1 Flash: {0} из {1} · до {2}",
					this.formatArniAmount(bonus.balanceMicros), this.formatArniAmount(bonus.grantedMicros), expiresAt);
				append(summary, $('div')).textContent = localize('arni.deepSeekBonusLimits', "Доступно из бонуса: {0} на 5 часов · {1} на неделю",
					this.formatArniAmount(Math.min(bonus.balanceMicros, bonus.fiveHour.remainingMicros)),
					this.formatArniAmount(Math.min(bonus.balanceMicros, bonus.weekly.remainingMicros)));
			}
			if (panelBudget && !activePlan) {
				const panelAvailability = arniBudgetAvailability(panelBudget);
				const validUntil = new Date(panelBudget.validUntil);
				if (!Number.isNaN(validUntil.getTime())) {
					append(summary, $('div')).textContent = validUntil.getUTCFullYear() >= 2099
						? localize('arni.validOpen', "Без срока")
						: localize('arni.validUntil', "Действует до {0}", dateFormatter.value.format(validUntil));
				}
				append(summary, $('div')).textContent = panelAvailability.limit === 'balance'
					? localize('arni.availableNowBalance', "Доступно сейчас: {0}", this.formatArniAmount(panelAvailability.availableMicros))
					: localize('arni.availableNowLimited', "Доступно сейчас: {0} (ограничено лимитом: {1})", this.formatArniAmount(panelAvailability.availableMicros),
						panelAvailability.limit === 'fiveHour' ? localize('arni.windowFiveHour', "5 часов") : localize('arni.windowWeekly', "Неделя"));
			}
			if (!arni.tariffPlan) {
				append(summary, $('div')).textContent = localize('arni.plan', "Тариф: {0}", arni.plan === 'FREE' ? localize('arni.freePlan', "Бесплатный") : arni.plan);
			}
			if (arni.budget) {
				const shouldShowBudgetState = !activePlan || arni.budget.expired || !arni.budget.enabled;
				if (arni.budget.limitsEnabled !== false && (arni.budget.fiveHour || arni.budget.weekly)) {
					if (activePlan) {
						// Card 3: Current short-term rate limits (Variant B: stacked vertically)
						const rateCard = append(summary, $('.arni-quota-card'));
						append(rateCard, $('.arni-quota-section-title')).textContent = localize('arni.currentLimitsSection', "Текущие лимиты");
						const rateStack = append(rateCard, $('.arni-rate-stack'));
						if (arni.budget.fiveHour) { this.renderArniBudgetWindow(rateStack, localize('arni.windowFiveHour', "5 часов"), arni.budget.fiveHour, arni.budget, activePlan); }
						if (arni.budget.weekly) { this.renderArniBudgetWindow(rateStack, localize('arni.windowWeekly', "Неделя"), arni.budget.weekly, arni.budget, activePlan); }
					} else {
						if (arni.budget.fiveHour) { this.renderArniBudgetWindow(summary, localize('arni.windowFiveHour', "5 часов"), arni.budget.fiveHour, arni.budget, activePlan); }
						if (arni.budget.weekly) { this.renderArniBudgetWindow(summary, localize('arni.windowWeekly', "Неделя"), arni.budget.weekly, arni.budget, activePlan); }
					}
				}
				if (shouldShowBudgetState) {
					append(summary, $('.arni-quota-footer-meta')).textContent = localize('arni.budgetState', "Доступ к платным моделям: {0}",
						arni.budget.expired ? localize('arni.expired', "срок истёк") : arni.budget.enabled ? localize('arni.enabled', "активен") : localize('arni.paused', "приостановлен"));
				}
			}
			if (!arni.budget && !arni.tariffPlan) {
				const stepsRow = append(summary, $('.arni-budget-window'));
				append(stepsRow, $('div')).textContent = localize('arni.freeStepsRemainingBar', "Бесплатные шаги: осталось {0} из {1}", arni.freeSteps.remaining, arni.freeSteps.limit);
				const stepPct = arni.freeSteps.limit > 0 ? Math.min(100, Math.max(0, Math.round(arni.freeSteps.remaining / arni.freeSteps.limit * 100))) : 0;
				const bar = append(stepsRow, $('.arni-budget-bar'));
				bar.setAttribute('role', 'progressbar');
				bar.setAttribute('aria-label', localize('arni.freeStepsProgress', "Бесплатные шаги"));
				bar.setAttribute('aria-valuenow', String(stepPct));
				const fill = append(bar, $('.arni-budget-bar-fill'));
				fill.style.width = `${stepPct}%`;
				fill.classList.toggle('arni-budget-warning', stepPct > 0 && stepPct <= 20);
				fill.classList.toggle('arni-budget-exhausted', stepPct <= 0);
			} else {
				append(summary, $('.arni-quota-footer-meta')).textContent = localize('arni.stepsRemaining', "Бесплатные шаги: {0} из {1}", arni.freeSteps.remaining, arni.freeSteps.limit);
			}
			if (arni.chatCostMicros !== undefined) {
				append(summary, $('.arni-quota-footer-meta')).textContent = localize('arni.chatSpend', "Последний чат: {0}", this.formatArniAmount(arni.chatCostMicros, 6));
			}
			const links = append(summary, $('.arni-billing-links'));
			for (const item of getArniBillingLinks(arni.plansOpen, arni.tariffPlan)) {
				const link = append(links, $('button', { type: 'button' }));
				link.textContent = item.label;
				if (item.primary) {
					link.classList.add('arni-billing-primary');
				}
				panelStore.add(addDisposableListener(link, EventType.CLICK, () => {
					this.hoverService.hideHover(true);
					this.clickPanelDisposable.clear();
					void this.openerService.open(URI.parse(`https://chat.arnion.kz/#${item.section}`));
				}));
			}
		}

		// Build the menu actions once and partition them.
		const menu = this.menuService.createMenu(AccountMenu, this.contextKeyService);
		const rawActions: IAction[] = [];
		fillInActionBarActions(menu.getActions(), rawActions);
		menu.dispose();
		const codexAccount = this.codexAccountService.account;
		const codexAccountVisible = shouldShowCodexAccount(this.configurationService, true);
		const partitioned = this.partitionMenuActions(rawActions);

		const identities = append(panel, $('.sessions-account-titlebar-panel-identities'));
		if (this.accountName || this.isAccountLoading) {
			const copilotAccount = append(identities, $('section.sessions-account-titlebar-panel-provider-account', {
				'aria-label': localize('accountSectionLabel', "Аккаунт")
			}));
			const copilotIdentity = append(copilotAccount, $('.sessions-account-titlebar-panel-provider-identity'));
			const loadedAvatarUrl = !this.isAccountLoading ? this.loadedAvatarUrl : undefined;
			if (loadedAvatarUrl) {
				const avatar = append(copilotIdentity, $('img.sessions-account-titlebar-panel-provider-avatar', {
					alt: this.getAvatarAltText(true),
					draggable: 'false',
					src: loadedAvatarUrl,
				})) as HTMLImageElement;
				avatar.decoding = 'async';
				avatar.referrerPolicy = 'no-referrer';
			} else {
				const accountIcon = append(copilotIdentity, $('span.sessions-account-titlebar-panel-provider-icon', { 'aria-hidden': 'true' }));
				const providerMark = this.getArniProviderMark();
				if (providerMark) {
					accountIcon.classList.add('arni-provider-mark', providerMark);
				} else {
					accountIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.account));
				}
			}
			const title = append(copilotIdentity, $('div.sessions-account-titlebar-panel-provider-name'));
			title.textContent = this.getPanelHeaderLabel();
			const copilotActions = append(copilotIdentity, $('.sessions-account-titlebar-panel-provider-actions'));
			const copilotActionBar = panelStore.add(new ActionBar(copilotActions));
			panelStore.add(copilotActionBar.onWillRun(() => {
				this.hoverService.hideHover(true);
				this.clickPanelDisposable.clear();
			}));
			copilotActionBar.push(panelStore.add(new Action(
				'copilot.openAgentCustomizations',
				localize('openCopilotAgentCustomizations', "Настройка агентов"),
				ThemeIcon.asClassName(Codicon.settingsGear),
				true,
				() => this.commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, {
					sessionType: SessionType.AgentHostCopilot,
					section: AICustomizationManagementSection.Agents,
				}),
			)), { icon: true, label: false });
			if (partitioned.signOut) {
				copilotActionBar.push(partitioned.signOut, { icon: true, label: false });
			}
			if (!isArniProductAuthProvider(this.accountProviderId ?? '')) { this.appendCopilotUsage(copilotAccount, panelStore); }
		} else if (partitioned.signIn) {
			const copilotAccount = append(identities, $('section.sessions-account-titlebar-panel-provider-account.signed-out', {
				'aria-label': localize('accountSectionLabel', "Аккаунт")
			}));
			const copilotIdentity = append(copilotAccount, $('.sessions-account-titlebar-panel-provider-identity'));
			const accountIcon = append(copilotIdentity, $('span.sessions-account-titlebar-panel-provider-icon', { 'aria-hidden': 'true' }));
			accountIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.account));
			const signInActions = append(copilotIdentity, $('.sessions-account-titlebar-panel-provider-sign-in-actions'));
			const signInActionBar = panelStore.add(new ActionBar(signInActions));
			panelStore.add(signInActionBar.onWillRun(() => {
				this.hoverService.hideHover(true);
				this.clickPanelDisposable.clear();
			}));
			signInActionBar.push(partitioned.signIn, { icon: false, label: true });
		}

		if (hasSignedInCodexChatGPTAccount(codexAccount, codexAccountVisible)) {
			const accountSection = append(identities, $('section.sessions-account-titlebar-panel-provider-account', {
				'aria-label': localize('chatGPTAccountSectionLabel', "ChatGPT account")
			}));
			const accountIdentity = append(accountSection, $('.sessions-account-titlebar-panel-provider-identity'));
			const avatar = append(accountIdentity, $('img.sessions-account-titlebar-panel-provider-avatar', {
				alt: this.getCodexAvatarAltText(),
				draggable: 'false',
			})) as HTMLImageElement;
			avatar.decoding = 'async';
			avatar.referrerPolicy = 'no-referrer';
			const accountIcon = append(accountIdentity, $('span.sessions-account-titlebar-panel-provider-icon', { 'aria-hidden': 'true' }));
			accountIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.openai));
			this.codexPanelAvatarElement = avatar;
			this.codexPanelIconElement = accountIcon;
			this.renderCodexPanelAvatar();
			panelStore.add(toDisposable(() => {
				if (this.codexPanelAvatarElement === avatar) {
					this.codexPanelAvatarElement = undefined;
				}
				if (this.codexPanelIconElement === accountIcon) {
					this.codexPanelIconElement = undefined;
				}
			}));
			const accountName = append(accountIdentity, $('.sessions-account-titlebar-panel-provider-name'));
			accountName.textContent = codexAccount.email ?? localize('chatGPTAccountName', "ChatGPT");
			const accountActions = append(accountIdentity, $('.sessions-account-titlebar-panel-provider-actions'));
			const accountActionBar = panelStore.add(new ActionBar(accountActions));
			panelStore.add(accountActionBar.onWillRun(() => {
				this.hoverService.hideHover(true);
				this.clickPanelDisposable.clear();
			}));
			accountActionBar.push(panelStore.add(new Action(
				'codex.manageChatGPTModels',
				localize('manageChatGPTModels', "Manage ChatGPT Models"),
				ThemeIcon.asClassName(Codicon.openai),
				true,
				() => this.commandService.executeCommand(MANAGE_CHAT_COMMAND_ID, '@provider:"ChatGPT"'),
			)), { icon: true, label: false });
			accountActionBar.push(panelStore.add(new Action(
				'codex.openAgentCustomizations',
				localize('openCodexAgentCustomizations', "Agent Customizations for Codex"),
				ThemeIcon.asClassName(Codicon.settingsGear),
				true,
				() => this.commandService.executeCommand(AICustomizationManagementCommands.OpenEditor, {
					sessionType: SessionType.AgentHostCodex,
					section: AICustomizationManagementSection.HarnessSettings,
				}),
			)), { icon: true, label: false });
			accountActionBar.push(panelStore.add(new Action(
				'codex.signOutOfChatGPT',
				localize('signOutOfChatGPT', "Sign Out"),
				ThemeIcon.asClassName(Codicon.signOut),
				true,
				() => this.codexAccountService.signOut(),
			)), { icon: true, label: false });
			this.appendChatGPTUsage(accountSection);
		} else {
			const codexAccountActions = createCodexAccountMenuActions(this.codexAccountService, codexAccountVisible);
			if (codexAccountActions.length) {
				const accountSection = append(identities, $('section.sessions-account-titlebar-panel-provider-account.signed-out', {
					'aria-label': localize('chatGPTAccountSectionLabel', "ChatGPT account")
				}));
				const accountIdentity = append(accountSection, $('.sessions-account-titlebar-panel-provider-identity'));
				const accountIcon = append(accountIdentity, $('span.sessions-account-titlebar-panel-provider-icon', { 'aria-hidden': 'true' }));
				accountIcon.classList.add(...ThemeIcon.asClassNameArray(Codicon.openai));
				const signInActions = append(accountIdentity, $('.sessions-account-titlebar-panel-provider-sign-in-actions'));
				const signInActionBar = panelStore.add(new ActionBar(signInActions));
				panelStore.add(signInActionBar.onWillRun(() => {
					this.hoverService.hideHover(true);
					this.clickPanelDisposable.clear();
				}));
				for (const action of codexAccountActions) {
					signInActionBar.push(action instanceof Action ? panelStore.add(action) : action, { icon: false, label: true });
				}
			}
		}

		panelStore.add(this.instantiationService.createInstance(SessionsChatPetAchievementBadges, panel, () => {
			this.hoverService.hideHover(true);
			this.clickPanelDisposable.clear();
			void this.commandService.executeCommand(CHAT_PET_OPEN_ACHIEVEMENTS_COMMAND_ID);
		}));

		if (this.shouldShowCopilotDashboardHover()) {
			const footer = append(panel, $('section.sessions-account-titlebar-panel-footer', {
				'aria-label': localize('sessionsAccountStatusSectionLabel', "Account status")
			}));
			append(footer, this.createCopilotHoverContent({ compactQuotaLayout: true }));
		}

		renderAccountPanelActions(panel, partitioned.personalize, partitioned.other, panelStore, () => {
			this.hoverService.hideHover(true);
			this.clickPanelDisposable.clear();
		});

		if (!this.arniAccount && !isArniProductAuthProvider(this.accountProviderId ?? '') && shouldShowAccountPanelSummary(this.lastState, this.shouldShowCopilotDashboardHover(), this.isAccountLoading)) {
			const contentSection = append(panel, $('.sessions-account-titlebar-panel-content'));
			const summary = append(contentSection, $('.sessions-account-titlebar-panel-summary'));
			summary.textContent = this.lastState.ariaLabel;
		}

		renderAccountProductVersion(panel, this.productService.nameShort, this.productService.version, panelStore, () => {
			this.hoverService.hideHover(true);
			this.clickPanelDisposable.clear();
			void this.commandService.executeCommand('workbench.action.showAboutDialog');
		});

		return panel;
	}

	private appendCopilotUsage(accountSection: HTMLElement, panelStore: DisposableStore): void {
		const usage = append(accountSection, $('.sessions-account-titlebar-panel-provider-usage'));
		const contentStore = panelStore.add(new DisposableStore());

		const render = () => {
			contentStore.clear();
			clearNode(usage);
			this.renderCopilotUsage(usage, contentStore);
		};
		render();

		// The panel is built from the cached snapshot while the embedded dashboard kicks off a
		// fresh entitlement request, so rebuild the row once that lands rather than leaving it
		// stale until the panel is reopened.
		panelStore.add(this.chatEntitlementService.onDidChangeQuotaRemaining(render));
		panelStore.add(this.chatEntitlementService.onDidChangeEntitlement(render));
	}

	private renderCopilotUsage(usage: HTMLElement, store: DisposableStore): void {
		const quota = this.chatEntitlementService.quotas.premiumChat ?? this.chatEntitlementService.quotas.chat;
		const planRow = append(usage, $('.sessions-account-titlebar-panel-provider-metric-row.primary'));
		append(planRow, $('span.sessions-account-titlebar-panel-provider-plan', undefined, this.getCopilotPlanLabel()));

		const quotaUsage = getQuotaUsage(quota);
		if (!quota || !quotaUsage) {
			return;
		}

		const formatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 2, minimumFractionDigits: 0 });

		if (quotaUsage.kind === QuotaUsageKind.CreditsUsed) {
			const creditsFormatted = formatter.value.format(quotaUsage.creditsUsed);
			append(planRow, $('span.sessions-account-titlebar-panel-provider-usage-value', {
				'aria-label': localize('copilotCreditsUsedTotal', "{0} credits used", creditsFormatted)
			}, creditsFormatted));
		} else {
			const usedPercentage = Math.floor(quotaUsage.usedPercentage);
			const percentageLabel = localize('copilotCreditsUsedPercentageValue', "{0}%", usedPercentage);
			const percentageAriaLabel = localize('copilotCreditsUsedPercentage', "{0}% credits used", usedPercentage);
			const { used, total } = quotaUsage;

			// Revealing the ratio is the only interaction, so this is a tab stop only when there is a ratio to reveal.
			const usageValue = append(planRow, $('span.sessions-account-titlebar-panel-provider-usage-value', used !== undefined && total !== undefined ? { tabIndex: 0 } : undefined));
			usageValue.textContent = percentageLabel;
			usageValue.setAttribute('aria-label', percentageAriaLabel);

			if (used !== undefined && total !== undefined) {
				const creditsValue = localize('copilotCreditsUsedRatioValue', "{0} / {1}", formatter.value.format(used), formatter.value.format(total));
				const creditsAriaLabel = localize('copilotCreditsUsedRatio', "{0} / {1} credits used", formatter.value.format(used), formatter.value.format(total));
				const showCredits = () => {
					usageValue.textContent = creditsValue;
					usageValue.setAttribute('aria-label', creditsAriaLabel);
				};
				const showPercentage = () => {
					usageValue.textContent = percentageLabel;
					usageValue.setAttribute('aria-label', percentageAriaLabel);
				};
				store.add(addDisposableListener(usageValue, EventType.MOUSE_ENTER, showCredits));
				store.add(addDisposableListener(usageValue, EventType.MOUSE_LEAVE, showPercentage));
				store.add(addDisposableListener(usageValue, EventType.FOCUS, showCredits));
				store.add(addDisposableListener(usageValue, EventType.BLUR, showPercentage));
			}
		}

		const detailRow = append(usage, $('.sessions-account-titlebar-panel-provider-metric-row.secondary'));
		const resetLabel = this.getCopilotResetLabel(quota);
		if (resetLabel) {
			append(detailRow, $('span.sessions-account-titlebar-panel-provider-reset', undefined, resetLabel));
		} else {
			detailRow.classList.add('without-reset');
		}
		append(detailRow, $('span.sessions-account-titlebar-panel-provider-usage-label', undefined, localize('copilotCreditsUsedLabel', "Credits used")));
	}

	private appendChatGPTUsage(accountSection: HTMLElement): void {
		const account = this.codexAccountService.account;
		const usage = append(accountSection, $('.sessions-account-titlebar-panel-provider-usage'));
		const planRow = append(usage, $('.sessions-account-titlebar-panel-provider-metric-row.primary'));
		append(planRow, $('span.sessions-account-titlebar-panel-provider-plan', undefined, account.planType
			? localize('chatGPTPlan', "ChatGPT {0}", account.planType.charAt(0).toUpperCase() + account.planType.slice(1))
			: localize('chatGPTSubscription', "ChatGPT subscription")));
		if (!account.rateLimit) {
			return;
		}
		const percentageFormatter = safeIntl.NumberFormat(language, { maximumFractionDigits: 0 });
		const usedPercentage = percentageFormatter.value.format(account.rateLimit.usedPercent);
		append(planRow, $('span.sessions-account-titlebar-panel-provider-usage-value', {
			'aria-label': localize('chatGPTLimitUsedPercentage', "{0}% used", usedPercentage),
		}, localize('chatGPTLimitUsedPercentageValue', "{0}%", usedPercentage)));
		const detailRow = append(usage, $('.sessions-account-titlebar-panel-provider-metric-row.secondary'));
		if (account.rateLimit.resetsAt) {
			append(detailRow, $('span.sessions-account-titlebar-panel-provider-reset', undefined, localize(
				'chatGPTLimitReset',
				"{0} resets {1}",
				this.getChatGPTLimitLabel(account.rateLimit.windowDurationMins),
				fromNow(account.rateLimit.resetsAt * 1000, false, true),
			)));
		} else {
			detailRow.classList.add('without-reset');
		}
		append(detailRow, $('span.sessions-account-titlebar-panel-provider-usage-label', undefined, localize('chatGPTLimitUsedLabel', "Limit used")));
	}

	private getCopilotResetLabel(quota: IQuotaSnapshot | undefined): string | undefined {
		const reset = getQuotaReset(quota, this.chatEntitlementService.quotas);
		if (!reset) {
			return undefined;
		}

		return reset.hasTime
			? localize('copilotCreditsResetAt', "Resets {0} at {1}", accountDateFormatter.value.format(reset.date), accountTimeFormatter.value.format(reset.date))
			: localize('copilotCreditsReset', "Resets {0}", accountDateFormatter.value.format(reset.date));
	}

	private getChatGPTLimitLabel(windowDurationMins: number | undefined): string {
		if (windowDurationMins !== undefined) {
			if (Math.abs(windowDurationMins - 7 * 24 * 60) <= 60) {
				return localize('chatGPTWeeklyLimitUsed', "Weekly limit");
			}
			if (Math.abs(windowDurationMins - 24 * 60) <= 60) {
				return localize('chatGPTDailyLimitUsed', "Daily limit");
			}
		}
		return localize('chatGPTUsageLimitUsed', "Usage limit");
	}

	private partitionMenuActions(rawActions: IAction[]): { signIn: IAction | undefined; signOut: IAction | undefined; personalize: IAction[]; other: IAction[] } {
		let signIn: IAction | undefined;
		let signOut: IAction | undefined;
		const personalizeMap = new Map<string, IAction>();
		const other: IAction[] = [];

		const pushSeparator = () => {
			// Collapse runs and skip leading separators so groups whose only
			// items get filtered don't leave orphans behind.
			if (other.length === 0 || other[other.length - 1] instanceof Separator) {
				return;
			}
			other.push(new Separator());
		};

		for (const action of rawActions) {
			if (action instanceof Separator) {
				pushSeparator();
				continue;
			}
			if (action.id === SIGN_OUT_ACTION_ID) {
				signOut = action;
				continue;
			}
			if (action.id === AGENTIC_SIGN_IN_COMMAND_ID) {
				if (!this.isAccountLoading) {
					signIn = action;
				}
				continue;
			}
			if (PERSONALIZE_ACTION_IDS.includes(action.id)) {
				personalizeMap.set(action.id, action);
				continue;
			}
			const updateLabel = ARNI_UPDATE_ACTION_LABELS[action.id];
			other.push(updateLabel ? toAction({
				id: action.id,
				label: updateLabel,
				enabled: action.enabled,
				run: () => action.run(),
			}) : action);
		}

		// Trim trailing separator left after filtering.
		if (other.length > 0 && other[other.length - 1] instanceof Separator) {
			other.pop();
		}

		// Preserve canonical personalize order.
		const personalize = PERSONALIZE_ACTION_IDS
			.map(id => personalizeMap.get(id))
			.filter((a): a is IAction => !!a);

		return { signIn, signOut, personalize, other };
	}

	/** The Arni sign-in provider (yandex, vk, google) whose logo stands for the account, if any. */
	private getArniProviderMark(): string | undefined {
		return this.accountProviderId && isArniProductAuthProvider(this.accountProviderId) ? this.accountProviderId : undefined;
	}

	private getPanelHeaderLabel(): string {
		if (this.accountName) {
			return this.accountName;
		}

		if (this.isAccountLoading) {
			return localize('loadingAccountHeader', "Загрузка аккаунта…");
		}

		return localize('accountMenuHeaderFallback', "Аккаунт");
	}

	private getCopilotPlanLabel(): string {
		switch (this.chatEntitlementService.entitlement) {
			case ChatEntitlement.Available:
			case ChatEntitlement.Free:
			case ChatEntitlement.EDU:
			case ChatEntitlement.Pro:
			case ChatEntitlement.ProPlus:
			case ChatEntitlement.Business:
			case ChatEntitlement.Enterprise:
			case ChatEntitlement.Max:
				return getChatPlanName(this.chatEntitlementService.entitlement);
			default:
				return '';
		}
	}

	private shouldShowCopilotDashboardHover(): boolean {
		// Copilot usage/index diagnostics have no user-facing flow in Arni yet.
		return false;
	}

	private createCopilotHoverContent(extraOptions?: Partial<IChatStatusDashboardOptions>): HTMLElement {
		const store = new DisposableStore();
		this.copilotDashboardStore.value = store;
		const dashboardElement = ChatStatusDashboard.instantiateInContents(this.instantiationService, store, {
			disableInlineSuggestionsSettings: true,
			disableModelSelection: true,
			disableProviderOptions: true,
			disableCompletionsSnooze: true,
			disableQuickSettingsCollapsible: true,
			...extraOptions,
		});

		store.add(disposableWindowInterval(mainWindow, () => {
			if (!dashboardElement.isConnected) {
				store.dispose();
			}
		}, 2000));

		return dashboardElement;
	}
}

function hasCodexAccountPanelContentChanged(previous: ICodexAccountViewInfo, current: ICodexAccountViewInfo): boolean {
	return previous.status !== current.status
		|| previous.email !== current.email
		|| previous.planType !== current.planType
		|| previous.requiresOpenaiAuth !== current.requiresOpenaiAuth
		|| previous.authUrl !== current.authUrl
		|| previous.authUrlNonce !== current.authUrlNonce
		|| previous.rateLimit?.usedPercent !== current.rateLimit?.usedPercent
		|| previous.rateLimit?.windowDurationMins !== current.rateLimit?.windowDurationMins
		|| previous.rateLimit?.resetsAt !== current.rateLimit?.resetsAt;
}

// --- Register custom view item --- //

// Actions registered at module level so Menus.TitleBarRightLayout is non-empty when the
// toolbar is first constructed. The run() is a no-op — rendering is handled by the custom
// view items registered in AccountWidgetContribution.
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SessionsTitleBarAccountWidgetAction,
			title: localize2('agentsAccountStatusTitleBar', "Agents Account and Status"),
			menu: {
				id: Menus.TitleBarRightLayout,
				group: 'navigation',
				order: 100,
				when: IsAuxiliaryWindowContext.toNegated(),
			}
		});
	}

	run(): void { }
});

class AccountWidgetContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessionsWidget';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IAuthenticationService authenticationService: IAuthenticationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const signedIn = ArniAccountSignedInContext.bindTo(contextKeyService);
		const refreshSignedIn = async () => {
			signedIn.set(await hasArniProductSignIn(authenticationService));
		};
		this._register(authenticationService.onDidChangeSessions(event => {
			if (ARNI_PRODUCT_AUTH_PROVIDERS.some(provider => provider.id === event.providerId)) {
				void refreshSignedIn();
			}
		}));
		void refreshSignedIn();

		this._register(actionViewItemService.register(Menus.TitleBarRightLayout, SessionsTitleBarAccountWidgetAction, (action, options) => {
			return instantiationService.createInstance(TitleBarAccountWidget, action, options);
		}, undefined));
	}
}

registerWorkbenchContribution2(AccountWidgetContribution.ID, AccountWidgetContribution, WorkbenchPhase.BlockRestore);

// --- Chat Dashboard Service (real implementation for mobile account sheet) --- //

class ChatDashboardServiceImpl implements IChatDashboardService {
	readonly _serviceBrand: undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) { }

	createDashboardElement(store: DisposableStore): HTMLElement | undefined {
		const dashboardElement = ChatStatusDashboard.instantiateInContents(this.instantiationService, store, {
			disableInlineSuggestionsSettings: true,
			disableModelSelection: true,
			disableProviderOptions: true,
			disableCompletionsSnooze: true,
		});

		store.add(disposableWindowInterval(mainWindow, () => {
			if (!dashboardElement.isConnected) {
				store.dispose();
			}
		}, 2000));

		return dashboardElement;
	}
}

registerSingleton(IChatDashboardService, ChatDashboardServiceImpl, InstantiationType.Delayed);
