/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { AutomationService } from '../../browser/automationService.js';
import { IAutomationAccountScopeService } from '../../common/automationAccountScopeService.js';
import { IAutomationStorageCompareAndSwapResult, IAutomationStorageService } from '../../common/automationStorageService.js';

export class TestAutomationStorageService implements IAutomationStorageService {

	declare readonly _serviceBrand: undefined;

	constructor(
		private readonly storageService: IStorageService,
	) { }

	async read(key: string): Promise<string | undefined> {
		return this.readPhysical(key);
	}

	async compareAndSwap(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		return this.compareAndSwapPhysical(key, expectedValue, newValue);
	}

	async readPhysical(key: string): Promise<string | undefined> {
		return this.storageService.get(key, StorageScope.APPLICATION);
	}

	async compareAndSwapPhysical(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		const currentValue = this.storageService.get(key, StorageScope.APPLICATION);
		if (currentValue !== expectedValue) {
			return { swapped: false, currentValue };
		}
		this.storageService.store(key, newValue, StorageScope.APPLICATION, StorageTarget.MACHINE);
		return { swapped: true, currentValue: newValue };
	}
}

export class TestAutomationAccountScopeService implements IAutomationAccountScopeService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChangeAccountDigest: Event<string | undefined> = new Emitter<string | undefined>().event;
	readonly accountDigest = 'test-account';
	activeLedgerKey(): string | undefined { return undefined; }
	resolveStorageKey(key: string): string | undefined { return key; }
}

export function createAutomationService(storageService: IStorageService, logService: ILogService, telemetryService: ITelemetryService): AutomationService {
	return new AutomationService(storageService, logService, telemetryService, new TestAutomationStorageService(storageService), new TestAutomationAccountScopeService());
}
