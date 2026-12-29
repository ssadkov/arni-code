/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { IFetcherService } from '../../../platform/networking/common/fetcherService';

export const ARNI_CHOOSE_IMAGE_KIND_COMMAND = 'arni.chooseImageKind';

export interface ArniImageAuth { apiBase: string; token: string }

/** One kind of picture the Arni API offers this account; the server writes the texts and prices. */
export interface ArniImageKind { id: string; title: string; description: string; price: string; costMicros: number; model: string; quality?: string }

/**
 * The picked kind of pictures. Kept in a file next to this extension's global storage, because the agent
 * window makes pictures in another process (`imageKindChoice.ts` in the agent host) and has to see the same choice.
 */
export class ArniImageKinds {
	private _memory: string | undefined;
	private _asking: Promise<ArniImageKind | undefined> | undefined;

	constructor(private readonly fetcher: IFetcherService, private readonly file: string | undefined) { }

	/** The saved kind, or the user's answer when nothing usable is saved. `undefined` means the user closed the list. */
	async resolve(auth: ArniImageAuth): Promise<ArniImageKind | undefined> {
		const kinds = await this.list(auth);
		const saved = await this.read();
		return kinds.find(kind => kind.id === saved) ?? this.ask(kinds, saved !== undefined);
	}

	/** Shows the list even when a kind is saved. */
	async change(auth: ArniImageAuth): Promise<ArniImageKind | undefined> {
		return this.ask(await this.list(auth), false, await this.read());
	}

	private async list(auth: ArniImageAuth): Promise<ArniImageKind[]> {
		const response = await this.fetcher.fetch(`${auth.apiBase}/images/generations`, { method: 'GET', headers: { Authorization: `Bearer ${auth.token}`, 'X-Arni-Client': 'arni-code' }, callSite: 'arni-image-kinds' });
		const body = response.ok ? await response.json().catch(() => undefined) as { choices?: unknown } | undefined : undefined;
		if (!Array.isArray(body?.choices)) { throw new Error(vscode.l10n.t('Не удалось загрузить виды картинок. Ничего не создано и не списано, попробуйте позже.')); }
		const kinds = body.choices.filter((kind): kind is ArniImageKind => !!kind
			&& ['id', 'title', 'description', 'price', 'model'].every(key => typeof kind[key] === 'string' && kind[key])
			&& typeof kind.costMicros === 'number' && (kind.quality === undefined || typeof kind.quality === 'string'));
		if (!kinds.length) { throw new Error(vscode.l10n.t('Создание картинок недоступно для этого аккаунта.')); }
		return kinds;
	}

	/** Several pictures requested at once share one question. */
	private ask(kinds: ArniImageKind[], unavailable: boolean, current?: string): Promise<ArniImageKind | undefined> {
		return this._asking ??= this.pick(kinds, unavailable, current).finally(() => { this._asking = undefined; });
	}

	private async pick(kinds: ArniImageKind[], unavailable: boolean, current: string | undefined): Promise<ArniImageKind | undefined> {
		const picked = await vscode.window.showQuickPick(kinds.map(kind => ({
			label: kind.title, detail: kind.description,
			description: kind.id === current ? vscode.l10n.t('{0} · выбрано сейчас', kind.price) : kind.price, imageKind: kind,
		})), {
			title: vscode.l10n.t('Какие картинки делать?'),
			placeHolder: unavailable
				? vscode.l10n.t('Прежний вид сейчас недоступен. Выберите другой, он запомнится')
				: vscode.l10n.t('Выбор запомнится. Изменить его можно командой «Arni: Вид картинок»'),
			ignoreFocusOut: true,
		});
		if (picked) { await this.write(picked.imageKind.id); }
		return picked?.imageKind;
	}

	private async read(): Promise<string | undefined> {
		if (!this.file) { return this._memory; }
		try {
			const value = JSON.parse(await fs.readFile(this.file, 'utf8')) as { kind?: unknown } | null;
			return typeof value?.kind === 'string' ? value.kind : undefined;
		} catch {
			return this._memory;
		}
	}

	private async write(id: string): Promise<void> {
		this._memory = id;
		if (!this.file) { return; }
		try {
			await fs.mkdir(path.dirname(this.file), { recursive: true });
			await fs.writeFile(this.file, `${JSON.stringify({ kind: id })}\n`, 'utf8');
		} catch { /* The picture matters more than remembering the choice. */ }
	}
}
