/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { localize } from '../../../../nls.js';
import { dirname, isAbsolute, relative, resolve, sep } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ImageServerToolName } from '../../common/serverToolNames.js';
import type { IAgentServerToolDefinition } from '../../common/agentServerTools.js';
import type { ToolDefinition } from '../../common/state/sessionState.js';
import { getEffectiveWorkingDirectory } from '../agentConfigurationService.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolDisplay, IServerToolGroup } from './agentServerToolHost.js';
import { askImageKind, type IImageKind, type IImageKindStore } from './imageKindChoice.js';

const maxPromptLength = 10_000;
const defaultAspectRatio = '16:9';
const aspectRatios = ['16:9', '1:1', '21:9', '2:3', '3:2', '4:5', '5:4', '9:16', '9:21'] as const;

export interface IImageRequest {
	readonly prompt: string;
	readonly path: string;
	readonly aspectRatio: string;
}

export interface IGeneratedImage {
	readonly bytes: Uint8Array;
	readonly costMicros: number | null;
}

/** Host service that generates one image through the shared Arni API. */
export interface IImageServerToolAccessor {
	readonly isEnabled: () => boolean;
	/**
	 * `requestKey` makes a retried call return the already paid image instead of charging again.
	 * `chatId` puts the charge on the chat's spend, next to its model requests.
	 */
	readonly generate: (request: IImageRequest, kind: IImageKind, requestKey: string, chatId?: string) => Promise<IGeneratedImage>;
	/** Kinds of pictures this account can make right now, with prices. */
	readonly listKinds: () => Promise<readonly IImageKind[]>;
	readonly kindStore: IImageKindStore;
}

const generateImageInputSchema: ToolDefinition['inputSchema'] = {
	type: 'object',
	properties: {
		prompt: { type: 'string', description: 'Detailed image description in English. Text that must appear in the picture stays in its own language, in quotes.' },
		path: { type: 'string', description: 'Relative path of the new PNG inside the working directory, for example images/cat.png. An existing file is never overwritten.' },
		aspect_ratio: { type: 'string', enum: [...aspectRatios], description: `Aspect ratio. Take it from the request: 16:9 for a banner or slide, 9:16 for a story or phone screen, 4:5 for a feed post, 1:1 for an avatar or icon. Proportions written only in the prompt do not change the picture. Defaults to ${defaultAspectRatio}.` },
	},
	required: ['prompt', 'path'],
};

export const imageServerToolDefinitions: IAgentServerToolDefinition[] = [
	{
		name: ImageServerToolName.GenerateImage,
		title: 'Generate Image',
		description: 'Generate one PNG image and save it in the working directory. The user picks the kind and price of pictures in a dialog the first time, and that choice is reused later; never choose or promise a kind yourself. Each call can be charged to the user\'s API budget, so call it once per image the user asked for and do not retry a failed call with the same arguments. If the tool reports a sign-in, budget or availability problem, tell the user and stop instead of drawing the picture with code. Draw diagrams and charts with code instead of this tool.',
		inputSchema: generateImageInputSchema,
		annotations: { readOnlyHint: false },
		enabledForEphemeralSessions: false,
	},
	{
		name: ImageServerToolName.ChooseImageKind,
		title: 'Choose Picture Kind',
		description: 'Show the user the kinds of generated pictures with prices and save the one they pick for the next pictures. Generates and charges nothing. Call it only when the user asks to see or change the kind, quality or price of pictures.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { readOnlyHint: false },
		enabledForEphemeralSessions: false,
	},
];

const kindNotChosen = 'The user did not choose a kind of picture. Nothing was generated or charged. Do not call the tool again until the user asks.';

