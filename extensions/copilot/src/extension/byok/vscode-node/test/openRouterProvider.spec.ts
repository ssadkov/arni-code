/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest';
import { BYOKModelCapabilities } from '../../common/byokProvider';
import { Event } from '../../../../util/vs/base/common/event';
import { DEFAULT_OPENROUTER_MODEL_ID, isOpenRouterBaseUrl, OpenRouterLMProvider, preferredDefaultModelId, rankOpenRouterModelId, resolveArniApiBaseUrl, routedModelLabel, resolveArniBackendOrigin } from '../openRouterProvider';

/**
 * Tests for issue #324671:
 * OpenRouter BYOK previously derived the context window from `top_provider.context_length`,
 * which is the window of the highest-ranked provider — NOT the model's real capability
 * (`context_length`). For multi-provider models this could be off by 32×. These tests
 * verify the fix: the model-level `context_length` is preferred, with `top_provider`
 * used only as a fallback.
 */

/** Exposes the protected `resolveModelCapabilities` for focused testing. */
class TestableOpenRouterLMProvider extends OpenRouterLMProvider {
	public resolveCapabilities(modelData: unknown): BYOKModelCapabilities | undefined {
		return this.resolveModelCapabilities(modelData);
	}

	public backendCandidates = ['https://arni-backend.vercel.app/api'];

	protected override getBackendApiCandidates(): string[] {
		return this.backendCandidates;
	}

	public listModels(silent: boolean, apiKey?: string) {
		return this.getAllModels(silent, apiKey, undefined);
	}

	public modelInfoFor(modelId: string) {
		return this.getModelInfo(modelId, 'https://arni-backend.vercel.app/api');
	}
}

function createProvider(): TestableOpenRouterLMProvider {
	const logService = {
		trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
		show: vi.fn(), createSubLogger: vi.fn(), withExtraTarget: vi.fn(),
	};
	logService.createSubLogger.mockReturnValue(logService);
	logService.withExtraTarget.mockReturnValue(logService);

	return new TestableOpenRouterLMProvider(
		{ getAPIKey: vi.fn().mockResolvedValue(undefined), storeAPIKey: vi.fn(), deleteAPIKey: vi.fn() } as any,
		{ fetch: vi.fn() } as any,
		logService as any,
		{ createInstance: vi.fn().mockReturnValue({}) } as any,
		{ isConfigured: vi.fn().mockReturnValue(false), getConfig: vi.fn(), setConfig: vi.fn(),
			onDidChangeConfiguration: Event.None, getNonExtensionConfig: () => undefined } as any,
		{} as any,
	);
}

