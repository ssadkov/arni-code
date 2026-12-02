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
	'web_search',
	'WebSearch',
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
 * Without a workspace folder, only web search is allowed (Lite parity).
 */
export function isAutomationBackgroundToolAllowed(toolName: string, hasWorkspaceFolder: boolean): boolean {
	const bare = bareToolName(toolName);
	if (isWebSearchTool(bare) || isWebSearchTool(toolName)) {
		return true;
	}
	if (!hasWorkspaceFolder) {
		return false;
	}
	if (AUTOMATION_BACKGROUND_TOOL_ALLOWLIST.has(bare) || AUTOMATION_BACKGROUND_TOOL_ALLOWLIST.has(toolName)) {
		return true;
	}
	// Fail closed: unknown provider tools are denied.
	return false;
}

export const AUTOMATION_BACKGROUND_TOOL_DENIED_MESSAGE =
	'This background run cannot ask for confirmation or use that tool. Automations may only read the selected folder and search.';

function bareToolName(toolName: string): string {
	// MCP tools are namespaced as mcp__server__tool; never allow those here.
	if (toolName.startsWith('mcp__')) {
		return toolName;
	}
	const parts = toolName.split('__');
	return parts[parts.length - 1] || toolName;
}

function isWebSearchTool(bare: string): boolean {
	return bare === 'web_search' || bare === 'WebSearch';
}
