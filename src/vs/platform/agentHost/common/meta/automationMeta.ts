/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AGENT_HOST_AUTOMATION_CATALOG_MIGRATED_META_KEY, AGENT_HOST_LEGACY_AUTOMATION_IMPORT_META_KEY, AGENT_HOST_LEGACY_AUTOMATION_IMPORT_PENDING_META_KEY } from '../automationMigration.js';

interface IHasAutomationMeta {
	readonly _meta?: Record<string, unknown>;
}

/** Session `_meta` key pointing at the owning Automation resource. */
export const SESSION_META_AUTOMATION_KEY = 'automation';

/** Session `_meta` key pointing at the Automation run resource. */
export const SESSION_META_AUTOMATION_RUN_KEY = 'automationRun';

/** Automation definition `_meta` key for Arni result delivery channel. */
export const AUTOMATION_META_DELIVERY_KEY = 'arni.delivery';

export type AutomationDeliveryChannel = 'telegram' | 'arni';

/** Reads a validated Arni delivery channel from Automation definition `_meta`. */
export function readAutomationDelivery(source: IHasAutomationMeta | undefined): AutomationDeliveryChannel | undefined {
	if (!source) {
		return undefined;
	}
	const value = readAutomationMetaSlot(source, AUTOMATION_META_DELIVERY_KEY);
	return value === 'telegram' || value === 'arni' ? value : undefined;
}

/** Whether the Automation catalogue records durable legacy migration completion. */
export function isAgentHostAutomationCatalogMigrated(source: IHasAutomationMeta): boolean {
	return readAutomationMetaSlot(source, AGENT_HOST_AUTOMATION_CATALOG_MIGRATED_META_KEY) === true;
}

/** Whether an Automation definition was imported from VS Code's legacy store. */
export function isAgentHostLegacyAutomationImport(source: IHasAutomationMeta | undefined): boolean {
	return source !== undefined && readAutomationMetaSlot(source, AGENT_HOST_LEGACY_AUTOMATION_IMPORT_META_KEY) === true;
}

/**
 * Whether a legacy-imported Automation definition is still waiting for its
 * originating legacy source row to be durably removed. Pending items must not
 * be granted host `Run` (or `Remove`) authority because the browser-side
 * legacy scheduler still owns the row until the removal succeeds.
 */
export function isAgentHostLegacyAutomationImportPending(source: IHasAutomationMeta | undefined): boolean {
	return source !== undefined && readAutomationMetaSlot(source, AGENT_HOST_LEGACY_AUTOMATION_IMPORT_PENDING_META_KEY) === true;
}

/** Whether a session was created for an Automation run. */
export function isAgentHostAutomationSession(source: IHasAutomationMeta | undefined): boolean {
	if (!source) {
		return false;
	}
	return typeof readAutomationMetaSlot(source, SESSION_META_AUTOMATION_KEY) === 'string'
		|| typeof readAutomationMetaSlot(source, SESSION_META_AUTOMATION_RUN_KEY) === 'string';
}

/** Copies Automation session linkage from create-config `_meta` into session summary `_meta`. */
export function withSessionAutomationMeta(meta: Record<string, unknown> | undefined, source: IHasAutomationMeta | undefined): Record<string, unknown> | undefined {
	const automation = source ? readAutomationMetaSlot(source, SESSION_META_AUTOMATION_KEY) : undefined;
	const automationRun = source ? readAutomationMetaSlot(source, SESSION_META_AUTOMATION_RUN_KEY) : undefined;
	if (typeof automation !== 'string' && typeof automationRun !== 'string') {
		return meta;
	}
	const next = { ...(meta ?? {}) };
	if (typeof automation === 'string') {
		next[SESSION_META_AUTOMATION_KEY] = automation;
	}
	if (typeof automationRun === 'string') {
		next[SESSION_META_AUTOMATION_RUN_KEY] = automationRun;
	}
	return next;
}

function readAutomationMetaSlot(source: IHasAutomationMeta, key: string): unknown {
	// eslint-disable-next-line local/code-no-untyped-meta-access -- sanctioned reader for validated Automation metadata slots.
	return source._meta?.[key];
}
