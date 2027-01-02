/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { PolicyCategory } from '../../../../../../base/common/policy.js';
import * as nls from '../../../../../../nls.js';
import { AgentHostCustomTerminalToolEnabledSettingId } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { managedSettingsDisabledValue } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { Registry } from '../../../../../../platform/registry/common/platform.js';

// Kept apart from `chat.shared.contribution.ts` so that tests can check the registered default without
// loading every chat contribution. Unit tests share one process, and the actions registered there
// collide with the ones that other tests register themselves.
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chatSidebar',
	title: nls.localize('interactiveSessionConfigurationTitle', "Chat"),
	type: 'object',
	properties: {
		[AgentHostCustomTerminalToolEnabledSettingId]: {
			type: 'boolean',
			description: nls.localize('chat.agentHost.customTerminalTool.enabled', "When enabled, Copilot SDK sessions use the Agent Host terminal tool override instead of the SDK's default terminal behavior."),
			default: true,
			tags: ['experimental', 'advanced'],
			policy: {
				name: 'ChatAgentHostCustomTerminalTool',
				category: PolicyCategory.InteractiveSession,
				minimumVersion: '1.137',
				value: managedSettingsDisabledValue,
				localization: {
					description: {
						key: 'chat.agentHost.customTerminalTool.enabled.policy',
						value: nls.localize('chat.agentHost.customTerminalTool.enabled.policy', "Enable the Agent Host custom terminal tool override for Copilot SDK sessions."),
					}
				}
			},
		},
	}
});
