/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IAutomationAccountScopeService = createDecorator<IAutomationAccountScopeService>('automationAccountScopeService');

export interface IAutomationAccountScopeService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeAccountDigest: Event<string | undefined>;
	readonly accountDigest: string | undefined;
	/** Account-scoped ledger key, or `undefined` when signed out. */
	activeLedgerKey(): string | undefined;
	/** Remaps the legacy unscoped key to the active account ledger when signed in. */
	resolveStorageKey(key: string): string | undefined;
}
