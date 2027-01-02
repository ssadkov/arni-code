/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as http from 'http';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmInputItem } from '../../common/agentHostByokLm.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { parseProxyBearer } from '../claude/claudeProxyAuth.js';
import {
	ILoopbackProxyHandle,
	ILoopbackProxyRuntime,
	IProxyInFlight,
	LoopbackProxyServer,
	readProxyRequestBody,
} from '../shared/loopbackProxyServer.js';
import {
	bridgeResultToResponsesBody,
	bridgeResultToResponsesSseFrames,
	IResponsesRequest,
	responsesErrorBody,
	responsesRequestToBridge,
	ResponsesTranslationError,
} from './byokResponsesTranslation.js';
import {
	BYOK_MAX_TOOL_SEARCH_ROUNDS,
	ByokLoadedToolsStore,
	ByokToolCatalogStore,
	formatToolSearchResult,
	isToolSearchCall,
	outputItemToInput,
	planByokToolSearch,
	searchDeferredTools,
} from './byokToolSearch.js';

// #region Public types

/**
 * Handle returned by {@link IByokLmProxyService.start}. Refcounts the shared
 * loopback server (see {@link LoopbackProxyServer}): when every handle is
 * disposed the listener closes and the nonce is destroyed; the next `start()`
 * rebinds with a fresh port and nonce.
 *
 * **Subprocess ownership invariant.** Callers that hand `baseUrl`/`nonce` to
 * the Copilot SDK runtime subprocess MUST kill that subprocess before calling
 * `dispose()` — after disposal the proxy may rebind on a different port and the
 * subprocess would silently lose its endpoint (same contract as the Claude and
 * Codex proxies).
 */
export interface IByokLmProxyHandle extends ILoopbackProxyHandle {
	/** e.g. `http://127.0.0.1:54321` — no trailing slash. */
	readonly baseUrl: string;
	/** 256-bit hex string. Combine with a session id as `Bearer <nonce>.<sessionId>`. */
	readonly nonce: string;
	/**
	 * Build the provider `baseUrl` for a given BYOK vendor. The vendor is
	 * encoded into the path so a single proxy can serve every vendor; the
	 * runtime appends `/responses` to this URL.
	 */
	providerBaseUrl(vendor: string): string;
}

export const IByokLmProxyService = createDecorator<IByokLmProxyService>('byokLmProxyService');

export interface IByokLmProxyService {
	readonly _serviceBrand: undefined;

	/** Start the proxy (if not already running) and return a refcounted handle. */
	start(): Promise<IByokLmProxyHandle>;

	/**
	 * Records the MCP server names of a session, so the proxy can tell that
	 * session's MCP tools apart and defer them behind tool search.
	 */
	setSessionMcpServers(sessionId: string, serverNames: readonly string[]): void;

	/**
	 * Force-close the proxy regardless of refcount and abort in-flight
	 * requests. Idempotent; subsequent `start()` calls rebind.
	 */
	dispose(): void;
}

// #endregion

const PROXY_USER_FACING_NAME = 'ByokLmProxyService';
const VENDOR_PATH_PREFIX = '/v/';
const RESPONSES_SUFFIX = '/responses';

/**
 * The BYOK proxy keeps no per-bind mutable state: the active renderer bridge is
 * resolved from {@link IByokLmBridgeRegistry} at request time, and the nonce
 * lives on the runtime owned by {@link LoopbackProxyServer}.
 */
type ByokLmProxyState = undefined;

/**
 * Local OpenAI-compatible HTTP proxy that lets the Copilot SDK runtime run
 * BYOK models provided by VS Code extensions. The runtime is configured with a
 * `type: 'openai'`, `wireApi: 'responses'` provider whose `baseUrl` points
 * here; inbound `POST /v/<vendor>/responses` requests are authenticated,
 * translated, and forwarded to the renderer LM API via
 * {@link IByokLmBridgeRegistry}, and the buffered completion is streamed back
 * as OpenAI Responses SSE.
 *
 * The server lifecycle — lazy bind on `127.0.0.1`, nonce minting, refcounted
 * handles, in-flight tracking, and teardown — is inherited from
 * {@link LoopbackProxyServer}; this subclass only implements request routing.
 */
export class ByokLmProxyService extends LoopbackProxyServer<ByokLmProxyState> implements IByokLmProxyService {

	declare readonly _serviceBrand: undefined;

	private readonly _sessionMcpServers = new Map<string, readonly string[]>();
	private readonly _loadedTools = new ByokLoadedToolsStore();
	private readonly _toolCatalogs = new ByokToolCatalogStore();

	constructor(
		@ILogService logService: ILogService,
		@IByokLmBridgeRegistry private readonly _bridgeRegistry: IByokLmBridgeRegistry,
	) {
		super(PROXY_USER_FACING_NAME, logService);
	}

	protected createState(): ByokLmProxyState {
		// No per-bind state — the bridge is resolved from the registry per request.
		return undefined;
	}