export function createImageServerToolGroup(accessor?: IImageServerToolAccessor): IServerToolGroup {
	// Several pictures requested at once must not open several questions.
	const asking = new Map<string, Promise<IImageKind | undefined>>();

	async function resolveKind(images: IImageServerToolAccessor, stateManager: AgentHostStateManager, chatUri: string, change: boolean): Promise<IImageKind> {
		const kinds = await images.listKinds();
		if (!kinds.length) {
			throw new Error('Image generation is not available for this account.');
		}
		const open = asking.get(chatUri);
		const saved = open || change ? undefined : await images.kindStore.read();
		const known = kinds.find(kind => kind.id === saved);
		if (known) {
			return known;
		}
		let question = asking.get(chatUri);
		if (!question) {
			question = askImageKind(stateManager, chatUri, kinds, change ? 'change' : saved ? 'unavailable' : 'first')
				.then(async kind => {
					if (kind) {
						await images.kindStore.write(kind.id);
					}
					return kind;
				})
				.finally(() => asking.delete(chatUri));
			asking.set(chatUri, question);
		}
		const kind = await question;
		if (!kind) {
			throw new Error(kindNotChosen);
		}
		return kind;
	}

	return {
		definitions: imageServerToolDefinitions,
		isEnabled(toolName: string): boolean {
			return (toolName === ImageServerToolName.GenerateImage || toolName === ImageServerToolName.ChooseImageKind) && accessor?.isEnabled() === true;
		},
		isEnabledForSession(): boolean {
			return true;
		},
		getDisplay(toolName, args, result): IServerToolDisplay | undefined {
			if (toolName === ImageServerToolName.ChooseImageKind) {
				return {
					displayName: localize('agentHost.image.kindDisplayName', "Choose Picture Kind"),
					invocationMessage: localize('agentHost.image.kindInvocation', "Choosing the kind of pictures"),
					pastTenseMessage: localize('agentHost.image.kindPastTense', "Chose the kind of pictures"),
				};
			}
			if (toolName !== ImageServerToolName.GenerateImage) {
				return undefined;
			}
			const path = (args as { path?: unknown } | undefined)?.path;
			const label = typeof path === 'string' && path.trim() ? path.trim() : undefined;
			const target = label ? ` ${label}` : '';
			// A link to the saved file, so the user opens the image from the step instead of searching the tree.
			const file = result?.success !== false ? readSavedFile(result?.text) : undefined;
			return {
				displayName: localize('agentHost.image.displayName', "Generate Image"),
				invocationMessage: localize('agentHost.image.invocation', "Generating image{0}", target),
				pastTenseMessage: file
					? { markdown: localize('agentHost.image.pastTenseLink', "Generated image [{0}]({1})", escapeLinkText(label ?? file.path), file.toString()) }
					: localize('agentHost.image.pastTense', "Generated image{0}", target),
			};
		},
		async execute(stateManager, context, toolName, rawArgs): Promise<string> {
			if (toolName !== ImageServerToolName.GenerateImage && toolName !== ImageServerToolName.ChooseImageKind) {
				throw new Error(`Unknown image tool: ${toolName}`);
			}
			if (!accessor || !accessor.isEnabled()) {
				throw new Error('Image generation is unavailable.');
			}
			if (toolName === ImageServerToolName.ChooseImageKind) {
				const kind = await resolveKind(accessor, stateManager, context.chatUri, true);
				return `Saved for the next pictures: ${kind.title} (${kind.price}).`;
			}
			const request = parseImageRequest(rawArgs);
			const workingDirectory = getEffectiveWorkingDirectory(stateManager, context.sessionUri);
			if (!workingDirectory) {
				throw new Error('Open a project folder before generating an image.');
			}
			const root = URI.parse(workingDirectory).fsPath;
			const target = await imageTarget(root, request.path);
			const kind = await resolveKind(accessor, stateManager, context.chatUri, false);
			const image = await accessor.generate(request, kind, imageRequestKey(root, request, kind), context.providerSessionId);
			// Once paid, save even if the turn was cancelled meanwhile; re-check the path first.
			await fs.mkdir(dirname(await imageTarget(root, request.path)), { recursive: true });
			await fs.writeFile(target, image.bytes, { flag: 'wx' });
			return formatImageResult(request, kind, image, target);
		},
	};
}

export function parseImageRequest(rawArgs: unknown): IImageRequest {
	const args = (rawArgs ?? {}) as { prompt?: unknown; path?: unknown; aspect_ratio?: unknown };
	if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > maxPromptLength) {
		throw new Error(`Invalid generate_image input: prompt must be a non-empty string of at most ${maxPromptLength} characters.`);
	}
	if (typeof args.path !== 'string' || !args.path.trim().toLowerCase().endsWith('.png')) {
		throw new Error('Invalid generate_image input: path must be a relative path ending in .png.');
	}
	const aspectRatio = args.aspect_ratio ?? defaultAspectRatio;
	if (typeof aspectRatio !== 'string' || !(aspectRatios as readonly string[]).includes(aspectRatio)) {
		throw new Error(`Invalid generate_image input: aspect_ratio must be one of ${aspectRatios.join(', ')}.`);
	}
	return { prompt: args.prompt.trim(), path: args.path.trim(), aspectRatio };
}

/** The same request in the same project reuses the paid result instead of charging again. */
export function imageRequestKey(root: string, request: IImageRequest, kind: Pick<IImageKind, 'model' | 'quality'>): string {
	return createHash('sha256').update(JSON.stringify([root, request.path, request.prompt, kind.model, kind.quality ?? null, request.aspectRatio])).digest('hex');
}

/** Resolves a new PNG path that stays inside {@link root}, following existing links, and refuses to overwrite. */
export async function imageTarget(root: string, path: string): Promise<string> {
	if (isAbsolute(path)) {
		throw new Error('Choose a relative PNG path inside the project.');
	}
	const realRoot = await fs.realpath(root);
	const contained = (value: string) => {
		const rel = relative(realRoot, value);
		return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
	};
	const target = resolve(realRoot, path);
	if (!contained(target) || target === realRoot) {
		throw new Error('The image must stay inside the project.');
	}
	// Check the nearest existing ancestor, so a junction or symlink cannot lead outside the project.
	let ancestor = dirname(target);
	while (true) {
		try {
			if (!contained(await fs.realpath(ancestor))) {
				throw new Error('The output folder points outside the project.');
			}
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				throw error;
			}
			ancestor = dirname(ancestor);
		}
	}
	try {
		await fs.lstat(target);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return target;
		}
		throw error;
	}
	throw new Error(`${path} already exists. Choose a new file name.`);
}

const savedFilePrefix = 'File: ';

export function formatImageResult(request: IImageRequest, kind: IImageKind, image: IGeneratedImage, file: string): string {
	const charged = kind.costMicros === 0 ? 'Free for the user.' : `Charged about $${((image.costMicros ?? kind.costMicros) / 1_000_000).toFixed(2)} to the user's API budget.`;
	return `Saved ${request.path} (${request.aspectRatio}, ${kind.title}). ${charged}\n${savedFilePrefix}${URI.file(file).toString()}`;
}

/** The saved image's file URI from a tool result, if the result came from {@link formatImageResult}. */
function readSavedFile(text: string | undefined): URI | undefined {
	const line = text?.split('\n').find(value => value.startsWith(savedFilePrefix));
	if (!line) {
		return undefined;
	}
	const uri = URI.parse(line.slice(savedFilePrefix.length).trim());
	return uri.scheme === 'file' ? uri : undefined;
}

function escapeLinkText(value: string): string {
	return value.replace(/[\\[\]]/g, match => `\\${match}`);
}
