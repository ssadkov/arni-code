/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { streamToBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ARNI_API_ORIGINS } from '../../common/arniApi.js';
import { toArniTelegramDeliveryRunId, type IArniTelegramSendResult, type IArniTelegramState } from '../../common/arniTelegramDelivery.js';
import { IRequestService } from '../../../request/common/request.js';

export {
	AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH,
	buildAutomationTelegramSummary,
	toArniTelegramDeliveryRunId,
	type IArniTelegramSendResult,
	type IArniTelegramState,
} from '../../common/arniTelegramDelivery.js';

const REQUEST_TIMEOUT_MS = 30_000;

export interface IArniTelegramDelivery {
	binding(): Promise<IArniTelegramState>;
	startLink(): Promise<IArniTelegramState>;
	confirm(linkId: string): Promise<IArniTelegramState>;
	unlink(): Promise<void>;
	deliver(runId: string, bindingId: string, text: string): Promise<IArniTelegramSendResult>;
}

class TelegramApiError extends Error {
	constructor(message: string, readonly statusCode?: number, readonly retryable = false) {
		super(message);
	}
}

/**
 * Calls the shared Arni Telegram API with the signed-in user's JWT.
 * Mirrors {@link createArniImageAccessor}: Bearer auth, `X-Arni-Client: arni-code`, origin failover.
 */
export function createArniTelegramDelivery(requestService: IRequestService, readUserToken: () => string | undefined): IArniTelegramDelivery {
	const withToken = async <T>(run: (origin: string, token: string) => Promise<T>): Promise<T> => {
		const token = readUserToken()?.trim();
		if (!token) {
			throw new TelegramApiError('Sign in first.', 401);
		}
		let lastError: Error | undefined;
		for (const origin of ARNI_API_ORIGINS) {
			try {
				return await run(origin, token);
			} catch (error) {
				if (!(error instanceof TelegramApiError) || !error.retryable) {
					throw error;
				}
				lastError = error;
			}
		}
		throw lastError ?? new TelegramApiError('Telegram API is unavailable.');
	};

	return {
		binding: () => withToken((origin, token) => requestTelegramState(requestService, origin, token, 'GET', '/api/telegram/binding')),
		startLink: () => withToken((origin, token) => requestTelegramState(requestService, origin, token, 'POST', '/api/telegram/link', {})),
		confirm: (linkId) => withToken((origin, token) => requestTelegramState(requestService, origin, token, 'POST', '/api/telegram/binding/confirm', { linkId: linkId ?? '' })),
		unlink: () => withToken(async (origin, token) => {
			await requestTelegramRaw(requestService, origin, token, 'DELETE', '/api/telegram/binding');
		}),
		deliver: (runId, bindingId, text) => withToken(async (origin, token) => {
			const deliveryRunId = toArniTelegramDeliveryRunId(runId ?? '');
			if (!deliveryRunId) {
				throw new TelegramApiError('Telegram delivery run id is invalid.');
			}
			const body = await requestTelegramRaw(requestService, origin, token, 'POST', '/api/telegram/deliveries', {
				runId: deliveryRunId,
				bindingId: bindingId ?? '',
				text: text ?? '',
			});
			const parsed = parseJsonObject(body);
			return {
				status: readString(parsed?.status),
				retryAfter: typeof parsed?.retryAfter === 'number' && Number.isFinite(parsed.retryAfter) ? parsed.retryAfter : 0,
				error: readString(parsed?.error),
			};
		}),
	};
}

async function requestTelegramState(
	requestService: IRequestService,
	origin: string,
	token: string,
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	data?: Record<string, unknown>,
): Promise<IArniTelegramState> {
	const body = await requestTelegramRaw(requestService, origin, token, method, path, data);
	const parsed = parseJsonObject(body) ?? {};
	return {
		status: readString(parsed.status),
		linkId: readString(parsed.linkId),
		bindingId: readString(parsed.bindingId),
		name: readString(parsed.name),
		url: readString(parsed.url),
	};
}

async function requestTelegramRaw(
	requestService: IRequestService,
	origin: string,
	token: string,
	method: 'GET' | 'POST' | 'DELETE',
	path: string,
	data?: Record<string, unknown>,
): Promise<string> {
	let status: number | undefined;
	let body = '';
	try {
		const response = await requestService.request({
			type: method,
			url: `${origin}${path}`,
			timeout: REQUEST_TIMEOUT_MS,
			followRedirects: 0,
			callSite: 'agentHost.telegram',
			headers: {
				'Accept': 'application/json',
				'Authorization': `Bearer ${token}`,
				'X-Arni-Client': 'arni-code',
				...(data ? { 'Content-Type': 'application/json' } : {}),
			},
			...(data ? { data: JSON.stringify(data) } : {}),
		}, CancellationToken.None);
		status = response.res.statusCode;
		body = (await streamToBuffer(response.stream)).toString();
	} catch {
		throw new TelegramApiError('Telegram API is unavailable. Check the internet connection and try again.', undefined, true);
	}
	if (status === 401) {
		throw new TelegramApiError('Sign in first.', 401);
	}
	if (status === undefined || status < 200 || status >= 300) {
		throw new TelegramApiError(readApiErrorMessage(body, status), status, status === 503);
	}
	return body;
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
