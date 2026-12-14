/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IByokLmChatResult, IByokLmFunctionCallItem, IByokLmInputItem, IByokLmOutputItem, IByokLmTool } from '../../common/agentHostByokLm.js';

/**
 * Tool search for BYOK models.
 *
 * The Copilot runtime sends every tool of every connected MCP server on each
 * request. A large server (Tilda exposes 300+ tools) then exceeds the 128-tool
 * limit of OpenAI-compatible providers and costs ~100k prompt tokens per turn.
 * The runtime's own tool search only works with models it knows natively, so
 * the BYOK proxy hides MCP tools behind a {@link BYOK_TOOL_SEARCH_NAME} tool
 * that it answers itself: the model searches, the proxy loads the matching
 * tools into the same request and asks the model again.
 */

/** Name of the synthetic search tool the proxy adds and answers. */
export const BYOK_TOOL_SEARCH_NAME = 'search_tools';

/** MCP tools are deferred once a request carries more tools than this. */
export const BYOK_TOOL_DEFERRAL_THRESHOLD = 64;

/** Most deferred tools kept loaded at once; the oldest loaded fall out first. */
export const BYOK_MAX_LOADED_DEFERRED_TOOLS = 48;

/** Searches the proxy answers in one request before the model must act. */
export const BYOK_MAX_TOOL_SEARCH_ROUNDS = 3;

const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 20;

/** Above this many deferred tools the search tool no longer lists their names. */
const MAX_LISTED_TOOL_NAMES = 500;

/** Without known MCP server names, a prefix shared by this many tools is treated as a server. */
const MIN_TOOLS_FOR_GUESSED_SERVER = 10;

/**
 * The tools a request sends to the model after deferral, and the deferred
 * tools the search tool can load.
 */
export interface IByokToolSearchPlan {
	readonly tools: IByokLmTool[];
	readonly deferred: readonly IByokLmTool[];
}

/**
 * The prefixes that mark a tool as coming from an MCP server. The runtime
 * names an MCP tool `<server>-<tool>`. When no tool carries a known server
 * name (unknown names, or a name the runtime rewrote), prefixes shared by
 * many tools are taken as servers.
 */
export function mcpToolPrefixes(tools: readonly IByokLmTool[], serverNames: readonly string[]): string[] {
	const named = [...new Set(serverNames.flatMap(name => [name, name.replace(/[^A-Za-z0-9_-]/g, '_')]))].map(name => `${name}-`);
	if (named.length && tools.some(tool => named.some(prefix => tool.name.startsWith(prefix)))) {
		return named;
	}
	const counts = new Map<string, number>();
	for (const tool of tools) {
		const index = tool.name.indexOf('-');
		if (index > 0) {
			const prefix = tool.name.slice(0, index + 1);
			counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
		}
	}
	return [...counts].filter(([, count]) => count >= MIN_TOOLS_FOR_GUESSED_SERVER).map(([prefix]) => prefix);
}

/** Names of the tools the conversation has already called. */
function calledToolNames(input: readonly IByokLmInputItem[]): Set<string> {
	const names = new Set<string>();
	for (const item of input) {
		if (item.type === 'function_call' || item.type === 'custom_tool_call') {
			names.add(item.name);
		}
	}
	return names;
}

/**
 * Splits a request's tools into the ones sent to the model and the deferred
 * ones, or returns `undefined` when the request is small enough to send as is.
 * Deferred tools that were loaded by a search or already called stay visible.
 */
export function planByokToolSearch(
	tools: readonly IByokLmTool[] | undefined,
	serverNames: readonly string[],
	loaded: ReadonlySet<string>,
	input: readonly IByokLmInputItem[],
	allowSearch: boolean,
): IByokToolSearchPlan | undefined {
	if (!tools || tools.length <= BYOK_TOOL_DEFERRAL_THRESHOLD || tools.some(tool => tool.name === BYOK_TOOL_SEARCH_NAME)) {
		return undefined;
	}
	const prefixes = mcpToolPrefixes(tools, serverNames);
	const isMcpTool = (tool: IByokLmTool) => prefixes.some(prefix => tool.name.startsWith(prefix));
	const mcpTools = tools.filter(isMcpTool);
	if (!mcpTools.length) {
		return undefined;
	}
	const called = calledToolNames(input);
	const visible = new Set(mcpTools.filter(tool => loaded.has(tool.name) || called.has(tool.name)).map(tool => tool.name));
	const deferred = mcpTools.filter(tool => !visible.has(tool.name));
	const sent = tools.filter(tool => !isMcpTool(tool) || visible.has(tool.name));
	if (allowSearch && deferred.length) {
		sent.push(searchTool(deferred));
	}
	return { tools: sent, deferred };
}

function searchTool(deferred: readonly IByokLmTool[]): IByokLmTool {
	const listing = deferred.length <= MAX_LISTED_TOOL_NAMES
		? ` Hidden tools: ${deferred.map(tool => tool.name).join(', ')}.`
		: '';
	return {
		type: 'function',
		name: BYOK_TOOL_SEARCH_NAME,
		description: `${deferred.length} more tools from connected MCP servers are hidden to save context. Search them by keywords or exact names; the matching tools become callable right after this call.${listing}`,
		parametersSchema: {
			type: 'object',
			properties: {
				query: { type: 'string', description: 'Keywords describing the capability you need, or exact tool names separated by spaces.' },
				limit: { type: 'integer', description: `How many tools to load (default ${DEFAULT_SEARCH_LIMIT}, at most ${MAX_SEARCH_LIMIT}).` },
			},
			required: ['query'],
		},
	};
}

/** Splits text into lowercase search terms, keeping tool-name characters together. */
function searchTerms(text: string): string[] {
	return text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(term => term.length > 1);
}

