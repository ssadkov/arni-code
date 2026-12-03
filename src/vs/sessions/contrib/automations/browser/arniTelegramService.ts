/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { streamToBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { ARNI_API_ORIGINS, ARNI_EXCHANGE_WEB_SEARCH_SESSION_COMMAND, IArniSessionExchangeResult } from '../../../../platform/agentHost/common/arniApi.js';
import { buildAutomationTelegramSummary, toArniTelegramDeliveryRunId, type IArniTelegramSendResult, type IArniTelegramState } from '../../../../platform/agentHost/common/arniTelegramDelivery.js';
import { ARNI_PRODUCT_AUTH_PROVIDERS } from '../../../../workbench/services/authentication/common/arniProductAuth.js';
import { IAuthenticationService } from '../../../../workbench/services/authentication/common/authentication.js';

export const IArniTelegramService = createDecorator<IArniTelegramService>('arniTelegramService');

export interface IArniTelegramService {
	readonly _serviceBrand: undefined;
	getBinding(): Promise<IArniTelegramState>;
	startLink(): Promise<IArniTelegramState>;
	confirm(linkId: string): Promise<IArniTelegramState>;
	unlink(): Promise<void>;
	deliver(runId: string, bindingId: string, text: string): Promise<IArniTelegramSendResult>;
	buildSummary(name: string, when: string, reply: string): string;
}

const REQUEST_TIMEOUT_MS = 30_000;

/** Browser-side Telegram binding/delivery using the same Arni JWT exchange as web search. */
export class ArniTelegramService implements IArniTelegramService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IRequestService private readonly requestService: IRequestService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@ICommandService private readonly commandService: ICommandService,
	) { }

	buildSummary(name: string, when: string, reply: string): string {
		return buildAutomationTelegramSummary(name, when, reply);
	}

	getBinding(): Promise<IArniTelegramState> {
		return this.requestState('GET', '/api/telegram/binding');
	}

	startLink(): Promise<IArniTelegramState> {
		return this.requestState('POST', '/api/telegram/link', {});
	}

	confirm(linkId: string): Promise<IArniTelegramState> {
		return this.requestState('POST', '/api/telegram/binding/confirm', { linkId });
	}

	async unlink(): Promise<void> {
		await this.requestRaw('DELETE', '/api/telegram/binding');
	}

	async deliver(runId: string, bindingId: string, text: string): Promise<IArniTelegramSendResult> {
		const deliveryRunId = toArniTelegramDeliveryRunId(runId);
		if (!deliveryRunId) {
			throw new Error('Telegram delivery run id is invalid.');
		}
		const body = await this.requestRaw('POST', '/api/telegram/deliveries', { runId: deliveryRunId, bindingId, text });
		const parsed = parseJsonObject(body) ?? {};
		return {
			status: readString(parsed.status),
			retryAfter: typeof parsed.retryAfter === 'number' && Number.isFinite(parsed.retryAfter) ? parsed.retryAfter : 0,
			error: readString(parsed.error),
		};
	}

	private async requestState(method: 'GET' | 'POST' | 'DELETE', path: string, data?: Record<string, unknown>): Promise<IArniTelegramState> {
		const body = await this.requestRaw(method, path, data);
		const parsed = parseJsonObject(body) ?? {};
		return {
			status: readString(parsed.status),
			linkId: readString(parsed.linkId),
			bindingId: readString(parsed.bindingId),
			name: readString(parsed.name),
			url: readString(parsed.url),
		};
	}

	private async resolveToken(): Promise<string> {
		for (const provider of ARNI_PRODUCT_AUTH_PROVIDERS) {
			let accessToken: string | undefined;
			try {
				accessToken = (await this.authenticationService.getSessions(provider.id))[0]?.accessToken;
			} catch {
				continue;
			}
			if (!accessToken) {
				continue;
			}
			const result = await this.commandService.executeCommand<IArniSessionExchangeResult>(ARNI_EXCHANGE_WEB_SEARCH_SESSION_COMMAND, provider.id, accessToken);
			if (result?.token) {
				return result.token;
			}
		}
		throw new Error('Sign in first.');
	}

	private async requestRaw(method: 'GET' | 'POST' | 'DELETE', path: string, data?: Record<string, unknown>): Promise<string> {
		const token = await this.resolveToken();
		let lastError: Error | undefined;
		for (const origin of ARNI_API_ORIGINS) {
			try {
				const response = await this.requestService.request({
					type: method,
					url: `${origin}${path}`,
					timeout: REQUEST_TIMEOUT_MS,
					followRedirects: 0,
					callSite: 'automations.telegram',
					// Desktop renderer uses fetch+CORS. Do not send X-Arni-Client here:
					// api.arnion.ru allows only Authorization/Content-Type, so the custom
					// header makes the preflight fail with TypeError "Failed to fetch".
					headers: {
						'Authorization': `Bearer ${token}`,
						...(data ? { 'Content-Type': 'application/json' } : {}),
					},
					...(data ? { data: JSON.stringify(data) } : {}),
				}, CancellationToken.None);
				const status = response.res.statusCode;
				const body = (await streamToBuffer(response.stream)).toString();
				if (status === 401) {
					throw new Error('Sign in first.');
				}
				if (status === undefined || status < 200 || status >= 300) {
					if (status === 503) {
						lastError = new Error(`Telegram API failed (HTTP ${status}).`);
						continue;
					}
					throw new Error(readApiErrorMessage(body, status));
				}
				return body;
			} catch (error) {
				if (error instanceof Error && error.message === 'Sign in first.') {
					throw error;
				}
				lastError = toTelegramNetworkError(error);
			}
		}
		throw lastError ?? new Error('Telegram API is unavailable.');
	}
}

function toTelegramNetworkError(error: unknown): Error {
	const message = error instanceof Error ? error.message : String(error);
	if (/failed to fetch|networkerror|load failed|fetch timeout|econnreset|enotfound|offline/i.test(message)) {
		return new Error('Telegram API is unavailable. Check the internet connection and try again.');
	}
	return error instanceof Error ? error : new Error(message);
}

function parseJsonObject(body: string): Record<string, unknown> | undefined {
	if (!body.trim()) {
		return {};
	}
	try {
		const value = JSON.parse(body);
		return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	} catch {
		return undefined;
	}
}

function readString(value: unknown): string {
	return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

function readApiErrorMessage(body: string, status: number | undefined): string {
	const parsed = parseJsonObject(body);
	const error = parsed?.error;
	if (typeof error === 'string' && error.trim()) {
		return error;
	}
	if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
		return (error as { message: string }).message;
	}
	return `Telegram API failed (HTTP ${status ?? 'unknown'}).`;
}
