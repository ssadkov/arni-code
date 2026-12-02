/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableFromPromise } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions as WorkbenchExtensions, IWorkbenchContribution, IWorkbenchContributionsRegistry, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { IAutomationService } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ChatAutomationsEnabledContext, CHAT_AUTOMATIONS_ENABLED_SETTING, CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING, CHAT_AUTOMATIONS_RUN_TIMEOUT_MINUTES_SETTING, DEFAULT_AUTOMATIONS_RUN_TIMEOUT_MINUTES } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { AutomationDialogService } from './automationDialogService.js';
import { AutomationRunner } from './automationRunner.js';
import { AutomationScheduler } from './automationScheduler.js';
import { ProviderAutomationService } from './providerAutomationService.js';
import { BrowserAutomationStorageService } from './automationStorageService.js';
import { AutomationToolsContribution } from './automationTools.js';
import { ArniTelegramService, IArniTelegramService } from './arniTelegramService.js';
import './repeatAutomationAction.js';
import './automationAccountScope.js'; // registers IAutomationAccountScopeService before storage remapping
import { IAutomationStorageService } from '../common/automationStorageService.js';
import { AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY, AGENT_HOST_AUTOMATION_RUN_TIMEOUT_MINUTES_CONFIG_KEY } from '../../../../platform/agentHost/common/automationMigration.js';

const initialProvidersSettled = observableFromPromise(
	Registry.as<IWorkbenchContributionsRegistry>(WorkbenchExtensions.Workbench).whenRestored.then(() => true)
).map(result => result.value === true);

registerSingleton(IAutomationStorageService, BrowserAutomationStorageService, InstantiationType.Delayed);
registerSingleton(IAutomationService, new SyncDescriptor(ProviderAutomationService, [initialProvidersSettled], true));
registerSingleton(IAutomationRunner, AutomationRunner, InstantiationType.Delayed);
registerSingleton(IAutomationDialogService, AutomationDialogService, InstantiationType.Delayed);
registerSingleton(IArniTelegramService, ArniTelegramService, InstantiationType.Delayed);

registerWorkbenchContribution2(AutomationScheduler.ID, AutomationScheduler, WorkbenchPhase.Eventually);
registerWorkbenchContribution2(AutomationToolsContribution.ID, AutomationToolsContribution, WorkbenchPhase.Eventually);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[CHAT_AUTOMATIONS_ENABLED_SETTING]: {
			type: 'boolean',
			// ARNION: stable product.json would otherwise hide Automations and leave the agent host disabled.
			default: true,
			scope: ConfigurationScope.MACHINE,
			tags: ['experimental', 'advanced'],
			// allow-any-unicode-next-line
			description: localize('chat.automations.enabled', "Включает функцию «Автоматизации»: запуск сессий агента по расписанию. Если отключено, пункт «Автоматизации» в боковой панели настроек, раздел «Автоматизации» в редакторе настроек и параметр автоматизации в композере новой сессии скрыты, а запланированные автоматизации не запускаются."),
			included: true,
			experiment: { mode: 'auto' },
			agentHost: { key: AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY },
		},
		[CHAT_AUTOMATIONS_RUN_TIMEOUT_MINUTES_SETTING]: {
			type: 'number',
			default: DEFAULT_AUTOMATIONS_RUN_TIMEOUT_MINUTES,
			minimum: 1,
			scope: ConfigurationScope.MACHINE,
			tags: ['experimental', 'advanced'],
			// allow-any-unicode-next-line
			description: localize('chat.automations.runTimeoutMinutes', "Максимальное число минут, которое может длиться запуск автоматизации, прежде чем он будет завершён. Не даёт одному зависшему запуску навсегда блокировать следующие."),
			included: true,
			agentHost: { key: AGENT_HOST_AUTOMATION_RUN_TIMEOUT_MINUTES_CONFIG_KEY },
		},
		[CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			// allow-any-unicode-next-line
			description: localize('chat.automations.keepRunningInBackground', "Оставлять автоматизации после закрытия окна. В Windows Arni остаётся у часов и продолжает задачи по расписанию. Полный выход — через «Выйти» в меню этого значка."),
			included: true,
		},
	},
});

// Mirrors the setting into a context key for menu `when` clauses.
class ChatAutomationsEnabledContextContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.chatAutomationsEnabledContext';

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const key = ChatAutomationsEnabledContext.bindTo(contextKeyService);
		const update = () => key.set(configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) === true);
		update();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CHAT_AUTOMATIONS_ENABLED_SETTING)) {
				update();
			}
		}));
	}
}

registerWorkbenchContribution2(ChatAutomationsEnabledContextContribution.ID, ChatAutomationsEnabledContextContribution, WorkbenchPhase.BlockStartup);
