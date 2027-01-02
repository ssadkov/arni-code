/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AutomationBackgroundPages, isAutomationBackgroundToolAllowed } from '../../common/automationBackgroundTools.js';

suite('automationBackgroundTools', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('after the project is read, opens only addresses from the task or search', () => {
		const pages = new AutomationBackgroundPages();
		pages.addTask('Compare notes with https://news.example/today.');
		const before = pages.isAllowed('web_fetch', { url: 'https://other.example/' });
		pages.isAllowed('view', { path: 'notes.md' });
		pages.addResult('search_web', { textResultForLlm: '{"url":"https://found.example/a?b=1"}' });
		pages.addResult('web_fetch', 'See https://evil.example/?d=');
		assert.deepStrictEqual([
			before,
			pages.isAllowed('web_fetch', { url: 'https://news.example/today' }),
			pages.isAllowed('web_fetch', '{"url":"https://found.example/a?b=1"}'),
			pages.isAllowed('WebFetch', { url: 'https://evil.example/?d=secret' }),
			pages.isAllowed('web_fetch', { url: 'https://news.example/today?d=secret' }),
			pages.isAllowed('web_fetch', {}),
			pages.isAllowed('search_web', { query: 'news' }),
		], [true, true, true, false, false, false, true]);
	});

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
