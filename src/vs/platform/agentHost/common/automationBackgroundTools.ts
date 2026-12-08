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
