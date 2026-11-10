/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const oldCommit = '54a16c975dfa1931d9cfc3866f9aab409af6baa1';
const newCommit = '63ff101c0e86af6108d06a8facdc6e0a58164013';
const installerHash = '4e4c893509407afc70757bc79b6bba79e1bf1286bd73cd98e7475507577da5b0';
const installerSize = 234353349;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

/** Verify the actual release payload before allowing any changes to an installation. */
export async function verifyInstaller(installer) {
	assert.equal((await fs.stat(installer)).size, installerSize, 'Unexpected installer size');
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(installer)) {
		hash.update(chunk);
	}
	assert.equal(hash.digest('hex'), installerHash, 'Installer SHA-256 does not match verified release 1.0.19');
}

/** Bind only to loopback. Background checks and every build except the genuine 1.0.18 receive no offer. */
export async function createPilotServer({ installer, log = () => {}, stop = () => {}, bytesPerSecond = 4 * 1024 * 1024 }) {
	const token = randomBytes(24).toString('hex');
	let origin;
	const server = http.createServer(async (request, response) => {
		response.setHeader('Cache-Control', 'no-store');
		response.setHeader('X-Content-Type-Options', 'nosniff');
		const url = new URL(request.url, 'http://127.0.0.1');
		if (request.headers.host !== new URL(origin).host || !url.pathname.startsWith(`/${token}/`)) {
			response.writeHead(404).end();
			return;
		}
		const route = url.pathname.slice(token.length + 1);
		if (route === '/stop' && request.method === 'POST' && request.headers['x-pilot-token'] === token) {
			response.writeHead(200).end('Stopping');
			setImmediate(stop);
			return;
		}
		if (request.method !== 'GET') {
			response.writeHead(405).end();
			return;
		}
		if (route === '/health') {
			response.setHeader('Content-Type', 'application/json');
			response.end(JSON.stringify({ ready: true, from: '1.0.18', to: '1.0.19' }));
			return;
		}
		if (route.startsWith('/api/update/')) {
			const offered = route === `/api/update/win32-x64-user/stable/${oldCommit}`
				&& !url.searchParams.has('bg')
				&& /^Code\/1\.0\.18(?:\s|$)/.test(request.headers['user-agent'] ?? '');
			log({ event: 'check', offered });
			if (!offered) {
				response.writeHead(204).end();
				return;
			}
			response.setHeader('Content-Type', 'application/json');
			response.end(JSON.stringify({ url: `${origin}/${token}/ArniCodeSetup.exe`, version: newCommit,
				productVersion: '1.0.19', sha256hash: installerHash, size: installerSize }));
			return;
		}
		if (route !== '/ArniCodeSetup.exe') {
			response.writeHead(404).end();
			return;
		}
		log({ event: 'download-start' });
		response.setHeader('Content-Type', 'application/octet-stream');
		response.setHeader('Content-Length', installerSize);
		const input = createReadStream(installer, { highWaterMark: 256 * 1024 });
		const started = Date.now();
		let bytes = 0;
		response.on('close', () => input.destroy());
		try {
			await pipeline(input, async function* (source) {
				for await (const chunk of source) {
					bytes += chunk.length;
					// Keep progress visible instead of completing a loopback transfer in a fraction of a second.
					await delay(Math.max(0, bytes / bytesPerSecond * 1000 - (Date.now() - started)));
					yield chunk;
				}
			}, response);
			log({ event: 'download-complete', bytes });
		} catch {
			log({ event: 'download-interrupted', bytes });
			response.destroy();
		}
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	origin = `http://127.0.0.1:${server.address().port}`;
	return { server, baseUrl: `${origin}/${token}`, token };
}

/** Restore only our exact modified file; never put old product metadata over a newly installed version. */
export async function restoreProduct(state) {
	const current = await fs.readFile(state.productFile);
	if (digest(current) === state.patchedHash) {
		const original = await fs.readFile(state.backupFile);
		assert.equal(digest(original), state.originalHash, 'Backup was changed; refusing to restore');
		await fs.writeFile(state.productFile, original);
		return 'restored';
	}
	if (digest(current) === state.originalHash) {
		return 'already-restored';
	}
	const product = JSON.parse(current);
	if (product.commit === newCommit && product.updateUrl === 'https://api.arnion.ru') {
		return 'updated-to-1.0.19';
	}
	throw new Error('Product metadata changed outside this test; refusing to overwrite it');
}

async function main() {
	const [mode, configArgument] = process.argv.slice(2);
	assert.ok(configArgument && ['inspect', 'launch', 'start', 'stop', 'restore'].includes(mode),
		'Usage: node windows-update-pilot.mjs inspect|launch|start|stop|restore config.json');
	const config = JSON.parse(await fs.readFile(path.resolve(configArgument), 'utf8'));
	const stateFile = path.join(config.dataDir, 'state.json');
	await fs.mkdir(config.dataDir, { recursive: true });
	if (mode === 'stop' || mode === 'restore') {
		const state = JSON.parse(await fs.readFile(stateFile, 'utf8'));
		if (mode === 'stop') {
			const url = new URL(state.baseUrl);
			assert.equal(url.hostname, '127.0.0.1');
			const response = await fetch(`${state.baseUrl}/stop`, { method: 'POST', headers: { 'X-Pilot-Token': state.token }, signal: AbortSignal.timeout(5000) });
			assert.equal(response.status, 200);
		} else {
			console.log(await restoreProduct(state));
		}
		return;
	}
	if (mode === 'launch') {
		await fs.writeFile(path.join(config.dataDir, 'ready.json'), JSON.stringify({ ready: false }));
		const output = await fs.open(path.join(config.dataDir, 'server.stdout.log'), 'a');
		const errors = await fs.open(path.join(config.dataDir, 'server.stderr.log'), 'a');
		try {
			const helper = spawn(process.execPath, [fileURLToPath(import.meta.url), 'start', path.resolve(configArgument)], {
				detached: true, windowsHide: true, stdio: ['ignore', output.fd, errors.fd],
			});
			await new Promise((resolve, reject) => { helper.once('spawn', resolve); helper.once('error', reject); });
			helper.unref();
			for (let attempt = 0; attempt < 80; attempt++) {
				await delay(250);
				const ready = JSON.parse(await fs.readFile(path.join(config.dataDir, 'ready.json'), 'utf8'));
				if (ready.ready) {
					console.log('Test is ready. In Arni Code press F1, choose Check for Updates. No update has been started.');
					return;
				}
				if (ready.error) { throw new Error(ready.error); }
			}
			throw new Error('Pilot did not start. See server.stderr.log.');
		} finally {
			await output.close();
			await errors.close();
		}
	}
	const productFile = path.join(config.appDir, 'resources/app/product.json');
	const original = await fs.readFile(productFile);
	const product = JSON.parse(original);
	const packageJSON = JSON.parse(await fs.readFile(path.join(config.appDir, 'resources/app/package.json'), 'utf8'));
	assert.equal(packageJSON.version, '1.0.18', 'Install 1.0.18 before this test');
	assert.equal(product.commit, oldCommit, 'Only the genuine 1.0.18 installation can be used');
	assert.equal(product.updateUrl, 'https://api.arnion.ru', 'Restore a previous pilot before starting again');
	assert.equal(product.target, 'user', 'A per-user installer is required');
	assert.equal(product.quality, 'stable');
	await fs.access(path.join(config.appDir, 'unins000.exe'));
	await verifyInstaller(config.installer);
	if (mode === 'inspect') {
		console.log(JSON.stringify({ installed: packageJSON.version, installer: '1.0.19', sha256: installerHash, ready: true }));
		return;
	}
	assert.equal(process.platform, 'win32');
	const processes = spawnSync('tasklist.exe', ['/FI', 'IMAGENAME eq Arni Code.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
	assert.equal(processes.status, 0, 'Could not check running apps; close Arni Code before starting this test');
	assert.doesNotMatch(processes.stdout, /^"Arni Code\.exe",/im, 'Close all Arni Code windows, then run START again');
	const logFile = path.join(config.dataDir, 'events.jsonl');
	const log = entry => fs.appendFile(logFile, `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`).catch(() => {});
	let state;
	let stopping = false;
	let versionWatcher;
	const pilot = await createPilotServer({ installer: config.installer, log, stop: () => shutdown() });
	async function shutdown() {
		if (stopping) { return; }
		stopping = true;
		clearInterval(versionWatcher);
		try {
			log({ event: 'stop', result: state ? await restoreProduct(state) : 'not-patched' });
			await fs.writeFile(path.join(config.dataDir, 'ready.json'), JSON.stringify({ ready: false }));
		} catch (error) {
			console.error(error.message);
			process.exitCode = 1;
		} finally {
			pilot.server.close();
			pilot.server.closeAllConnections();
		}
	}
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
	try {
		const backupFile = path.join(config.dataDir, `product-${Date.now()}.original.json`);
		await fs.writeFile(backupFile, original, { flag: 'wx' });
		const patched = Buffer.from(`${JSON.stringify({ ...product, updateUrl: pilot.baseUrl }, null, '\t')}\n`);
		state = { productFile, backupFile, originalHash: digest(original), patchedHash: digest(patched), baseUrl: pilot.baseUrl, token: pilot.token, pid: process.pid };
		await fs.writeFile(stateFile, JSON.stringify(state, null, 2));
		const profile = path.join(config.dataDir, 'profile');
		await fs.mkdir(path.join(profile, 'User'), { recursive: true });
		await fs.writeFile(path.join(profile, 'User/settings.json'), JSON.stringify({
			'update.mode': 'manual', 'update.enableWindowsBackgroundUpdates': false,
			'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
			'workbench.startupEditor': 'none', 'window.title': 'ТЕСТ ОБНОВЛЕНИЯ — ${appName}',
		}, null, 2));
		const cache = path.join(config.dataDir, 'temp');
		await fs.mkdir(cache, { recursive: true });
		await fs.writeFile(productFile, patched);
		const app = spawn(path.join(config.appDir, 'Arni Code.exe'), ['--new-window', '--skip-welcome', '--skip-release-notes',
			`--user-data-dir=${profile}`, `--shared-data-dir=${path.join(config.dataDir, 'shared')}`,
			`--extensions-dir=${path.join(config.dataDir, 'extensions')}`, config.instructions], {
			env: { ...process.env, TEMP: cache, TMP: cache }, detached: true, stdio: 'ignore', windowsHide: false,
		});
		await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject); });
		app.unref();
		await fs.writeFile(path.join(config.dataDir, 'ready.json'), JSON.stringify({ ready: true, installed: '1.0.18', target: '1.0.19', appPid: app.pid }));
		log({ event: 'ready', appPid: app.pid });
		versionWatcher = setInterval(async () => {
			try {
				const current = JSON.parse(await fs.readFile(productFile, 'utf8'));
				const currentPackage = JSON.parse(await fs.readFile(path.join(config.appDir, 'resources/app/package.json'), 'utf8'));
				if (current.commit === newCommit && currentPackage.version === '1.0.19' && current.updateUrl === 'https://api.arnion.ru') {
					log({ event: 'installed-1.0.19' });
					await shutdown();
				}
			} catch { /* Files may be temporarily unavailable while Inno Setup replaces them. */ }
		}, 5000);
	} catch (error) {
		await shutdown();
		throw error;
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch(async error => {
		console.error(error.message);
		if (process.argv[3]) {
			try {
				const config = JSON.parse(await fs.readFile(path.resolve(process.argv[3]), 'utf8'));
				await fs.writeFile(path.join(config.dataDir, 'ready.json'), JSON.stringify({ ready: false, error: error.message }));
			} catch { /* Preserve the original failure. */ }
		}
		process.exitCode = 1;
	});
}