	async start(): Promise<IByokLmProxyHandle> {
		const { runtime, release } = await this.acquire();

		let disposed = false;
		return {
			baseUrl: runtime.baseUrl,
			nonce: runtime.nonce,
			providerBaseUrl: (vendor: string) => `${runtime.baseUrl}${VENDOR_PATH_PREFIX}${encodeURIComponent(vendor)}`,
			dispose: () => {
				if (disposed) {
					return;
				}
				disposed = true;
				release();
			},
		};
	}

	setSessionMcpServers(sessionId: string, serverNames: readonly string[]): void {
		this._sessionMcpServers.delete(sessionId);
		this._sessionMcpServers.set(sessionId, [...serverNames]);
		while (this._sessionMcpServers.size > 200) {
			this._sessionMcpServers.delete(this._sessionMcpServers.keys().next().value!);
		}
	}

	/** Emit the base's fallback failure using the OpenAI error envelope. */
	protected override writeInternalError(res: http.ServerResponse): void {
		this._writeJsonError(res, 500, 'Internal proxy error');
	}

	protected override async handleRequest(req: http.IncomingMessage, res: http.ServerResponse, runtime: ILoopbackProxyRuntime<ByokLmProxyState>): Promise<void> {
		const method = req.method ?? 'GET';
		const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
		this._logService.trace(`[${PROXY_USER_FACING_NAME}] ${method} ${pathname}`);

		if (method === 'GET' && pathname === '/') {
			res.writeHead(200, { 'Content-Type': 'text/plain' });
			res.end('ok');
			return;
		}

		// Inbound requests carry `Bearer <nonce>.<sessionId>`; the runtime is
		// handed `<nonce>.<sessionId>` at session launch.
		const auth = parseProxyBearer(req.headers, runtime.nonce);
		if (!auth.valid || !auth.sessionId) {
			this._writeJsonError(res, 401, 'Invalid authentication', 'authentication_error');
			return;
		}

		const vendor = this._parseVendorFromResponsesPath(pathname);
		if (method === 'POST' && vendor !== undefined) {
			await this._handleResponses(req, res, runtime, vendor, auth.sessionId);
			return;
		}

		this._writeJsonError(res, 404, `No route for ${method} ${pathname}`, 'not_found_error');
	}

	/**
	 * Extract the vendor from a `/v/<vendor>/responses` path.
	 */
	private _parseVendorFromResponsesPath(pathname: string): string | undefined {
		if (!pathname.startsWith(VENDOR_PATH_PREFIX) || !pathname.endsWith(RESPONSES_SUFFIX)) {
			return undefined;
		}
		const vendorSegment = pathname.slice(VENDOR_PATH_PREFIX.length, pathname.length - RESPONSES_SUFFIX.length);
		if (!vendorSegment) {
			return undefined;
		}
		let vendor: string;
		try {
			vendor = decodeURIComponent(vendorSegment);
		} catch {
			return undefined;
		}
		// Re-check for a path separator *after* decoding: a `%2F` survives the
		// pre-decode prefix/suffix checks but would decode into a second path
		// segment, breaking the single-segment `vendor/id` selection-id convention.
		if (!vendor || vendor.includes('/')) {
			return undefined;
		}
		return vendor;
	}

	private async _handleResponses(req: http.IncomingMessage, res: http.ServerResponse, runtime: ILoopbackProxyRuntime<ByokLmProxyState>, vendor: string, chatId: string): Promise<void> {
		let body: IResponsesRequest;
		try {
			const raw = await readProxyRequestBody(req);
			body = JSON.parse(raw) as IResponsesRequest;
		} catch (err) {
			this._writeJsonError(res, 400, `Invalid request body: ${err instanceof Error ? err.message : String(err)}`, 'invalid_request_error');
			return;
		}

		let bridgeRequest;
		try {
			bridgeRequest = responsesRequestToBridge(vendor, body);
		} catch (err) {
			const message = err instanceof ResponsesTranslationError ? err.message : String(err);
			this._writeJsonError(res, 400, message, 'invalid_request_error');
			return;
		}

		const connection = this._bridgeRegistry.getServingConnection();
		if (!connection) {
			this._writeJsonError(res, 503, 'No renderer connection available to service BYOK models', 'api_error');
			return;
		}

		// Register the request so {@link LoopbackProxyServer} aborts it on
		// teardown; a client-side disconnect also flips `clientGone` and aborts.
		// Both surface through the shared `AbortController`, which we re-check
		// after the async bridge hop before touching the response.
		const entry: IProxyInFlight = { ac: new AbortController(), res, clientGone: false };
		runtime.inFlight.add(entry);
		const onClose = () => {
			entry.clientGone = true;
			entry.ac.abort();
		};
		res.on('close', onClose);

		try {
			const result = await this._chatWithToolSearch(connection, { ...bridgeRequest, chatId }, chatId);
			if (entry.ac.signal.aborted || res.writableEnded) {
				return;
			}
			if (result.error) {
				const userError = userFacingByokError(result.error);
				if (userError !== undefined) {
					this._writeJsonError(res, 400, userError, 'invalid_request_error');
				} else {
					this._writeJsonError(res, 502, result.error, 'api_error');
				}
				return;
			}
			if (body.stream === true) {
				res.writeHead(200, {
					'Content-Type': 'text/event-stream',
					'Cache-Control': 'no-cache',
					'Connection': 'keep-alive',
				});
				for (const frame of bridgeResultToResponsesSseFrames(result, bridgeRequest.modelId)) {
					res.write(frame);
				}
				res.end();
			} else {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(bridgeResultToResponsesBody(result, bridgeRequest.modelId));
			}
		} catch (err) {
			if (entry.ac.signal.aborted || res.writableEnded) {
				return;
			}
			const message = err instanceof Error ? err.message : String(err);
			if (!res.headersSent) {
				this._writeJsonError(res, 502, message, 'api_error');
			} else {
				try { res.end(); } catch { /* ignore */ }
			}
		} finally {
			res.removeListener('close', onClose);
			runtime.inFlight.delete(entry);
		}
	}

