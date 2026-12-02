/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IBaseSerializableStorageRequest, ISerializableCompareAndSwapRequest, ISerializableCompareAndSwapResult, ISerializableGetValueRequest } from '../../../../platform/storage/common/storageIpc.js';
import { IAutomationAccountScopeService } from '../common/automationAccountScopeService.js';
import { IAutomationStorageCompareAndSwapResult, IAutomationStorageService } from '../common/automationStorageService.js';

const baseRequest: IBaseSerializableStorageRequest = {
	profile: undefined,
	workspace: undefined,
};

class NativeAutomationStorageService implements IAutomationStorageService {

	declare readonly _serviceBrand: undefined;

	private readonly channel: IChannel;

	constructor(
		@IMainProcessService mainProcessService: IMainProcessService,
		@IAutomationAccountScopeService private readonly accountScope: IAutomationAccountScopeService,
	) {
		this.channel = mainProcessService.getChannel('storage');
	}

	read(key: string): Promise<string | undefined> {
		const resolved = this.accountScope.resolveStorageKey(key);
		if (resolved === undefined) {
			return Promise.resolve(undefined);
		}
		return this.readPhysical(resolved);
	}

	compareAndSwap(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		const resolved = this.accountScope.resolveStorageKey(key);
		if (resolved === undefined) {
			return Promise.resolve({ swapped: false, currentValue: undefined });
		}
		return this.compareAndSwapPhysical(resolved, expectedValue, newValue);
	}

	readPhysical(key: string): Promise<string | undefined> {
		const request: ISerializableGetValueRequest = {
			...baseRequest,
			key,
		};
		return this.channel.call('getValue', request);
	}

	compareAndSwapPhysical(key: string, expectedValue: string | undefined, newValue: string): Promise<IAutomationStorageCompareAndSwapResult> {
		const request: ISerializableCompareAndSwapRequest = {
			...baseRequest,
			key,
			expectedValue,
			newValue,
		};
		return this.channel.call<ISerializableCompareAndSwapResult>('compareAndSwap', request);
	}
}

registerSingleton(IAutomationStorageService, NativeAutomationStorageService, InstantiationType.Delayed);
