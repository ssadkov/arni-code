/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IByokLmTool } from '../../common/agentHostByokLm.js';
import { BYOK_MAX_LOADED_DEFERRED_TOOLS, ByokLoadedToolsStore, ByokToolCatalogStore, mcpToolPrefixes, planByokToolSearch, searchDeferredTools } from '../../node/copilot/byokToolSearch.js';

suite('byokToolSearch', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function tool(name: string, description = ''): IByokLmTool {
		return { type: 'function', name, description };
	}

	const builtins = [tool('view'), tool('edit'), tool('grep')];
	const storeTools = Array.from({ length: 70 }, (_, index) => tool(`tilda-store_item_${index}`, 'Edit a store product'));
	const tildaTools = [...storeTools, tool('tilda-get_projects', 'List the Tilda projects (websites) of the user'), tool('tilda-get_pages', 'List the pages of a Tilda project')];

	test('leaves small requests unchanged', () => {
		assert.strictEqual(planByokToolSearch([...builtins, ...tildaTools.slice(0, 10)], ['tilda'], new Set(), [], true), undefined);
	});

	test('defers MCP tools and keeps loaded and called ones visible', () => {
		const plan = planByokToolSearch([...builtins, ...tildaTools], ['tilda'], new Set(['tilda-get_pages']), [
			{ type: 'function_call', callId: 'c1', name: 'tilda-get_projects', argumentsJson: '{}' },
		], true);
		assert.deepStrictEqual({
			sent: plan?.tools.map(t => t.name),
			deferred: plan?.deferred.length,
		}, {
			sent: ['view', 'edit', 'grep', 'tilda-get_projects', 'tilda-get_pages', 'search_tools'],
			deferred: 70,
		});
	});

	test('omits the search tool on the last round', () => {
		const plan = planByokToolSearch([...builtins, ...tildaTools], ['tilda'], new Set(), [], false);
		assert.deepStrictEqual(plan?.tools.map(t => t.name), ['view', 'edit', 'grep']);
	});

	test('guesses MCP servers from shared prefixes when their names are unknown', () => {
		assert.deepStrictEqual({
			unknown: mcpToolPrefixes([...builtins, tool('read-file'), ...tildaTools], []),
			rewritten: mcpToolPrefixes([...builtins, ...tildaTools], ['Tilda MCP']),
		}, {
			unknown: ['tilda-'],
			rewritten: ['tilda-'],
		});
	});

	test('finds tools by keywords and by exact name', () => {
		assert.deepStrictEqual({
			keywords: searchDeferredTools(JSON.stringify({ query: 'tilda projects list' }), tildaTools).map(t => t.name),
			exact: searchDeferredTools(JSON.stringify({ query: 'get_pages store_item_3', limit: 2 }), tildaTools).map(t => t.name),
		}, {
			keywords: ['tilda-get_projects', 'tilda-get_pages'],
			exact: ['tilda-store_item_3', 'tilda-get_pages'],
		});
	});

	test('puts remembered MCP tools back into requests that left them out', () => {
		const catalog = new ByokToolCatalogStore();
		catalog.withRememberedTools('s1', [...builtins, ...tildaTools], ['tilda']);
		assert.deepStrictEqual({
			sameSession: catalog.withRememberedTools('s1', [...builtins], ['tilda'])?.length,
			otherSession: catalog.withRememberedTools('s2', [...builtins], ['tilda'])?.length,
			noTools: catalog.withRememberedTools('s1', [], ['tilda'])?.length,
		}, {
			sameSession: builtins.length + tildaTools.length,
			otherSession: builtins.length,
			noTools: 0,
		});
	});

	test('keeps only the most recently loaded tools per session', () => {
		const store = new ByokLoadedToolsStore();
		store.add('s1', Array.from({ length: BYOK_MAX_LOADED_DEFERRED_TOOLS }, (_, index) => `t${index}`));
		store.add('s1', ['t0', 'new']);
		const loaded = [...store.get('s1')];
		assert.deepStrictEqual({ size: loaded.length, first: loaded[0], last: loaded.slice(-2), other: store.get('s2').size }, {
			size: BYOK_MAX_LOADED_DEFERRED_TOOLS,
			first: 't2',
			last: ['t0', 'new'],
			other: 0,
		});
	});
});
