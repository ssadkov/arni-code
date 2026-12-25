/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Transport errors that require a changed request or account, rather than a retry. */
export function isNonRetryableBYOKError(message: string): boolean {
	return /\b(?:request failed:|http(?: status)?[: ]*|status(?: code)?[: =]*)\s*(?:400|401|403|404|413|422)\b/i.test(message);
}

export interface IArniBudgetError {
	readonly code: 'five_hour_limit' | 'weekly_limit' | 'insufficient_budget';
	readonly resetsAt?: Date;
}

interface IArniErrorDetails {
	readonly code?: unknown;
	readonly message?: unknown;
	readonly resetsAt?: unknown;
}

/** Read the JSON error that the transport appends to "Rate limit exceeded". */
function parseErrorDetails(message: string): IArniErrorDetails | undefined {
	const start = message.indexOf('{');
	if (start === -1) {
		return undefined;
	}
	try {
		const body: IArniErrorDetails & { error?: IArniErrorDetails } = JSON.parse(message.slice(start));
		return body.error ?? body;
	} catch {
		return undefined;
	}
}

/** Find an Arni budget refusal in the JSON that the transport appends to "Rate limit exceeded". */
export function parseArniBudgetError(message: string): IArniBudgetError | undefined {
	const details = parseErrorDetails(message);
	if (details?.code !== 'five_hour_limit' && details?.code !== 'weekly_limit' && details?.code !== 'insufficient_budget') {
		return undefined;
	}
	const resetsAt = typeof details.resetsAt === 'string' ? new Date(details.resetsAt) : undefined;
	return { code: details.code, resetsAt: resetsAt && !isNaN(resetsAt.getTime()) ? resetsAt : undefined };
}

const freeModelErrorCodes: ReadonlySet<unknown> = new Set(['free_daily_limit', 'free_models_overloaded', 'free-models-per-day']);

/** The backend's own text for a refused free model, without the transport prefix and the JSON around it. */
export function parseArniFreeModelMessage(message: string): string | undefined {
	const details = parseErrorDetails(message);
	return freeModelErrorCodes.has(details?.code) && typeof details?.message === 'string' && details.message ? details.message : undefined;
}
