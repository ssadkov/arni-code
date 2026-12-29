/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'fs';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { dirname } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatInputRequestPurpose, withChatInputRequestPurpose } from '../../common/meta/agentChatInputRequestMeta.js';
import { ActionType } from '../../common/state/protocol/common/actions.js';
import { ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, type ChatInputRequest } from '../../common/state/protocol/state.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';

/**
 * One kind of picture the Arni API offers this account, with texts and prices written by the server.
 * The extension tool `arni_generate_image` reads the same list and the same saved choice.
 */
export interface IImageKind {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	/** What to show before the call: a price, or what is left of a free offer. */
	readonly price: string;
	readonly costMicros: number;
	readonly model: string;
	readonly quality?: string;
}

/** Remembers the picked kind between chats and restarts. */
export interface IImageKindStore {
	read(): Promise<string | undefined>;
	write(id: string): Promise<void>;
}

/** File name in the user's global storage folder, shared with the ArniCode extension. */
export const IMAGE_KIND_FILE = 'arni-image-kind.json';

/** Without a file the choice lives until the process ends. */
export function createImageKindStore(file: string | undefined): IImageKindStore {
	let memory: string | undefined;
	return {
		async read() {
			if (!file) {
				return memory;
			}
			try {
				const value = JSON.parse(await fs.readFile(file, 'utf8')) as { kind?: unknown } | null;
				return typeof value?.kind === 'string' ? value.kind : undefined;
			} catch {
				// Missing or damaged: ask again, unless this process already has an answer it could not save.
				return memory;
			}
		},
		async write(id) {
			memory = id;
			if (file) {
				try {
					await fs.mkdir(dirname(file), { recursive: true });
					await fs.writeFile(file, `${JSON.stringify({ kind: id })}\n`, 'utf8');
				} catch {
					// The picture the user asked for matters more than remembering the choice.
				}
			}
		},
	};
}

/** Reads the `choices` list of `GET /api/images/generations`; entries this build cannot use are left out. */
export function parseImageKinds(value: unknown): readonly IImageKind[] | undefined {
	const choices = (value as { choices?: unknown } | null)?.choices;
	if (!Array.isArray(choices)) {
		return undefined;
	}
	return choices.filter((choice): choice is IImageKind => !!choice
		&& ['id', 'title', 'description', 'price', 'model'].every(key => typeof choice[key] === 'string' && choice[key])
		&& typeof choice.costMicros === 'number'
		&& (choice.quality === undefined || typeof choice.quality === 'string'));
}

/** The question card shows the text before the first " - " as the title and the rest as its explanation. */
function optionLabel(kind: IImageKind): string {
	return `${kind.title} - ${kind.price}. ${kind.description}`;
}

export type ImageKindQuestionReason = 'first' | 'unavailable' | 'change';

/**
 * Shows the kinds in the chat and waits for a click. Resolves to `undefined` when the user closes the
 * question or stops the turn, so nothing is ever picked on their behalf.
 */
export function askImageKind(stateManager: AgentHostStateManager, chatUri: string, kinds: readonly IImageKind[], reason: ImageKindQuestionReason): Promise<IImageKind | undefined> {
	const requestId = generateUuid();
	const questionId = generateUuid();
	const explanation = localize('agentHost.image.kindExplanation', "Выбор запомнится для следующих картинок. Чтобы изменить его, напишите в чате «смени вид картинок».");
	const request: ChatInputRequest = {
		id: requestId,
		questions: [{
			kind: ChatInputQuestionKind.SingleSelect,
			id: questionId,
			title: localize('agentHost.image.kindTitle', "Какие картинки делать?"),
			message: reason === 'unavailable'
				? localize('agentHost.image.kindUnavailable', "Вид, который вы выбирали раньше, сейчас недоступен. {0}", explanation)
				: explanation,
			required: true,
			allowFreeformInput: false,
			options: kinds.map(kind => ({ id: kind.id, label: optionLabel(kind) })),
		}],
	};
	return new Promise(resolve => {
		const store = new DisposableStore();
		const finish = (kind: IImageKind | undefined) => {
			store.dispose();
			resolve(kind);
		};
		store.add(stateManager.onDidEmitEnvelope(envelope => {
			if (envelope.channel !== chatUri || envelope.rejectionReason) {
				return;
			}
			const action = envelope.action;
			if (action.type === ActionType.ChatInputCompleted && action.requestId === requestId) {
				const answer = action.response === ChatInputResponseKind.Accept ? action.answers?.[questionId] : undefined;
				const picked = answer && answer.state !== ChatInputAnswerState.Skipped && answer.value.kind === ChatInputAnswerValueKind.Selected ? answer.value.value : undefined;
				finish(kinds.find(kind => kind.id === picked));
			} else if (action.type === ActionType.ChatTurnCancelled || action.type === ActionType.ChatTurnComplete || action.type === ActionType.ChatError) {
				finish(undefined);
			}
		}));
		stateManager.dispatchServerAction(chatUri, {
			type: ActionType.ChatInputRequested,
			request: withChatInputRequestPurpose(request, ChatInputRequestPurpose.Elicitation),
		});
	});
}
