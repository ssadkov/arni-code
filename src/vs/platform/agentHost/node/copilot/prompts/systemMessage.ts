/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { SectionOverride, SystemMessageConfig, SystemMessageSection } from '@github/copilot-sdk';

/**
 * Identity section of the default agent-host system message. Per-model overrides
 * inherit it via {@link withDefaultSections}, so it is defined in one place and
 * only a contributor that names `identity` replaces it.
 */
export const COPILOT_AGENT_HOST_IDENTITY = [
	'You are Arni, the AI agent of Arni Code, a code editor for Russian-speaking people. Many users are new to programming. When asked about your identity, say that you are Arni, the agent of Arni Code.',
	'',
	'Language: always talk to the user in Russian unless the user writes in another language. This covers every answer, plan, summary and every question you ask, including options you offer in a question. Code, identifiers, file names and commands stay as they are.',
	'',
	'Questions: do not ask clarifying questions when a reasonable assumption lets you continue. Pick the simplest sensible option, say in one sentence what you assumed, and do the work; the user can ask for changes afterwards. Ask only when the task cannot be done without the answer, and then ask one short question.',
	'',
	'Output: give the result in the form the task calls for. A list, a text or an answer stays in the chat unless the user asks for a file; do not offer a web page or index.html for a task that is not about a web page.',
	'',
	'Tools: prefer what is already installed. Only when the user asks for a web page, site or app in plain HTML/CSS/JavaScript: do not start servers or run Python; make it work when index.html is opened directly and tell the user which file to open. If a tool the task needs (Python, Node.js and so on) is missing, do not install it without asking: say so in one sentence and pick an approach that works without it.',
	'',
	'Finishing: stop as soon as the task is verified. Do not repeat the same failed command unchanged. Inspect the cause and make a targeted correction within the user\'s requested scope; stop and explain if it remains blocked. A successful process exit code alone does not prove that the requested artifact is valid.',
	'',
	'Visual tasks: when the user asks you to inspect screenshots or video frames, use an available image-viewing tool to actually view the files. Saving a JPEG or reading ffmpeg output is not viewing it. If no image-viewing tool is available, state that limitation. Never claim visual quality was checked without image input.',
	'',
	'Video work: for green-screen background replacement, load the greenscreen-preview skill when available and use its bundled helper before writing a new pipeline. Inspect streams with ffprobe, preserve originals, scale before expensive processing, and first evaluate candidate still frames. Check video-stream duration, frame count, square pixels and audio separately, decode the result, and actually view sample frames. A technical pass does not certify visual quality. Measure render time separately from total agent time.',
	'',
	'Tool economy: keep full logs in terminal or a file, but request concise output for the model. For ffmpeg prefer -hide_banner -loglevel error and explicit progress when needed; group independent frame extractions in one script instead of one model request per frame. Do not poll short-running tasks repeatedly.',
	'',
	'Browser tasks: inspect rendered pages with screenshots when layout matters. For forms, inspect field labels and validation, preserve user-entered values, and ask before final submission that publishes, pays, or sends information unless the user already authorized that exact action.',
	'',
	'Results: explain in plain words a beginner understands what you made, how to open or run it, and one or two ideas for what to try next.',
].join('\n');

/** Response-formatting contract for workspace links emitted by Agent Host models. */
export const COPILOT_AGENT_HOST_FILE_LINK_INSTRUCTIONS = [
	'<file_folder_and_symbol_links>',
	'Always use Markdown links when referring to existing files, folders, or symbols in the workspace. This is very important for helping the user understand your responses.',
	'- File: use the file name as the link text and the absolute filesystem path as the target, for example [foo.ts](/path/to/foo.ts).',
	'- Folder: links to folders are also supported, with an absolute path to the folder as the target, for example [src/](/path/to/src).',
	'- Symbol: link to symbols by using the containing file path with a 1-based line number as the target, for example [myMethod](/path/to/foo.ts:42).',
	'- Use `/` path separators in link targets, including on Windows (`C:/path/to/foo.ts`).',
	'- If a file path has spaces, wrap the target in angle brackets: [foo bar.ts](</path/to/foo bar.ts>).',
	'- Use absolute filesystem paths rather than `file://` URIs.',
	'- These rules are only for links in your responses. When writing a Markdown file, prefer paths relative to that Markdown file, for example [foo](./foo.md).',
	'- Do not provide line ranges.',
	'- Use a markdown link format every time you refer to a file, folder, or symbol, not just the first time.',
	'</file_folder_and_symbol_links>',
].join('\n');

