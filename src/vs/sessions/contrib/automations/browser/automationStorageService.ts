/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../workbench/services/storage/browser/storageService.js';
import { IAutomationAccountScopeService } from '../common/automationAccountScopeService.js';
import { IAutomationStorageCompareAndSwapResult, IAutomationStorageService } from '../common/automationStorageService.js';

/**
 * Uses an IndexedDB transaction so automation writes remain atomic across browser tabs.
 * Ledger keys are remapped to the signed-in Arni account when account scope is available.
 */
export class BrowserAutomationStorageService implements IAutomationStorageService {

	declare readonly _serviceBrand: undefined;

	private readonly storageService: BrowserStorageService;

	constructor(
		@IStorageService storageService: IStorageService,
		@IAutomationAccountScopeService private readonly accountScope: IAutomationAccountScopeService,
	) {
		if (!(storageService instanceof BrowserStorageService)) {
			throw new Error('Browser automation storage requires BrowserStorageService.');
		}
		this.storageService = storageService;
	}

	async read(key: string): Promise<string | undefined> {
		const resolved = this.accountScope.resolveStorageKey(key);
		if (resolved === undefined) {
			return undefined;
		}
		return this.readPhysical(resolved);
	}

	async compareAndSwap(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		const resolved = this.accountScope.resolveStorageKey(key);
		if (resolved === undefined) {
			return { swapped: false, currentValue: undefined };
		}
		return this.compareAndSwapPhysical(resolved, expectedValue, newValue);
	}

	async readPhysical(key: string): Promise<string | undefined> {
		return this.storageService.getApplicationStorageValue(key);
	}

	async compareAndSwapPhysical(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		return this.storageService.compareAndSwapApplicationStorage(key, expectedValue, newValue);
	}
}