describe('OpenRouterLMProvider context window (issue #324671)', () => {
	it('omits per-million prices from picker labels', () => {
		const caps = createProvider().resolveCapabilities({ id: 'test/cheap', name: 'Cheap', context_length: 131072,
			top_provider: { context_length: 131072 }, pricing: { prompt: '0.0000001', completion: '0.0000004' } });
		expect(caps?.name).toBe('Cheap');
	});
	it('labels free vision and caching separately without price tags', () => {
		const caps = createProvider().resolveCapabilities({ id: 'test/vision:free', name: 'Vision', arni_provider: 'openrouter', arni_free: true,
			architecture: { input_modalities: ['text', 'image'] }, context_length: 131072, supported_parameters: ['tools'],
			top_provider: { context_length: 131072, max_completion_tokens: 4096 }, pricing: { prompt: '0', completion: '0' } });
		expect(caps?.name.replace(/\s/g, ' ')).toBe('OpenRouter · Vision · Бесплатно · Изображения');
		expect(caps?.vision).toBe(true);
	});
	it('tells in the picker which models cannot take pictures, uses Amazon and По тарифу, and stays silent when the backend does not say', () => {
		const label = (architecture?: { input_modalities: string[] }, extra: object = {}) => createProvider().resolveCapabilities({ id: 'minimax.test', name: 'MiniMax', arni_provider: 'bedrock', supported_parameters: ['tools'],
			context_length: 131072, top_provider: { context_length: 131072 }, pricing: { prompt: '0.0000003', completion: '0.0000012' }, ...(architecture ? { architecture } : {}), ...extra })?.name.replace(/\s/g, ' ');
		expect([
			label({ input_modalities: ['text'] }),
			label({ input_modalities: ['text', 'image'] }),
			label(),
			label({ input_modalities: ['text', 'image'] }, { arni_bonus: { balanceMicros: 5_000_000, expiresAt: '2099-01-17T00:00:00Z' } }),
			label({ input_modalities: ['text'] }, { arni_provider: 'openrouter', arni_free: true, pricing: { prompt: '0', completion: '0' } }),
		]).toEqual([
			'Amazon · MiniMax · По тарифу · Без изображений',
			'Amazon · MiniMax · По тарифу · Изображения',
			'Amazon · MiniMax · По тарифу',
			'Amazon · MiniMax · Бесплатный бонус · Изображения',
			'OpenRouter · MiniMax · Бесплатно · Без изображений',
		]);
	});
	it('warns in the picker that a red free model is answered by another one', () => {
		const label = (arni_traffic: string) => createProvider().resolveCapabilities({ id: 'test/busy:free', name: 'Busy', arni_provider: 'openrouter', arni_free: true, arni_traffic,
			context_length: 131072, supported_parameters: ['tools'], top_provider: { context_length: 131072 }, pricing: { prompt: '0', completion: '0' } })?.name.replace(/\s/g, ' ');
		expect([label('red'), label('green')]).toEqual([
			'OpenRouter · Busy · Бесплатно · Перегружена, ответит другая',
			'OpenRouter · Busy · Бесплатно',
		]);
	});
	it('names both models in the usage history when a busy free model was replaced', () => {
		// 2026-11-13: Gemma 4 was busy and the API answered with ERNIE; the history showed only ERNIE.
		expect([
			routedModelLabel('baidu/ernie-5.5-flash-preview:free', 'google/gemma-4-26b-a4b-it:free'),
			routedModelLabel('google/gemma-4-26b-a4b-it:free', 'google/gemma-4-26b-a4b-it:free'),
			routedModelLabel('stability.sd3-5-large-v1:0', 'stability.sd3-5-large-v1:0'),
			routedModelLabel('global.anthropic.claude-sonnet-4-6', undefined),
		]).toEqual([
			'baidu/ernie-5.5-flash-preview:free (вместо google/gemma-4-26b-a4b-it:free)',
			'google/gemma-4-26b-a4b-it:free',
			'stability.sd3-5-large-v1:0',
			'global.anthropic.claude-sonnet-4-6',
		]);
	});
	it('labels Amazon from backend metadata and does not infer a route from the model name', () => {
		const data = { id: 'qwen/test', name: 'Qwen', context_length: 131072, top_provider: { context_length: 131072 } };
		expect([
			createProvider().resolveCapabilities({ ...data, arni_provider: 'bedrock' })?.name,
			createProvider().resolveCapabilities({ ...data, arni_provider: 'openrouter' })?.name,
			createProvider().resolveCapabilities(data)?.name,
		]).toEqual(['Amazon · Qwen · По тарифу', 'OpenRouter · Qwen · По тарифу', 'Qwen']);
	});
	it('omits USD prices and preserves Qwen vision and effective limits', () => {
		const caps = createProvider().resolveCapabilities({ id: 'qwen.qwen3-vl-235b-a22b', name: 'Qwen3 VL', supported_parameters: ['tools'],
			architecture: { input_modalities: ['text', 'image'] }, context_length: 262144,
			top_provider: { context_length: 262144, max_completion_tokens: 4096 }, pricing: { prompt: '0.00000053', completion: '0.00000266' } });
		expect({ name: caps?.name, input: caps?.maxInputTokens, output: caps?.maxOutputTokens, vision: caps?.vision, tools: caps?.toolCalling })
			.toEqual({ name: 'Qwen3 VL', input: 258048, output: 4096, vision: true, tools: true });
	});
	it('derives maxInputTokens from the model-level context_length, not top_provider', () => {
		const provider = createProvider();

		// `xiaomi/mimo-v2.5`: the model supports 1M tokens, but the highest-ranked
		// provider only serves 32K. The Xiaomi provider (1M) is not the top provider.
		const caps = provider.resolveCapabilities({
			id: 'xiaomi/mimo-v2.5',
			name: 'MiMo v2.5',
			supported_parameters: ['tools'],
			architecture: { input_modalities: ['text'] },
			context_length: 1048576,            // actual model capability (1M)
			top_provider: { context_length: 32000 }, // highest-ranked provider (32K)
		});

		// Uses the real 1M window minus the default 16K output reserve.
		expect(caps?.maxInputTokens).toBe(1048576 - 16000);
		expect(caps?.maxOutputTokens).toBe(16000);
	});

	it('honors top_provider.max_completion_tokens as the output budget', () => {
		const provider = createProvider();

		const caps = provider.resolveCapabilities({
			id: 'some/reasoning-model',
			name: 'Reasoning Model',
			supported_parameters: ['tools'],
			context_length: 200000,
			top_provider: { context_length: 200000, max_completion_tokens: 64000 },
		});

		expect(caps?.maxOutputTokens).toBe(64000);
		expect(caps?.maxInputTokens).toBe(200000 - 64000);
	});

	it('falls back to top_provider.context_length when the model omits context_length', () => {
		const provider = createProvider();

		const caps = provider.resolveCapabilities({
			id: 'legacy/model',
			name: 'Legacy Model',
			supported_parameters: ['tools'],
			top_provider: { context_length: 128000 },
		});

		expect(caps?.maxInputTokens).toBe(128000 - 16000);
	});

	it('clamps the output reserve so a small-context model keeps a positive prompt budget', () => {
		const provider = createProvider();

		// An 8K model whose provider reports a 16K completion budget larger than the
		// window. Without clamping, maxInputTokens would go negative (8000 - 16000).
		const caps = provider.resolveCapabilities({
			id: 'tiny/model',
			name: 'Tiny Model',
			supported_parameters: ['tools'],
			context_length: 8000,
			top_provider: { context_length: 8000, max_completion_tokens: 16000 },
		});

		// Reserve is capped at half the window, so the prompt budget stays positive.
		expect(caps?.maxOutputTokens).toBe(4000);
		expect(caps?.maxInputTokens).toBe(4000);
	});
});