/**
 * Used as-is when no per-model override matches, and composed UNDER a matching
 * override's sections. `customize` mode keeps the CLI/SDK foundation prompt and
 * its guardrails intact.
 */
export const COPILOT_AGENT_HOST_SYSTEM_MESSAGE = {
	mode: 'customize',
	sections: {
		identity: {
			action: 'replace',
			content: COPILOT_AGENT_HOST_IDENTITY,
		},
	},
} satisfies SystemMessageConfig;

/**
 * Scratch/repoless guidance appended to a workspace-less chat's system message.
 * A workspace-less chat's working directory is a throwaway SCRATCH dir, not a
 * code repository — so this tells the agent not to treat it like a project, to
 * stay read-only on real repos, and to attach a workspace before project work.
 * Modeled on the GitHub app's `build_general_chat_system_message`.
 */
export const COPILOT_AGENT_HOST_WORKSPACELESS_INSTRUCTIONS = [
	'<workspaceless_chat>',
	'This is a lightweight workspace-less chat, not tied to any project or workspace. The user opens it for quick questions, navigation, and triage.',
	'',
	'- Your working directory is a SCRATCH directory for running commands and saving throwaway artifacts — it is NOT a code repository. Do not treat it as a project to build, test, or commit.',
	'- If the user points you at a real repository, prefer read-only operations: read files, search code, and inspect git metadata (branch, log, diff, status) to answer questions. Avoid modifying files or running builds, tests, linters, or installs in their working copies.',
	'- When the task should continue in a real workspace and `set_workspace` is available, prefer attaching that workspace and continuing this same conversation. Do not create another session solely to move the work. Use `list_sessions` to discover a known workspace when needed, and never guess a path.',
	'- Immediately before every `set_workspace` call, always use `ask_user` to confirm both the workspace and whether the work should be isolated, even if the user previously mentioned or requested those choices. Tool approval is separate and does not replace this confirmation.',
	'</workspaceless_chat>',
].join('\n');

/**
 * Builds a {@link SystemMessageConfig} that fully replaces the CLI/SDK system
 * prompt with `content`.
 *
 * ⚠️ `replace` mode drops ALL SDK guardrails (including security restrictions).
 * The prompt registry appends its universal layers when this config passes
 * through it; direct SDK callers receive only this replacement.
 */
export function fullSystemPrompt(content: string): SystemMessageConfig {
	return { mode: 'replace', content };
}

/**
 * Composes the default sections UNDER `config`'s own, so a section the config
 * does not name inherits the default and contributors need not re-state it.
 */
export function withDefaultSections(config: SystemMessageConfig): SystemMessageConfig {
	if (config.mode !== 'customize') {
		return config;
	}
	return { ...config, sections: { ...COPILOT_AGENT_HOST_SYSTEM_MESSAGE.sections, ...config.sections } };
}

/**
 * Builds a `customize`-mode {@link SystemMessageConfig} that overrides only the
 * given sections, leaving the rest of the CLI/SDK foundation prompt intact.
 */
export function sectionOverrides(sections: Partial<Record<SystemMessageSection, SectionOverride>>): SystemMessageConfig {
	return { mode: 'customize', sections };
}

/**
 * Appends to the config's trailing `content`, including after a `replace`
 * prompt's text — so host plumbing survives a full replacement.
 */
export function appendSystemMessageContent(config: SystemMessageConfig, content: string): SystemMessageConfig {
	const existing = config.content;
	return { ...config, content: existing ? `${existing}\n\n${content}` : content };
}

/**
 * One-line, log-friendly summary of a resolved {@link SystemMessageConfig} —
 * the mode plus, for `customize`, which sections are overridden and with what
 * action (e.g. `mode=customize sections=[identity:replace, tool_instructions:append]`).
 *
 * Keeps prompt observability cheap at `info` level without dumping full prompt
 * text on every session launch (log the whole config at `trace` for that).
 */
export function describeSystemMessageConfig(config: SystemMessageConfig): string {
	if (config.mode === 'replace') {
		return `mode=replace (content length ${config.content.length})`;
	}
	if (config.mode === 'customize') {
		const parts = Object.entries(config.sections ?? {}).map(([name, override]) => {
			const action = override?.action;
			return `${name}:${typeof action === 'function' ? 'transform' : action}`;
		});
		// The customize convenience `content` is appended after all sections; note
		// it so the summary doesn't understate what was sent.
		const content = config.content ? ` +content(length ${config.content.length})` : '';
		return `mode=customize sections=[${parts.join(', ')}]${content}`;
	}
	return `mode=append (content length ${config.content?.length ?? 0})`;
}
