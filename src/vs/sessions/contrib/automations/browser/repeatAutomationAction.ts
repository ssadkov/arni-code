/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ChatTreeItem, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { ChatAutomationsEnabledContext } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationService } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { isRequestVM } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';

export const REPEAT_AUTOMATION_ACTION_ID = 'workbench.action.chat.repeatAsAutomation';

function truncateAutomationName(prompt: string): string {
	const compact = prompt.replace(/\s+/g, ' ').trim();
	return compact.length <= 48 ? compact : compact.slice(0, 48);
}

registerAction2(class RepeatAsAutomationAction extends Action2 {
	constructor() {
		super({
			id: REPEAT_AUTOMATION_ACTION_ID,
			// allow-any-unicode-next-line
			title: localize2('automation.repeatOnSchedule', "Повторять по расписанию"),
			icon: Codicon.history,
			f1: false,
			precondition: ContextKeyExpr.and(ChatAutomationsEnabledContext, ChatContextKeys.enabled),
			menu: [
				{
					id: MenuId.ChatMessageFooter,
					group: 'navigation',
					order: 20,
					when: ContextKeyExpr.and(ChatContextKeys.isRequest, ChatAutomationsEnabledContext),
				},
				{
					id: MenuId.ChatContext,
					group: 'automation',
					order: 1,
					when: ContextKeyExpr.and(ChatContextKeys.isRequest, ChatAutomationsEnabledContext),
				},
			],
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const dialogService = accessor.get(IAutomationDialogService);
		const automationService = accessor.get(IAutomationService);
		const chatWidgetService = accessor.get(IChatWidgetService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const workspaceService = accessor.get(IWorkspaceContextService);

		let item = args[0] as ChatTreeItem | undefined;
		if (!isRequestVM(item)) {
			item = chatWidgetService.lastFocusedWidget?.getFocus();
		}
		if (!isRequestVM(item)) {
			return;
		}

		const prompt = item.messageText?.trim();
		if (!prompt) {
			return;
		}

		const widget = chatWidgetService.getWidgetBySessionResource(item.sessionResource) ?? chatWidgetService.lastFocusedWidget;
		const sessionResource = item.sessionResource;
		const session = sessionsManagementService.getSession(sessionResource)
			?? sessionsManagementService.getSessionForChatResource(sessionResource)?.session;
		const folder = session?.workspace.get()?.folders[0]?.root
			?? workspaceService.getWorkspace().folders[0]?.uri;
		const modelId = widget?.input.currentLanguageModel;

		const result = await dialogService.showAutomationDialog({
			initialValues: {
				name: truncateAutomationName(prompt),
				prompt,
				schedule: {
					interval: 'daily',
					scheduleHour: 9,
					scheduleMinute: 0,
					scheduleDay: 1,
					timeZoneId: Intl.DateTimeFormat().resolvedOptions().timeZone || undefined,
				},
				...(folder ? {
					target: {
						kind: 'workspace' as const,
						folderUri: folder,
						isolation: { kind: 'default' as const },
					},
				} : {}),
				...(modelId ? { sessionTemplate: { modelId }, modelId } : {}),
				enabled: true,
			},
		});
		if (!result) {
			return;
		}
		if (result.kind === 'create') {
			await automationService.createAutomation(result.value);
		} else {
			await automationService.updateAutomation(result.id, result.value);
		}
	}
});
