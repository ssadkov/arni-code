/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';

export interface IArniTelegramState {
	readonly status: string;
	readonly linkId: string;
	readonly bindingId: string;
	readonly name: string;
	readonly url: string;
}

export interface IArniTelegramSendResult {
	readonly status: string;
	readonly retryAfter: number;
	readonly error: string;
}

/**
 * Backend `/api/telegram/deliveries` accepts only this id shape (see arni-backend
 * `deliveryId`). Arni Lite uses Guid("N"); Agent Host run resources are URIs like
 * `ahp-automation-run:///<uuid>` and must be reduced to the uuid leaf.
 */
const ARNI_TELEGRAM_DELIVERY_ID = /^[A-Za-z0-9_-]{8,80}$/;

/** Maps a local automation run id/resource to a backend-safe delivery runId. */
export function toArniTelegramDeliveryRunId(runId: string): string {
	const value = (runId ?? '').trim();
	if (!value) {
		return '';
	}
	if (ARNI_TELEGRAM_DELIVERY_ID.test(value)) {
		return value;
	}
	try {
		const leaf = URI.parse(value).path.split('/').filter(Boolean).at(-1) ?? '';
		if (ARNI_TELEGRAM_DELIVERY_ID.test(leaf)) {
			return leaf;
		}
	} catch {
		// Not a URI — fall through to charset stripping.
	}
	const stripped = value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
	return ARNI_TELEGRAM_DELIVERY_ID.test(stripped) ? stripped : '';
}

/** Truncates automation Telegram summaries the same way Arni Lite does. */
export const AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH = 3000;

export function buildAutomationTelegramSummary(name: string, when: string, reply: string): string {
	const title = name.trim() || 'Arni';
	const head = when.trim() ? `${title}\n${when.trim()}` : title;
	const body = (reply ?? '').trim();
	const text = body.length === 0 ? head : `${head}\n\n${body}`;
	return text.length <= AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH
		? text
		: text.slice(0, AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH);
}

/**
 * Accepts HTTPS Telegram deep links and tg:// URIs used to bind a personal chat.
 * Mirrors Arni Lite `TelegramLink` so automation Open Telegram is not blocked as an auth URL.
 */
export function tryValidateArniTelegramLink(uri: string): { ok: true } | { ok: false; error: string } {
	const value = (uri ?? '').trim();
	if (!value) {
		return { ok: false, error: 'Telegram link is invalid.' };
	}

	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return { ok: false, error: 'Telegram link is invalid.' };
	}

	if (parsed.username || parsed.password) {
		return { ok: false, error: 'Telegram link host is not allowed.' };
	}

	if (parsed.protocol.toLowerCase() === 'tg:') {
		return { ok: true };
	}

	if (parsed.protocol.toLowerCase() !== 'https:') {
		return { ok: false, error: 'Telegram link must use HTTPS.' };
	}

	const host = parsed.hostname.toLowerCase();
	if (host !== 't.me' && host !== 'telegram.me' && host !== 'telegram.dog') {
		return { ok: false, error: 'Telegram link host is not allowed.' };
	}

	return { ok: true };
}
