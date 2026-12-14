/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Runs one prompt against an MCP server with each Arni model, through the same
// path the Agents window uses: the Copilot runtime, the BYOK loopback proxy
// (with its tool search) and the model behind the Arni API. Prints a table of
// which models reached the MCP tools.
//
// Usage (after `npm run transpile-client`):
//   $env:ARNI_API_KEY = '<Arni API key>'
//   $env:MCP_URL = 'https://tilda.ru/api/mcp/'
//   $env:MCP_TOKEN = '<MCP bearer token>'
//   node scripts/arni-mcp-model-matrix.mts [model ids...]
//
// Optional: MCP_NAME (default tilda), PROMPT, EXPECT_TOOL (regex of the MCP tool
// that counts as success, default get_projects), ARNI_API_BASE, TIMEOUT_MS,
// OUT (path of a JSON report). Without model ids every tool-capable model in the
// Arni catalog is tried. Each model call goes through the Arni API and is billed
// like any other request.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { CopilotClient as CopilotClientType, RuntimeConnection as RuntimeConnectionType } from '@github/copilot-sdk';
import type { IByokLmChatRequest, IByokLmChatResult, IByokLmContentPart, IByokLmOutputItem } from '../src/vs/platform/agentHost/common/agentHostByokLm.ts';
import type { ByokLmProxyService as ByokLmProxyServiceType } from '../src/vs/platform/agentHost/node/copilot/byokLmProxyService.ts';
import type { ByokLmBridgeRegistry as ByokLmBridgeRegistryType } from '../src/vs/platform/agentHost/node/byokLmBridgeRegistry.ts';
import type { NullLogService as NullLogServiceType } from '../src/vs/platform/log/common/log.ts';
import type { Emitter as EmitterType } from '../src/vs/base/common/event.ts';

/** A model from the Arni catalog with the limits the app derives from it. */
interface IMatrixModel {
	readonly id: string;
	readonly contextWindow?: number;
	readonly maxPromptTokens?: number;
	readonly maxOutputTokens: number;
}

/** The outcome of running the prompt with one model. */
interface IMatrixRun {
	readonly model: IMatrixModel;
	readonly requests: number[];
	readonly errors: string[];
	readonly warnings: string[];
	readonly mcpTools: string[];
	searches: number;
	inputTokens: number;
	answer: string;
	ms: number;
	result: string;
}

/** The parts of an Arni catalog entry this script reads. */
interface ICatalogModel {
	readonly id: string;
	readonly context_length?: number;
	readonly top_provider: { readonly context_length: number; readonly max_completion_tokens?: number };
	readonly supported_parameters?: string[];
}

/** An OpenAI Chat Completions message. */
interface IChatMessage {
	role: string;
	content: string | null;
	tool_call_id?: string;
	tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
}

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = async <T>(path: string): Promise<T> => import(pathToFileURL(join(repo, path)).href) as Promise<T>;

const apiKey = process.env.ARNI_API_KEY;
const apiBase = (process.env.ARNI_API_BASE || 'https://api.arnion.ru/api').replace(/\/+$/, '');
const mcpName = process.env.MCP_NAME || 'tilda';
const mcpUrl = process.env.MCP_URL || 'https://tilda.ru/api/mcp/';
const prompt = process.env.PROMPT || 'Покажи список моих проектов в Тильде';
const expectTool = new RegExp(process.env.EXPECT_TOOL || 'get_projects');
const timeoutMs = Number(process.env.TIMEOUT_MS || 180_000);
const vendor = 'arni';
// Mirrors the Arni provider in extensions/copilot (openRouterProvider.ts).
const defaultMaxOutputTokens = 16_000;

if (!apiKey || !process.env.MCP_TOKEN) {
	console.error('Set ARNI_API_KEY and MCP_TOKEN (and MCP_URL for a server other than Tilda).');
	process.exit(2);
}

// The SDK and the transpiled sources are loaded at run time: `out/` must be current.
const { CopilotClient, RuntimeConnection } = await load<{ CopilotClient: typeof CopilotClientType; RuntimeConnection: typeof RuntimeConnectionType }>('node_modules/@github/copilot-sdk/dist/index.js');
const { ByokLmProxyService } = await load<{ ByokLmProxyService: typeof ByokLmProxyServiceType }>('out/vs/platform/agentHost/node/copilot/byokLmProxyService.js');
const { ByokLmBridgeRegistry } = await load<{ ByokLmBridgeRegistry: typeof ByokLmBridgeRegistryType }>('out/vs/platform/agentHost/node/byokLmBridgeRegistry.js');
const { NullLogService } = await load<{ NullLogService: typeof NullLogServiceType }>('out/vs/platform/log/common/log.js');
const { Emitter } = await load<{ Emitter: typeof EmitterType }>('out/vs/base/common/event.js');