describe('Arni backend URL', () => {
	it('uses the default origin and /api chat base', () => {
		expect(resolveArniBackendOrigin(undefined)).toBe('https://api.arnion.ru');
		expect(resolveArniApiBaseUrl(undefined)).toBe('https://api.arnion.ru/api');
	});

	it('strips a trailing /api so chat completions hit /api/chat/completions', () => {
		expect(resolveArniApiBaseUrl('https://arni-backend.vercel.app/api')).toBe('https://arni-backend.vercel.app/api');
		expect(resolveArniApiBaseUrl('https://arni-backend.vercel.app/api/')).toBe('https://arni-backend.vercel.app/api');
		expect(resolveArniApiBaseUrl('https://arni-backend.vercel.app')).toBe('https://arni-backend.vercel.app/api');
	});
});

describe('Model discovery records capabilities', () => {
	it('labels active bonus as Бесплатный бонус without money amounts and falls back to По тарифу after expiry', async () => {
		const provider = createProvider();
		const name = 'DeepSeek V4.1 Flash 1017 · бонус $12.40 до 14.12';
		const row = {
			id: 'deepseek/deepseek-v4.1-flash-1017', name, arni_provider: 'openrouter', supported_parameters: ['tools'],
			top_provider: { context_length: 131072 }, arni_bonus: { balanceMicros: 12_400_000, expiresAt: '2099-12-14T18:59:59Z' },
		};
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ arni_managed: true, billingRates: { RUB: 100 }, data: [row] }),
		}));
		try {
			const [model] = await provider.listModels(true, 'local-test-token');
			expect(model.id).toBe(row.id);
			expect(model.name.replace(/\s/g, ' ')).toBe('OpenRouter · DeepSeek V4.1 Flash 1017 · Бесплатный бонус');
			expect(provider.resolveCapabilities({ ...row, arni_bonus: { ...row.arni_bonus, expiresAt: '2000-12-14T18:59:59Z' } })?.name)
				.toBe('OpenRouter · DeepSeek V4.1 Flash 1017 · По тарифу');
		} finally {
			vi.unstubAllGlobals();
			provider.dispose();
		}
	});

	it('keeps tool calling enabled so the request is not stripped of its tools', async () => {
		const provider = createProvider();
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({
				data: [{
					id: 'poolside/laguna-s-2.1:free',
					name: 'Laguna S 2.1',
					supported_parameters: ['tools'],
					context_length: 200000,
					top_provider: { context_length: 200000, max_completion_tokens: 8192 },
				}, {
					id: 'anthropic/claude-haiku-4.5',
					name: 'Claude Haiku 4.5',
					supported_parameters: ['tools'],
					context_length: 200000,
					top_provider: { context_length: 200000, max_completion_tokens: 8192 },
				}],
			}),
		});
		vi.stubGlobal('fetch', fetchMock);

		let models;
		try {
			models = await provider.listModels(true);
		} finally {
			vi.unstubAllGlobals();
		}

		// Paid models wait for the Pro plan, so only the free one is offered.
		expect({
			ids: models.map(model => model.id),
			toolCalls: provider.modelInfoFor('poolside/laguna-s-2.1:free').capabilities.supports.tool_calls,
		}).toEqual({ ids: ['poolside/laguna-s-2.1:free'], toolCalls: true });
	});
});

