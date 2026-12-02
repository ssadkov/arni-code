/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';

/**
 * Gates the entire Automations feature: sidebar entry, editor section,
 * session composer option, and scheduled execution. Enabled by default, including stable Arni builds.
 */
export const CHAT_AUTOMATIONS_ENABLED_SETTING = 'chat.automations.enabled';

/** Per-run timeout in minutes. Hung runs are ended so they cannot block later occurrences. */
export const CHAT_AUTOMATIONS_RUN_TIMEOUT_MINUTES_SETTING = 'chat.automations.runTimeoutMinutes';

/** Default for {@link CHAT_AUTOMATIONS_RUN_TIMEOUT_MINUTES_SETTING}. */
export const DEFAULT_AUTOMATIONS_RUN_TIMEOUT_MINUTES = 30;

/**
 * When enabled on Windows, closing the last window hides Arni to the tray so
 * scheduled automations and Agent Host keep running. Quit fully from the tray menu.
 */
export const CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING = 'chat.automations.keepRunningInBackground';

/** Context key mirroring {@link CHAT_AUTOMATIONS_ENABLED_SETTING}, for `when` clauses on menus/commands. */
export const ChatAutomationsEnabledContext = new RawContextKey<boolean>('chatAutomationsEnabled', false, {
	type: 'boolean',
	description: 'True when the chat Automations feature is enabled via the chat.automations.enabled setting.',
});
