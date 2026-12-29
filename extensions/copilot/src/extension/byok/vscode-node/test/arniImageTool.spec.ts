/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ root: '', open: vi.fn(), pick: vi.fn() }));
vi.mock('vscode', () => ({
	l10n: { t: (text: string, ...args: unknown[]) => text.replace(/\{(\d+)\}/g, (_, index) => String(args[index])) },
	workspace: { get workspaceFolders() { return [{ uri: { scheme: 'file', fsPath: api.root } }]; } },
	window: { showQuickPick: api.pick }, commands: { executeCommand: api.open }, Uri: { file: (value: string) => value },
	LanguageModelTextPart: class { constructor(public value: string) { } },
	LanguageModelToolResult: class { constructor(public content: unknown[]) { } },
	LanguageModelDataPart: { image: (data: Uint8Array, mimeType: string) => ({ data, mimeType }) },
	CancellationError: class extends Error { }, MarkdownString: class { constructor(public value: string) { } },
}));
import { ArniImageKinds } from '../arniImageKind';
import { ArniImageTool, imageRequestKey, imageTarget } from '../arniImageTool';

const standard = { id: 'standard', title: 'Обычная', description: 'Для большинства задач.', price: '≈ 3 ₽', costMicros: 39_510, model: 'gpt-image', quality: 'medium' };
const bonus = { id: 'bonus', title: 'Бесплатно, из бонуса', description: 'Простая.', price: 'бесплатно', costMicros: 0, model: 'core' };
/** A tool whose user already picked the standard kind; the list of kinds is not part of these checks. */
const toolFor = (fetcher: any) => new ArniImageTool(fetcher, async () => ({ apiBase: 'https://backend.invalid/api', token: 'test-only' }), { resolve: async () => standard } as any);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAACLSURBVHhe7dAxAQAgEIDAD2slY34G3akAwy2MzLn7zIbBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYfCkwUrO2iye6AAAAAElFTkSuQmCC', 'base64');
describe('Arni generated image tool', () => {
	let temporary: string;
	beforeEach(async () => { temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'arni-image-tool-')); api.root = path.join(temporary, 'project'); await fs.mkdir(api.root); api.open.mockReset(); });
	afterEach(async () => { await fs.rm(temporary, { recursive: true, force: true }); });
	it('blocks escaping paths, junctions and overwrites before billing', async () => {
		await expect(imageTarget(api.root, '../outside.png')).rejects.toThrow();
		await expect(imageTarget(api.root, path.join(temporary, 'absolute.png'))).rejects.toThrow();
		await fs.writeFile(path.join(api.root, 'existing.png'), 'keep');
		await expect(imageTarget(api.root, 'existing.png')).rejects.toThrow();
		const outside = path.join(temporary, 'outside'); await fs.mkdir(outside);
		await fs.symlink(outside, path.join(api.root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
		await expect(imageTarget(api.root, 'linked/asset.png')).rejects.toThrow();
		expect(await fs.readFile(path.join(api.root, 'existing.png'), 'utf8')).toBe('keep');
	});
	it('saves a PNG, previews it and exposes a small JPEG copy to the vision model using signed-in auth', async () => {
		const jpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0]);
		api.open.mockImplementation(async (command: string) => command === '_chat.createModelImagePreview' ? jpeg : undefined);
		const calls: Array<{ url: string; options: any }> = [];
		const fetcher = { fetch: vi.fn(async (url: string, options: any) => { calls.push({ url, options }); return options.method === 'POST'
			? { ok: true, json: async () => ({ id: 'image-123' }) }
			: { ok: true, body: (async function* () { yield png; })() }; }) };
		const tool = toolFor(fetcher);
		const input = { prompt: 'A hero illustration', savePath: 'public/generated/hero.png' };
		const result = await tool.invoke({ input } as any, { isCancellationRequested: false } as any);
		expect(await fs.readFile(path.join(api.root, input.savePath))).toEqual(png);
		expect(api.open).toHaveBeenCalledWith('vscode.open', path.join(api.root, input.savePath));
		expect(calls[0].options.headers.Authorization).toBe('Bearer test-only');
		expect(calls[0].options.headers['X-Arni-Client']).toBe('arni-code');
		expect(calls[0].options.headers['X-Arni-Client']).toBe('arni-code');
		expect(calls[0].options.retryFallbacks).toBe(false);
		expect(calls[0].options.headers['Idempotency-Key']).toBe(imageRequestKey(api.root, input, standard));
		expect(JSON.parse(calls[0].options.body)).toMatchObject({ model: 'gpt-image', quality: 'medium' });
		expect(api.open).toHaveBeenCalledWith('_chat.createModelImagePreview', png, 1024, 0.85);
		expect(result.content.slice(1)).toEqual([{ data: jpeg, mimeType: 'image/jpeg' }]);
		await expect(tool.invoke({ input } as any, { isCancellationRequested: false } as any)).rejects.toThrow();
		expect(fetcher.fetch).toHaveBeenCalledTimes(2);
	});
	it('never sends the full PNG to the model when no preview can be made', async () => {
		const fetcher = { fetch: vi.fn(async (_url: string, options: any) => options.method === 'POST'
			? { ok: true, json: async () => ({ id: 'image-123' }) }
			: { ok: true, body: (async function* () { yield png; })() }) };
		const tool = toolFor(fetcher);
		const result = await tool.invoke({ input: { prompt: 'A hero illustration', savePath: 'hero.png' } } as any, { isCancellationRequested: false } as any);
		expect(result.content).toHaveLength(1);
	});
	it('recovers a failed download using the original key and never changes origin', async () => {
		let failed = true; const keys: string[] = [];
		const fetcher = { fetch: vi.fn(async (url: string, options: any) => {
			expect(url.startsWith('https://backend.invalid/api/')).toBe(true);
			if (options.method === 'POST') { keys.push(options.headers['Idempotency-Key']); return { ok: true, json: async () => ({ id: 'image-123' }) }; }
			if (failed) { failed = false; return { ok: false }; }
			return { ok: true, body: (async function* () { yield png; })() };
		}) };
		const tool = toolFor(fetcher);
		const input = { prompt: 'A hero illustration', savePath: 'hero.png' };
		await expect(tool.invoke({ input } as any, { isCancellationRequested: false } as any)).rejects.toThrow(/download failed/i);
		await tool.invoke({ input } as any, { isCancellationRequested: false } as any);
		expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
	});
	it('does not dispatch cancelled requests or expose API errors as images', async () => {
		const fetcher = { fetch: vi.fn(async () => ({ ok: false, json: async () => ({ error: { message: 'Budget required' } }) })) };
		const tool = toolFor(fetcher);
		const input = { prompt: 'A hero illustration', savePath: 'hero.png' };
		await expect(tool.invoke({ input } as any, { isCancellationRequested: true } as any)).rejects.toThrow();
		expect(fetcher.fetch).not.toHaveBeenCalled();
		await expect(tool.invoke({ input } as any, { isCancellationRequested: false } as any)).rejects.toThrow('Budget required');
		await expect(fs.stat(path.join(api.root, input.savePath))).rejects.toThrow();
	});
	it('asks for the kind of pictures once, remembers it and asks again when it is gone', async () => {
		const file = path.join(temporary, 'storage', 'arni-image-kind.json');
		let offered = [standard, bonus];
		const fetcher = { fetch: vi.fn(async () => ({ ok: true, json: async () => ({ choices: offered }) })) };
		const auth = { apiBase: 'https://backend.invalid/api', token: 'test-only' };
		api.pick.mockReset(); api.pick.mockImplementation(async (items: any[]) => items.find(item => item.imageKind.id === 'bonus'));
		expect(await new ArniImageKinds(fetcher as any, file).resolve(auth)).toEqual(bonus);
		expect(api.pick.mock.calls[0][0].map((item: any) => [item.label, item.description, item.detail])).toEqual([['Обычная', '≈ 3 ₽', 'Для большинства задач.'], ['Бесплатно, из бонуса', 'бесплатно', 'Простая.']]);
		expect(await new ArniImageKinds(fetcher as any, file).resolve(auth)).toEqual(bonus);
		expect(api.pick).toHaveBeenCalledTimes(1);
		// The bonus ran out: never fall back to a paid kind silently.
		offered = [standard]; api.pick.mockResolvedValue(undefined);
		expect(await new ArniImageKinds(fetcher as any, file).resolve(auth)).toBeUndefined();
		expect(api.pick).toHaveBeenCalledTimes(2);
	});
	it('charges nothing when the user closes the list', async () => {
		const fetcher = { fetch: vi.fn() };
		const tool = new ArniImageTool(fetcher as any, async () => ({ apiBase: 'https://backend.invalid/api', token: 'test-only' }), { resolve: async () => undefined } as any);
		await expect(tool.invoke({ input: { prompt: 'A hero', savePath: 'hero.png' } } as any, { isCancellationRequested: false } as any)).rejects.toThrow(/did not choose/);
		expect(fetcher.fetch).not.toHaveBeenCalled();
	});
});