describe('Non-retryable backend errors', () => {
	it('marks invalid requests for the SDK proxy so it returns HTTP 400 rather than retrying as 502', () => {
		const provider = createProvider();
		try {
			const failure = new Error('Request Failed: 400 {"error":{"code":"bedrock_error","message":"Expected toolResult blocks"}}');
			const mapped = (provider as unknown as { toUserFacingError(error: unknown): unknown }).toUserFacingError(failure);
			expect(mapped).toBeInstanceOf(Error);
			expect((mapped as Error).message).toBe('[arni-user-error] ' + failure.message);
		} finally { provider.dispose(); }
	});

	it('names the limit that has no room for the request instead of calling it used up', () => {
		const provider = createProvider();
		try {
			const notice = (provider as unknown as { budgetNoticeText(error: { code: string }): string });
			expect(['five_hour_limit', 'weekly_limit', 'insufficient_budget'].map(code => notice.budgetNoticeText({ code }))).toEqual([
				'На этот запрос не хватает остатка лимита на 5 часов. Бесплатные модели продолжают работать.',
				'На этот запрос не хватает остатка недельного лимита. Бесплатные модели продолжают работать.',
				'На этот запрос не хватает бюджета API. Бесплатные модели продолжают работать.',
			]);
		} finally { provider.dispose(); }
	});
});