/**
 * The deferred tools that best match a search query: exact tool names first,
 * then by how often the query terms occur in the name and description.
 */
export function searchDeferredTools(argumentsJson: string, deferred: readonly IByokLmTool[]): IByokLmTool[] {
	let query = '';
	let limit = DEFAULT_SEARCH_LIMIT;
	try {
		const args = JSON.parse(argumentsJson) as { query?: unknown; limit?: unknown };
		if (typeof args.query === 'string') {
			query = args.query;
		}
		if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
			limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(args.limit)));
		}
	} catch {
		query = argumentsJson;
	}

	const words = query.toLowerCase().split(/[\s,]+/).filter(Boolean);
	const exact = deferred.filter(tool => {
		const name = tool.name.toLowerCase();
		return words.some(word => word === name || name.endsWith(`-${word}`));
	});
	const terms = searchTerms(query);
	const scored = deferred
		.filter(tool => !exact.includes(tool))
		.map(tool => {
			// Score on the name without its `<server>-` prefix, which every
			// tool of the server shares.
			const nameTerms = searchTerms(tool.name.slice(tool.name.indexOf('-') + 1).replace(/_/g, ' '));
			const descriptionTerms = searchTerms(tool.description ?? '');
			let score = 0;
			for (const term of terms) {
				score += 3 * nameTerms.filter(nameTerm => nameTerm.startsWith(term) || term.startsWith(nameTerm)).length;
				score += descriptionTerms.filter(descriptionTerm => descriptionTerm.startsWith(term)).length;
			}
			return { tool, score };
		})
		.filter(entry => entry.score > 0)
		.sort((a, b) => b.score - a.score);
	return [...exact, ...scored.map(entry => entry.tool)].slice(0, limit);
}

/** The search tool's answer to the model. */
export function formatToolSearchResult(found: readonly IByokLmTool[]): string {
	if (!found.length) {
		return 'No matching tools. Try other keywords or one of the hidden tool names listed in the search tool description.';
	}
	const lines = found.map(tool => `- ${tool.name}: ${(tool.description ?? '').split('\n')[0].slice(0, 300)}`);
	return `Loaded ${found.length} tool(s); you can call them now:\n${lines.join('\n')}`;
}

/** Whether an output item is a call to the synthetic search tool. */
export function isToolSearchCall(item: IByokLmOutputItem): item is IByokLmFunctionCallItem {
	return item.type === 'function_call' && item.name === BYOK_TOOL_SEARCH_NAME;
}

/** Converts a model output item into the input item that replays it. */
export function outputItemToInput(item: IByokLmOutputItem): IByokLmInputItem {
	return item.type === 'message' ? { type: 'message', role: 'assistant', content: item.content } : item;
}

/** Adds up token usage across the requests that served one runtime request. */
export function addByokUsage(a: IByokLmChatResult['usage'], b: IByokLmChatResult['usage']): IByokLmChatResult['usage'] {
	if (!a) {
		return b;
	}
	if (!b) {
		return a;
	}
	const sum = (x: number | undefined, y: number | undefined) => x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0);
	return {
		inputTokens: sum(a.inputTokens, b.inputTokens),
		outputTokens: sum(a.outputTokens, b.outputTokens),
		reasoningTokens: sum(a.reasoningTokens, b.reasoningTokens),
		cachedTokens: sum(a.cachedTokens, b.cachedTokens),
		cacheWriteTokens: sum(a.cacheWriteTokens, b.cacheWriteTokens),
	};
}

/**
 * Remembers, per session, which deferred tools a search loaded, so they stay
 * visible on the runtime's next requests. Only the most recent loads are kept.
 */
export class ByokLoadedToolsStore {
	private readonly _bySession = new Map<string, Set<string>>();

	constructor(private readonly _maxSessions = 200) { }

	get(sessionId: string): ReadonlySet<string> {
		return this._bySession.get(sessionId) ?? new Set();
	}

	add(sessionId: string, names: readonly string[]): void {
		const loaded = this._bySession.get(sessionId) ?? new Set<string>();
		this._bySession.delete(sessionId);
		for (const name of names) {
			loaded.delete(name);
			loaded.add(name);
		}
		while (loaded.size > BYOK_MAX_LOADED_DEFERRED_TOOLS) {
			loaded.delete(loaded.values().next().value!);
		}
		this._bySession.set(sessionId, loaded);
		while (this._bySession.size > this._maxSessions) {
			this._bySession.delete(this._bySession.keys().next().value!);
		}
	}
}

/**
 * Remembers each session's MCP tools. When tool definitions take too much of
 * the context budget, the runtime leaves MCP tools out of the later requests
 * of a turn but still runs them by name, so the proxy puts the remembered
 * ones back and the model can keep searching and calling them.
 */
export class ByokToolCatalogStore {
	private readonly _bySession = new Map<string, readonly IByokLmTool[]>();

	constructor(private readonly _maxSessions = 20) { }

	/** The request's tools, plus the session's remembered MCP tools when the request has none. */
	withRememberedTools(sessionId: string, tools: IByokLmTool[] | undefined, serverNames: readonly string[]): IByokLmTool[] | undefined {
		if (!tools?.length) {
			return tools;
		}
		const prefixes = mcpToolPrefixes(tools, serverNames);
		const mcpTools = tools.filter(tool => prefixes.some(prefix => tool.name.startsWith(prefix)));
		if (mcpTools.length) {
			this._bySession.delete(sessionId);
			this._bySession.set(sessionId, mcpTools);
			while (this._bySession.size > this._maxSessions) {
				this._bySession.delete(this._bySession.keys().next().value!);
			}
			return tools;
		}
		const remembered = this._bySession.get(sessionId);
		return remembered ? [...tools, ...remembered] : tools;
	}
}
