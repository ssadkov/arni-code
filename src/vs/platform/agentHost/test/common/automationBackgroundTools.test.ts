/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isAutomationBackgroundToolAllowed } from '../../common/automationBackgroundTools.js';

suite('automationBackgroundTools', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('allows web tools with or without a folder and file reads only with a folder', () => {
		const tools = ['search_web', 'web_search', 'web_fetch', 'WebFetch', 'mcp__host__search_web', 'mcp__arni__search_web', 'view', 'ask_user', 'powershell', 'create', 'mcp__github__search_code'];
		const decisions = tools.map(tool => [tool, isAutomationBackgroundToolAllowed(tool, false), isAutomationBackgroundToolAllowed(tool, true)]);
		assert.deepStrictEqual(decisions, [
			['search_web', true, true],
			['web_search', true, true],
			['web_fetch', true, true],
			['WebFetch', true, true],
			['mcp__host__search_web', true, true],
			['mcp__arni__search_web', false, false],
			['view', false, true],
			['ask_user', false, false],
			['powershell', false, false],
			['create', false, false],
			['mcp__github__search_code', false, false],
		]);
	});
});
