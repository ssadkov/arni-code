/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { RepeatedToolCallGuard } from '../../node/copilot/repeatedToolCallGuard.js';

suite('RepeatedToolCallGuard', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const sameMatch = { resultType: 'success' as const, textResultForLlm: 'shops.txt: "name": "г. Сергиев Посад"' };

	/** Replays the loop seen on 2026-11-09: one grep, only head_limit grows, output never changes. */
	function runGrepLoop(guard: RepeatedToolCallGuard, calls: number): boolean[] {
		const denied: boolean[] = [];
		for (let i = 0; i < calls; i++) {
			const args = { pattern: 'Сергиев Посад', path: 'shops.txt', output_mode: 'content', head_limit: 20 * 2 ** i };
			const reason = guard.check('s1', 'grep', args);
			denied.push(!!reason);
			if (!reason) {
				guard.record('s1', 'grep', args, sameMatch);
			}
		}
		return denied;
	}

	test('denies a call whose only change is a numeric limit once the result repeats', () => {
		assert.deepStrictEqual(runGrepLoop(new RepeatedToolCallGuard(), 5), [false, false, false, true, true]);
	});

	test('stops all tools in the turn after repeated denials and resets on a new prompt', () => {
		const guard = new RepeatedToolCallGuard();
		runGrepLoop(guard, 6);
		const otherTool = () => !!guard.check('s1', 'view', { path: 'other.txt' });
		const blockedInTurn = otherTool();
		guard.reset();
		assert.deepStrictEqual({ blockedInTurn, afterReset: otherTool(), loopAfterReset: runGrepLoop(guard, 4) },
			{ blockedInTurn: true, afterReset: false, loopAfterReset: [false, false, false, true] });
	});

	test('allows repeated calls while the result changes', () => {
		const guard = new RepeatedToolCallGuard();
		const denied: boolean[] = [];
		for (let page = 1; page <= 6; page++) {
			const args = { page };
			denied.push(!!guard.check('s1', 'vkusvill_shops', args));
			guard.record('s1', 'vkusvill_shops', args, { resultType: 'success', textResultForLlm: `page ${page}` });
		}
		assert.deepStrictEqual(denied, [false, false, false, false, false, false]);
	});
});
