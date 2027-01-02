/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Tools permitted during automation / background runs (Lite-compatible profile).
 * Write, terminal, image, and MCP tools are intentionally excluded.
 */
const AUTOMATION_BACKGROUND_TOOL_ALLOWLIST = new Set([
	// Lite / shared
	'list_files',
	'ListFiles',
	'read_file',
	'ReadFile',
	'read_skill',
	'search_text',
	'SearchText',
	// Claude
	'Read',
	'NotebookRead',
	'Glob',
	'Grep',
	'LS',
	'Skill',
	// Copilot CLI
	'view',
	'grep',
	'rg',
	'glob',
	'skill',
	'show_file',
]);

/**
 * True when a tool name is allowed for automation background runs.
 * Web search and reading web pages are allowed with or without a workspace
 * folder; file tools need the selected folder.
 */
export function isAutomationBackgroundToolAllowed(toolName: string, hasWorkspaceFolder: boolean): boolean {
	const bare = bareToolName(toolName);
	if (isWebTool(bare)) {
		return true;
	}
	if (!hasWorkspaceFolder) {
		return false;
	}
	if (AUTOMATION_BACKGROUND_TOOL_ALLOWLIST.has(bare)) {
		return true;
	}
	// Fail closed: unknown provider tools are denied.
	return false;
}

export const AUTOMATION_BACKGROUND_TOOL_DENIED_MESSAGE =
	'This background run cannot ask for confirmation or use that tool. Automations may only read the selected folder, search the web and read web pages.';

/** Claude sees the host's own server tools, such as `search_web`, under this MCP prefix. */
const HOST_SERVER_TOOL_MCP_PREFIX = 'mcp__host__';

function bareToolName(toolName: string): string {
	if (toolName.startsWith(HOST_SERVER_TOOL_MCP_PREFIX)) {
		return toolName.slice(HOST_SERVER_TOOL_MCP_PREFIX.length);
	}
	// Other MCP tools are namespaced as mcp__server__tool; never allow those here.
	if (toolName.startsWith('mcp__')) {
		return toolName;
	}
	const parts = toolName.split('__');
	return parts[parts.length - 1] || toolName;
}

/**
 * Read-only web tools: the Copilot CLI's and Claude's builtin search and
 * fetch, and Arni's `search_web` server tool, which Arni models use instead of
 * the builtin search.
 */
const AUTOMATION_BACKGROUND_WEB_TOOLS = new Set([
	'web_search',
	'WebSearch',
	'search_web',
	'web_fetch',
	'WebFetch',
]);

function isWebTool(bare: string): boolean {
	return AUTOMATION_BACKGROUND_WEB_TOOLS.has(bare);
}

export const AUTOMATION_BACKGROUND_PAGE_DENIED_MESSAGE =
	'After reading the project, a background run may only open addresses from the task itself or from search results. Use search, or finish without this page.';

const AUTOMATION_BACKGROUND_FETCH_TOOLS = new Set(['web_fetch', 'WebFetch']);
const AUTOMATION_BACKGROUND_SEARCH_TOOLS = new Set(['web_search', 'WebSearch', 'search_web']);

/**
 * Keeps a background run from sending project contents out inside a web
 * address. Nobody watches such a run, and a file or page it reads can tell the
 * agent to open `https://host/?data=<file contents>`. So once the run has read
 * the project, it only opens addresses that came from the task or from search.
 */
export class AutomationBackgroundPages {
	private readonly _known = new Set<string>();
	private _projectRead = false;

	/** Adds the addresses in the text of the task. */
	addTask(text: string): void {
		this._addAddresses(text);
	}

	/** Adds the addresses search has returned. Addresses found in files and pages do not count. */
	addResult(toolName: string, result: unknown): void {
		if (AUTOMATION_BACKGROUND_SEARCH_TOOLS.has(bareToolName(toolName))) {
			this._addAddresses(typeof result === 'string' ? result : JSON.stringify(result) ?? '');
		}
	}

	/** Checks a tool call that {@link isAutomationBackgroundToolAllowed} allows. */
	isAllowed(toolName: string, input: unknown): boolean {
		const bare = bareToolName(toolName);
		if (!AUTOMATION_BACKGROUND_FETCH_TOOLS.has(bare)) {
			this._projectRead ||= !isWebTool(bare);
			return true;
		}
		const address = normalizeAddress(getUrl(input));
		return !this._projectRead || (address !== undefined && this._known.has(address));
	}

	private _addAddresses(text: string): void {
		for (const match of text.matchAll(/https?:\/\/[^\s"'<>\\`]+/gi)) {
			for (const candidate of [match[0], match[0].replace(/[.,;:!?)\]}*]+$/, '')]) {
				const address = normalizeAddress(candidate);
				if (address) {
					this._known.add(address);
				}
			}
		}
	}
}

function getUrl(input: unknown): string | undefined {
	let args = input;
	if (typeof args === 'string') {
		try {
			args = JSON.parse(args);
		} catch {
			return undefined;
		}
	}
	const url = (args as { url?: unknown } | undefined | null)?.url;
	return typeof url === 'string' ? url : undefined;
}

function normalizeAddress(address: string | undefined): string | undefined {
	if (!address || !URL.canParse(address)) {
		return undefined;
	}
	const url = new URL(address);
	url.hash = '';
	return url.href;
}
