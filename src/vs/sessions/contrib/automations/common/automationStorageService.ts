/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/** Legacy unscoped ledger key. Migrated once to the first signed-in Arni account. */
export const AUTOMATION_STORAGE_KEY = 'chat.automations.ledger';

export function providerAutomationStorageKey(providerId: string): string {
	return `chat.automations.provider.${encodeURIComponent(providerId)}.ledger`;
}

/** Account-scoped ledger key. `accountDigest` is a hex SHA-256 of the stable Arni account key. */
export function accountAutomationStorageKey(accountDigest: string): string {
	return `chat.automations.account.${accountDigest}.ledger`;
}

export function accountProviderAutomationStorageKey(accountDigest: string, providerId: string): string {
	return `chat.automations.account.${accountDigest}.provider.${encodeURIComponent(providerId)}.ledger`;
}

/** Digests a stable account key the same way personal-card storage does. */
export async function digestAutomationAccountKey(accountKey: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(accountKey));
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface IAutomationStorageCompareAndSwapResult {
	readonly swapped: boolean;
	readonly currentValue: string | undefined;
}

export const IAutomationStorageService = createDecorator<IAutomationStorageService>('automationStorageService');

/**
 * Provides authoritative reads and atomic writes for the shared automation ledger.
 */
export interface IAutomationStorageService {
	readonly _serviceBrand: undefined;

	read(key: string): Promise<string | undefined>;
	compareAndSwap(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult>;
	/**
	 * Bypass account remapping. Used only for one-time legacy ledger migration
	 * onto the first signed-in Arni account.
	 */
	readPhysical(key: string): Promise<string | undefined>;
	compareAndSwapPhysical(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult>;
}