	/**
	 * Sends a request to the renderer, hiding MCP tools behind tool search when
	 * there are too many. Searches the model makes are answered here and the
	 * request is repeated with the found tools, so the runtime only sees the
	 * final answer. Usage is that of the final round: each round resends the whole
	 * prompt, so a sum would overstate how full the context window is.
	 */
	private async _chatWithToolSearch(connection: IByokLmBridgeConnection, request: IByokLmChatRequest, sessionId: string): Promise<IByokLmChatResult> {
		const serverNames = this._sessionMcpServers.get(sessionId) ?? [];
		const tools = this._toolCatalogs.withRememberedTools(sessionId, request.tools, serverNames);
		let input: IByokLmInputItem[] = request.input;
		let usage: IByokLmChatResult['usage'];
		for (let round = 0; ; round++) {
			const allowSearch = round < BYOK_MAX_TOOL_SEARCH_ROUNDS;
			const plan = planByokToolSearch(tools, serverNames, this._loadedTools.get(sessionId), input, allowSearch);
			if (!plan) {
				const result = await connection.chat({ ...request, input });
				return { ...result, usage: result.usage ?? usage };
			}
			if (round === 0) {
				this._logService.info(`[${PROXY_USER_FACING_NAME}] Deferring ${plan.deferred.length} of ${tools?.length ?? 0} tools behind tool search for session ${sessionId}`);
			}
			const result = await connection.chat({ ...request, input, tools: plan.tools });
			usage = result.usage ?? usage;
			const searches = result.output.filter(isToolSearchCall);
			if (result.error || !searches.length || !allowSearch) {
				return { ...result, output: result.output.filter(item => !isToolSearchCall(item)), usage };
			}

			// Replay the model's reasoning, text and searches with their answers;
			// other calls in the same turn are dropped and made again once the
			// found tools are loaded.
			const replay: IByokLmInputItem[] = result.output
				.filter(item => item.type === 'reasoning' || item.type === 'message' || isToolSearchCall(item))
				.map(outputItemToInput);
			for (const search of searches) {
				const found = searchDeferredTools(search.argumentsJson, plan.deferred);
				this._loadedTools.add(sessionId, found.map(tool => tool.name));
				this._logService.info(`[${PROXY_USER_FACING_NAME}] Tool search ${search.argumentsJson} loaded: ${found.map(tool => tool.name).join(', ') || '(none)'}`);
				replay.push({ type: 'function_call_output', callId: search.callId, output: formatToolSearchResult(found) });
			}
			input = [...input, ...replay];
		}
	}

	private _writeJsonError(res: http.ServerResponse, status: number, message: string, type = 'api_error'): void {
		if (res.headersSent || res.writableEnded) {
			return;
		}
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(responsesErrorBody(message, type));
	}
}

/**
 * Marker the Arni OpenRouter provider (`extensions/copilot/.../openRouterProvider.ts`)
 * puts on errors meant for the user, such as the free daily limit.
 */
const ARNI_USER_ERROR_PREFIX = '[arni-user-error] ';

/**
 * The user-facing text of a marked BYOK error, or `undefined` for other errors.
 * Marked errors are answered with 400 so the agent shows them once instead of
 * retrying the request as it does for 502.
 */
export function userFacingByokError(error: string): string | undefined {
	const index = error.indexOf(ARNI_USER_ERROR_PREFIX);
	return index === -1 ? undefined : error.slice(index + ARNI_USER_ERROR_PREFIX.length);
}

/**
 * No-op {@link IByokLmProxyService} for agent host entrypoints that do not
 * support BYOK — e.g. the remote agent host, where no extension host runs
 * alongside the agent host to serve the renderer LM API.
 *
 */
export class NullByokLmProxyService implements IByokLmProxyService {

	declare readonly _serviceBrand: undefined;

	start(): Promise<IByokLmProxyHandle> {
		return Promise.reject(new Error('BYOK is not supported in this agent host'));
	}

	setSessionMcpServers(): void {
		// No-op: without BYOK there are no requests to defer tools for.
	}

	dispose(): void {
		// No-op: the null proxy never binds a socket, so there is nothing to close.
	}
}
