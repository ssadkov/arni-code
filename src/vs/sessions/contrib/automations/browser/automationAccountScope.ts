/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ARNI_PRODUCT_AUTH_PROVIDERS } from '../../../../workbench/services/authentication/common/arniProductAuth.js';
import { IAuthenticationService } from '../../../../workbench/services/authentication/common/authentication.js';
import { IAutomationAccountScopeService } from '../common/automationAccountScopeService.js';
import { accountAutomationStorageKey, accountProviderAutomationStorageKey, AUTOMATION_STORAGE_KEY, digestAutomationAccountKey, IAutomationStorageService } from '../common/automationStorageService.js';

/**
 * Resolves the active Arni account digest for automation ledger scoping and
 * migrates the legacy unscoped ledger once to the first account that opens it.
 */
export class AutomationAccountScopeService extends Disposable implements IAutomationAccountScopeService, IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.automationAccountScope';
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeAccountDigest = this._register(new Emitter<string | undefined>());
	readonly onDidChangeAccountDigest: Event<string | undefined> = this._onDidChangeAccountDigest.event;

	private _accountDigest: string | undefined;

	constructor(
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(authenticationService.onDidChangeSessions(() => {
			void this.refresh();
		}));
		void this.refresh();
	}

	get accountDigest(): string | undefined {
		return this._accountDigest;
	}

	activeLedgerKey(): string | undefined {
		return this._accountDigest ? accountAutomationStorageKey(this._accountDigest) : undefined;
	}

	resolveStorageKey(key: string): string | undefined {
		if (!this._accountDigest) {
			if (key === AUTOMATION_STORAGE_KEY || key.startsWith('chat.automations.provider.')) {
				return undefined;
			}
			return key;
		}
		if (key === AUTOMATION_STORAGE_KEY) {
			return accountAutomationStorageKey(this._accountDigest);
		}
		const providerPrefix = 'chat.automations.provider.';
		if (key.startsWith(providerPrefix) && key.endsWith('.ledger')) {
			const encoded = key.slice(providerPrefix.length, -'.ledger'.length);
			try {
				return accountProviderAutomationStorageKey(this._accountDigest, decodeURIComponent(encoded));
			} catch {
				return accountProviderAutomationStorageKey(this._accountDigest, encoded);
			}
		}
		return key;
	}

	private async refresh(): Promise<void> {
		const next = await this.resolveAccountDigest();
		if (next === this._accountDigest) {
			return;
		}
		this._accountDigest = next;
		if (next) {
			try {
				await this.migrateLegacyLedger(next);
			} catch (error) {
				this.logService.warn('[Automations] Failed to migrate the legacy automation ledger.', error);
			}
		}
		this._onDidChangeAccountDigest.fire(next);
	}

	private async resolveAccountDigest(): Promise<string | undefined> {
		for (const provider of ARNI_PRODUCT_AUTH_PROVIDERS) {
			try {
				const session = (await this.authenticationService.getSessions(provider.id))[0];
				if (session?.account?.id) {
					return digestAutomationAccountKey(JSON.stringify([provider.id, session.account.id]));
				}
			} catch {
				continue;
			}
		}
		return undefined;
	}

	private async migrateLegacyLedger(accountDigest: string): Promise<void> {
		// Lazily resolve storage to avoid a constructor-time DI cycle with remapping.
		const automationStorage = this.instantiationService.invokeFunction(accessor => accessor.get(IAutomationStorageService));
		const accountKey = accountAutomationStorageKey(accountDigest);
		const existing = await automationStorage.readPhysical(accountKey);
		if (existing !== undefined && existing !== '') {
			return;
		}
		const legacy = await automationStorage.readPhysical(AUTOMATION_STORAGE_KEY);
		if (!legacy) {
			return;
		}
		const moved = await automationStorage.compareAndSwapPhysical(accountKey, existing, legacy);
		if (!moved.swapped) {
			return;
		}
		// Clear legacy so only the first account receives it (CAS against the value we moved).
		await automationStorage.compareAndSwapPhysical(AUTOMATION_STORAGE_KEY, legacy, '');
		this.logService.info(localize('automations.accountMigrated', "Moved the shared automations list to the signed-in Arni account."));
	}
}

registerSingleton(IAutomationAccountScopeService, AutomationAccountScopeService, InstantiationType.Eager);
registerWorkbenchContribution2(AutomationAccountScopeService.ID, AutomationAccountScopeService, WorkbenchPhase.Eventually);
