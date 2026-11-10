/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPilotServer, restoreProduct, verifyInstaller } from './windows-update-pilot.mjs';

const oldCommit = '54a16c975dfa1931d9cfc3866f9aab409af6baa1';
const newCommit = '63ff101c0e86af6108d06a8facdc6e0a58164013';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('only a manual check from the genuine 1.0.18 user installer gets an update', async () => {
	const pilot = await createPilotServer({ installer: 'unused' });
	try {
		const route = `${pilot.baseUrl}/api/update/win32-x64-user/stable/${oldCommit}`;
		const request = url => fetch(url, { headers: { 'User-Agent': 'Code/1.0.18 Electron/42 Windows NT 10.0' } });
		const response = await request(route);
		assert.equal(response.status, 200);
		const offer = await response.json();
		assert.equal(offer.productVersion, '1.0.19');
		assert.equal(offer.version, newCommit);
		assert.equal(offer.url, `${pilot.baseUrl}/ArniCodeSetup.exe`);
		assert.match(offer.sha256hash, /^[a-f0-9]{64}$/);
		for (const url of [
			`${route}?bg=true`, route.replace(oldCommit, newCommit),
			route.replace('stable', 'insider'), route.replace('-user', '-archive'),
		]) {
			assert.equal((await request(url)).status, 204);
		}
		assert.equal((await fetch(route, { headers: { 'User-Agent': 'Code/1.0.19' } })).status, 204);
		assert.equal((await fetch(route, { headers: { 'User-Agent': 'Code/1.0.17' } })).status, 204);
		assert.equal((await fetch(route.replace(/\/[a-f0-9]{48}\//, '/wrong/'))).status, 404);
		assert.equal((await fetch(route, { method: 'POST' })).status, 405);
		assert.equal((await fetch(`${pilot.baseUrl}/stop`, { method: 'POST' })).status, 405);
		assert.equal(pilot.server.address().address, '127.0.0.1');
	} finally {
		pilot.server.closeAllConnections();
		await new Promise(resolve => pilot.server.close(resolve));
	}
});

test('restore is exact, repeatable, and never overwrites the newly installed 1.0.19 metadata', async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'arni-pilot-test-'));
	try {
		const original = '{ "commit": "old", "updateUrl": "https://api.arnion.ru" }\r\n';
		const patched = '{ "commit": "old", "updateUrl": "http://127.0.0.1:1234/test" }\n';
		const productFile = path.join(directory, 'product.json');
		const backupFile = path.join(directory, 'backup.json');
		await fs.writeFile(backupFile, original);
		await fs.writeFile(productFile, patched);
		const state = { productFile, backupFile, originalHash: hash(original), patchedHash: hash(patched) };
		assert.equal(await restoreProduct(state), 'restored');
		assert.equal(await fs.readFile(productFile, 'utf8'), original);
		assert.equal(await restoreProduct(state), 'already-restored');
		const latest = JSON.stringify({ commit: newCommit, updateUrl: 'https://api.arnion.ru' });
		await fs.writeFile(productFile, latest);
		assert.equal(await restoreProduct(state), 'updated-to-1.0.19');
		assert.equal(await fs.readFile(productFile, 'utf8'), latest);
		await fs.writeFile(productFile, '{"updateUrl":"someone-else"}');
		await assert.rejects(restoreProduct(state), /refusing to overwrite/);
		await fs.writeFile(productFile, patched);
		await fs.writeFile(backupFile, 'modified');
		await assert.rejects(restoreProduct(state), /Backup was changed/);
	} finally {
		await fs.rm(directory, { recursive: true });
	}
});

test('an unrelated installer is refused before any app metadata is changed', async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'arni-pilot-test-'));
	try {
		const installer = path.join(directory, 'wrong.exe');
		await fs.writeFile(installer, 'not-the-release');
		await assert.rejects(verifyInstaller(installer), /Unexpected installer size/);
	} finally {
		await fs.rm(directory, { recursive: true });
	}
});