/** Reads the model catalog and computes the prompt budget the app gives each model. */
async function fetchModels(): Promise<IMatrixModel[]> {
	const response = await fetch(`${apiBase}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
	if (!response.ok) {
		throw new Error(`Model catalog: HTTP ${response.status}`);
	}
	const { data } = await response.json() as { data: ICatalogModel[] };
	return data.filter(model => model.supported_parameters?.includes('tools')).map(model => {
		const contextWindow = model.context_length ?? model.top_provider.context_length;
		const maxOutputTokens = Math.min(model.top_provider.max_completion_tokens ?? defaultMaxOutputTokens, Math.floor(contextWindow / 2));
		return { id: model.id, contextWindow, maxPromptTokens: contextWindow - maxOutputTokens, maxOutputTokens };
	});
}

function textOf(content: string | IByokLmContentPart[]): string {
	return typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
}

/** Converts a bridge request (Responses-shaped items) into an OpenAI Chat Completions body. */
function toChatCompletions(request: IByokLmChatRequest) {
	const messages: IChatMessage[] = request.instructions ? [{ role: 'system', content: request.instructions }] : [];
	let pendingCalls: IChatMessage | undefined;
	for (const item of request.input) {
		if (item.type === 'function_call' || item.type === 'custom_tool_call') {
			const argumentsJson = item.type === 'function_call' ? item.argumentsJson : JSON.stringify({ input: item.input });
			if (!pendingCalls) {
				const previous = messages.at(-1);
				pendingCalls = previous?.role === 'assistant' && !previous.tool_calls ? previous : { role: 'assistant', content: null };
				pendingCalls.tool_calls = [];
				if (pendingCalls !== previous) {
					messages.push(pendingCalls);
				}
			}
			pendingCalls.tool_calls!.push({ id: item.callId, type: 'function', function: { name: item.name, arguments: argumentsJson || '{}' } });
			continue;
		}
		pendingCalls = undefined;
		if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
			messages.push({ role: 'tool', tool_call_id: item.callId, content: textOf(item.output) });
		} else if (item.type === 'message') {
			messages.push({ role: item.role === 'developer' ? 'system' : item.role, content: textOf(item.content) });
		}
	}
	const tools = (request.tools ?? []).map(tool => ({
		type: 'function',
		function: {
			name: tool.name,
			description: tool.description ?? '',
			parameters: tool.type === 'custom'
				? { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] }
				: tool.parametersSchema ?? { type: 'object', properties: {} },
		},
	}));
	return { messages, tools };
}

/** Sends one bridge request to the Arni API and converts the answer back into bridge output. */
async function callArni(request: IByokLmChatRequest, model: IMatrixModel, run: IMatrixRun): Promise<IByokLmChatResult> {
	const { messages, tools } = toChatCompletions(request);
	run.requests.push(request.tools?.length ?? 0);
	const response = await fetch(`${apiBase}/chat/completions`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-Arni-Client': 'arni-code' },
		body: JSON.stringify({ model: model.id, messages, ...(tools.length ? { tools } : {}), max_tokens: Math.min(model.maxOutputTokens, 8_000), stream: false }),
		signal: AbortSignal.timeout(timeoutMs),
	});
	const body = await response.text();
	if (!response.ok) {
		run.errors.push(`HTTP ${response.status}: ${body.slice(0, 200)}`);
		return { output: [], error: `HTTP ${response.status}` };
	}
	const json = JSON.parse(body) as { choices?: { message?: IChatMessage }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
	const message: Partial<IChatMessage> = json.choices?.[0]?.message ?? {};
	run.inputTokens += json.usage?.prompt_tokens ?? 0;
	const custom = new Set((request.tools ?? []).filter(tool => tool.type === 'custom').map(tool => tool.name));
	const output: IByokLmOutputItem[] = message.content ? [{ type: 'message', content: [{ type: 'text', text: message.content }] }] : [];
	for (const call of message.tool_calls ?? []) {
		const args = call.function.arguments || '{}';
		output.push(custom.has(call.function.name)
			? { type: 'custom_tool_call', callId: call.id, name: call.function.name, input: String(safeParse(args).input ?? args) }
			: { type: 'function_call', callId: call.id, name: call.function.name, argumentsJson: args });
	}
	return { output, usage: { inputTokens: json.usage?.prompt_tokens, outputTokens: json.usage?.completion_tokens } };
}

function safeParse(json: string): Record<string, unknown> {
	try {
		return JSON.parse(json) as Record<string, unknown>;
	} catch {
		return {};
	}
}

const runs = new Map<string, IMatrixRun>();
const models = await fetchModels();
const wanted = process.argv.slice(2);
const selected: IMatrixModel[] = wanted.length ? wanted.map(id => models.find(model => model.id === id) ?? { id, maxOutputTokens: defaultMaxOutputTokens }) : models;

const modelsChanged: EmitterType<never[]> = new Emitter<never[]>({ onDidAddFirstListener: () => modelsChanged.fire([]) });
const registry = new ByokLmBridgeRegistry();
registry.register('matrix', {
	chat: request => {
		// Models run one after another, so the latest run owns every request.
		const run = [...runs.values()].at(-1)!;
		return callArni(request, run.model, run);
	},
	onDidChangeModels: modelsChanged.event,
});
const logService = new NullLogService();
logService.info = (message: string) => {
	const run = [...runs.values()].at(-1);
	if (run && message.includes('Tool search')) {
		run.searches++;
	}
};
const proxy = new ByokLmProxyService(logService, registry);
const handle = await proxy.start();
const client = new CopilotClient({
	useLoggedInUser: false,
	connection: RuntimeConnection.forStdio({ path: join(repo, 'node_modules/@github/copilot-win32-x64/index.js') }),
	logLevel: 'error',
});
await client.start();

for (const model of selected) {
	const sessionId = `matrix-${runs.size}`;
	const run: IMatrixRun = { model, requests: [], errors: [], warnings: [], mcpTools: [], searches: 0, inputTokens: 0, answer: '', ms: 0, result: '' };
	runs.set(sessionId, run);
	proxy.setSessionMcpServers(sessionId, [mcpName]);
	const limits = model.maxPromptTokens ? { max_prompt_tokens: model.maxPromptTokens, max_context_window_tokens: model.contextWindow, max_output_tokens: model.maxOutputTokens } : undefined;
	const session = await client.createSession({
		onPermissionRequest: () => ({ kind: 'approved' }),
		model: model.id,
		provider: { type: 'openai', wireApi: 'responses', baseUrl: handle.providerBaseUrl(vendor), bearerToken: `${handle.nonce}.${sessionId}` },
		...(limits ? { modelCapabilities: { limits } } : {}),
		mcpServers: { [mcpName]: { type: 'http', url: mcpUrl, tools: ['*'], headers: { Authorization: `Bearer ${process.env.MCP_TOKEN}` } } },
		workingDirectory: process.cwd(),
	});
	session.on(event => {
		if (event.type === 'session.warning') {
			run.warnings.push(event.data.warningType);
		} else if (event.type === 'session.error') {
			run.errors.push(`${event.data.errorType}: ${event.data.message}`);
		} else if (event.type === 'tool.execution_start' && event.data.mcpServerName) {
			run.mcpTools.push(event.data.mcpToolName ?? event.data.toolName ?? '');
		} else if (event.type === 'assistant.message' && !event.agentId) {
			run.answer = event.data.content || run.answer;
		}
	});
	const start = Date.now();
	process.stdout.write(`${model.id} … `);
	try {
		await session.sendAndWait({ prompt }, timeoutMs);
	} catch (error) {
		run.errors.push(String(error).slice(0, 200));
	}
	run.ms = Date.now() - start;
	run.result = run.warnings.includes('compaction_static_context_blocked') ? 'blocked: context too small'
		: run.mcpTools.some(name => expectTool.test(name)) && run.answer ? 'pass'
			: run.errors.length ? 'error'
				: run.mcpTools.length ? 'wrong tool' : 'no MCP call';
	console.log(run.result);
	await session.disconnect();
}

await client.stop();
handle.dispose();
proxy.dispose();

const rows = [...runs.values()];
console.log(`\nPrompt: ${prompt}\n`);
console.log('| Model | Prompt budget | Result | MCP tools | Searches | Requests (tools sent) | Input tokens | Time | Note |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const run of rows) {
	const note = (run.errors[0] ?? run.answer.replace(/\s+/g, ' ')).slice(0, 80).replace(/\|/g, '/');
	console.log(`| ${run.model.id} | ${run.model.maxPromptTokens ?? '?'} | ${run.result} | ${[...new Set(run.mcpTools)].join(', ') || '-'} | ${run.searches} | ${run.requests.length} (${run.requests.join('/')}) | ${run.inputTokens} | ${(run.ms / 1000).toFixed(0)}s | ${note} |`);
}
if (process.env.OUT) {
	writeFileSync(process.env.OUT, JSON.stringify(rows, undefined, '\t'));
}
process.exit(rows.every(run => run.result === 'pass') ? 0 : 1);