describe('Model catalog source', () => {
	it('offers the authenticated managed catalog and never sends the account token to OpenRouter', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ arni_managed: true,
			data: [
				{ id: 'us.anthropic.test-v1:0', name: 'Bedrock', arni_default: true, supported_parameters: ['tools'], context_length: 32768, top_provider: { context_length: 32768, max_completion_tokens: 4096 } },
				{ id: 'us.anthropic.second-v1:0', name: 'Second', supported_parameters: ['tools'], context_length: 32768, top_provider: { context_length: 32768, max_completion_tokens: 4096 } },
			],
		}) });
		vi.stubGlobal('fetch', fetchMock);
		const provider = createProvider();
		try {
			const models = await provider.listModels(true, 'test-account-token');
			expect({ ids: models.map(model => model.id), headers: fetchMock.mock.calls[0][1].headers }).toEqual({
				ids: ['us.anthropic.second-v1:0', 'us.anthropic.test-v1:0'], headers: { Authorization: 'Bearer test-account-token' },
			});
			expect(models.filter(model => model.isDefault).map(model => model.id)).toEqual(['us.anthropic.test-v1:0']);
		} finally { provider.dispose(); vi.unstubAllGlobals(); }
	});

	async function listWithFetch(fetchMock: ReturnType<typeof vi.fn>, backendCandidates?: string[]) {
		vi.stubGlobal('fetch', fetchMock);
		try {
			const provider = createProvider();
			if (backendCandidates) {
				provider.backendCandidates = backendCandidates;
			}
			const models = await provider.listModels(true);
			return { urls: fetchMock.mock.calls.map(call => String(call[0])), ids: models.map(model => model.id), chatBase: models[0]?.url };
		} finally {
			vi.unstubAllGlobals();
		}
	}

	it('asks the Arni backend first, since openrouter.ai refuses requests from Russia', async () => {
		const result = await listWithFetch(vi.fn().mockResolvedValue({
			ok: true,
			json: async () => ({ data: [{ id: DEFAULT_OPENROUTER_MODEL_ID, name: 'Nemotron', supported_parameters: ['tools'], context_length: 262144, top_provider: { context_length: 262144 } }] }),
		}));
		expect(result).toEqual({ urls: ['https://arni-backend.vercel.app/api/models'], ids: [DEFAULT_OPENROUTER_MODEL_ID], chatBase: 'https://arni-backend.vercel.app/api' });
	});

	it('falls back to the built-in free models when no catalog is reachable', async () => {
		const result = await listWithFetch(vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({}) }));
		expect(result).toEqual({
			urls: ['https://arni-backend.vercel.app/api/models', 'https://openrouter.ai/api/v1/models?supported_parameters=tools'],
			ids: [DEFAULT_OPENROUTER_MODEL_ID, 'poolside/laguna-s-2.1:free', 'cohere/north-mini-code:free', 'nex-agi/nex-n2.5-mini:free'],
			chatBase: 'https://arni-backend.vercel.app/api',
		});
	});

	it('moves to the next backend when the Russian proxy is unreachable, and sends chat there', async () => {
		const result = await listWithFetch(vi.fn().mockImplementation(async (url: string) => {
			if (url.startsWith('https://api.arnion.ru')) {
				throw new TypeError('fetch failed');
			}
			return { ok: true, json: async () => ({ data: [{ id: DEFAULT_OPENROUTER_MODEL_ID, name: 'Nemotron', supported_parameters: ['tools'], context_length: 262144, top_provider: { context_length: 262144 } }] }) };
		}), ['https://api.arnion.ru/api', 'https://arni-backend.vercel.app/api']);
		expect(result).toEqual({
			urls: ['https://api.arnion.ru/api/models', 'https://arni-backend.vercel.app/api/models'],
			ids: [DEFAULT_OPENROUTER_MODEL_ID],
			chatBase: 'https://arni-backend.vercel.app/api',
		});
	});
});

describe('Anthropic Messages API availability', () => {
	it('is limited to direct OpenRouter hosts', () => {
		expect(isOpenRouterBaseUrl('https://openrouter.ai/api/v1')).toBe(true);
		expect(isOpenRouterBaseUrl('https://api.openrouter.ai/v1')).toBe(true);
	});

	it('excludes the Arni proxy, which serves only /chat/completions', () => {
		expect(isOpenRouterBaseUrl(resolveArniApiBaseUrl(undefined))).toBe(false);
		expect(isOpenRouterBaseUrl('https://arni-backend.vercel.app/api')).toBe(false);
		expect(isOpenRouterBaseUrl('not a url')).toBe(false);
	});
});

describe('OpenRouter free-model ranking', () => {
	it('puts preferred free coding models ahead of paid ones', () => {
		expect(DEFAULT_OPENROUTER_MODEL_ID).toBe('nvidia/nemotron-3-ultra-550b-a55b:free');
		expect(rankOpenRouterModelId(DEFAULT_OPENROUTER_MODEL_ID)).toBe(0);
		expect(rankOpenRouterModelId('cohere/north-mini-code:free')).toBeLessThan(rankOpenRouterModelId('aion-labs/aion-2.0'));
		expect(rankOpenRouterModelId('google/gemma-4-31b-it:free')).toBeLessThan(rankOpenRouterModelId('anthropic/claude-sonnet-4.5'));
	});

	it('keeps the historical default when the catalog has no traffic lights', () => {
		expect(preferredDefaultModelId([{ id: DEFAULT_OPENROUTER_MODEL_ID }])).toBe(DEFAULT_OPENROUTER_MODEL_ID);
	});

	it('starts a new chat on the next preferred model when the default is red', () => {
		expect(preferredDefaultModelId([
			{ id: DEFAULT_OPENROUTER_MODEL_ID, arni_traffic: 'red' },
			{ id: 'poolside/laguna-s-2.1:free', arni_traffic: 'green' },
			{ id: 'cohere/north-mini-code:free', arni_traffic: 'green' },
		])).toBe('poolside/laguna-s-2.1:free');
	});
});
