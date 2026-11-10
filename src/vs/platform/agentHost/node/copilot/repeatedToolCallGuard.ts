/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { ToolResultObject } from '@github/copilot-sdk';
import { hash } from '../../../../base/common/hash.js';

/**
 * How many times one call may return the same result before the next identical
 * call is denied.
 */
const MAX_IDENTICAL_RESULTS = 3;

/** Denials in one turn after which every further tool call in that turn is denied. */
const MAX_DENIALS_PER_TURN = 3;

interface ICallRecord {
	readonly resultHash: number;
	readonly count: number;
}

/**
 * Stops an agent that keeps calling the same tool and getting the same result.
 *
 * A weak model can loop on one call and only bump a numeric parameter
 * (for example `grep` with `head_limit` 20, 50, 100, …) while the output never
 * changes. Every iteration resends the whole conversation, so the loop burns
 * tokens until the user stops it. Numbers are therefore ignored when two calls
 * are compared; the identical result is what proves there is no progress.
 *
 * The guard is per user turn: call {@link reset} when a new prompt arrives.
 */
export class RepeatedToolCallGuard {

	private readonly _calls = new Map<string, ICallRecord>();
	private _denials = 0;

	/** Forget everything seen so far; used at the start of each user turn. */
	reset(): void {
		this._calls.clear();
		this._denials = 0;
	}

	/**
	 * Returns a reason to deny the call, or `undefined` to let it run.
	 */
	check(sessionId: string, toolName: string, toolArgs: unknown): string | undefined {
		if (this._denials >= MAX_DENIALS_PER_TURN) {
			this._denials++;
			return `Tool calls are stopped for this turn: the same calls kept returning the same results. Do not call any more tools. Answer the user now with what you already know, say what you could not find and what the user can do next.`;
		}
		const record = this._calls.get(callKey(sessionId, toolName, toolArgs));
		if (!record || record.count < MAX_IDENTICAL_RESULTS) {
			return undefined;
		}
		this._denials++;
		return `Denied: \`${toolName}\` with these arguments already returned the same result ${record.count} times. Changing only numeric limits will not change it. Use a different approach (for example show the lines around the match or call a different tool), or answer the user with what you already have.`;
	}

	/**
	 * Record the result of a call that ran. Only what the model sees is compared:
	 * telemetry and logs change on every call and would hide a real repeat.
	 */
	record(sessionId: string, toolName: string, toolArgs: unknown, toolResult: Pick<ToolResultObject, 'textResultForLlm' | 'resultType' | 'error'> | undefined): void {
		const key = callKey(sessionId, toolName, toolArgs);
		const resultHash = hash(stableStringify([toolResult?.resultType, toolResult?.textResultForLlm, toolResult?.error]));
		const previous = this._calls.get(key);
		this._calls.set(key, {
			resultHash,
			count: previous?.resultHash === resultHash ? previous.count + 1 : 1,
		});
	}
}

function callKey(sessionId: string, toolName: string, toolArgs: unknown): string {
	return `${sessionId}\u0000${toolName}\u0000${stableStringify(withoutNumbers(toolArgs))}`;
}

/** Replace every number so calls that differ only in limits or offsets compare equal. */
function withoutNumbers(value: unknown): unknown {
	if (typeof value === 'number') {
		return '#';
	}
	if (Array.isArray(value)) {
		return value.map(withoutNumbers);
	}
	if (value && typeof value === 'object') {
		const result: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			result[key] = withoutNumbers(item);
		}
		return result;
	}
	return value;
}

function stableStringify(value: unknown): string {
	try {
		return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
			? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
			: item) ?? '';
	} catch {
		return String(value);
	}
}
