/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import type { IAutomationSchedule } from '../../../../../workbench/contrib/chat/common/automations/automation.js';

export interface IAutomationTemplate {
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly schedule: IAutomationSchedule;
}

export const AUTOMATION_TEMPLATES: readonly IAutomationTemplate[] = [
	{
		id: 'issue-triage',
		// allow-any-unicode-next-line
		name: localize('automationTemplate.issueTriage.name', "Разбор задач"),
		// allow-any-unicode-next-line
		prompt: localize('automationTemplate.issueTriage.prompt', "Просмотрите новые задачи, сгруппируйте дубликаты и предложите метки."),
		schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
	},
	{
		id: 'pull-request-review',
		// allow-any-unicode-next-line
		name: localize('automationTemplate.pullRequestReview.name', "Проверка pull request"),
		// allow-any-unicode-next-line
		prompt: localize('automationTemplate.pullRequestReview.prompt', "Проверьте недавние изменения на корректность, отсутствие тестов и регрессии."),
		schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
	},
	{
		id: 'dependency-audit',
		// allow-any-unicode-next-line
		name: localize('automationTemplate.dependencyAudit.name', "Аудит зависимостей"),
		// allow-any-unicode-next-line
		prompt: localize('automationTemplate.dependencyAudit.prompt', "Проверьте зависимости и кратко опишите рекомендуемые обновления."),
		schedule: { interval: 'weekly', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
	},
	{
		id: 'release-notes',
		// allow-any-unicode-next-line
		name: localize('automationTemplate.releaseNotes.name', "Заметки о релизе"),
		// allow-any-unicode-next-line
		prompt: localize('automationTemplate.releaseNotes.prompt', "Подготовьте черновик заметок о релизе по изменениям, влитым за неделю."),
		schedule: { interval: 'weekly', scheduleHour: 16, scheduleMinute: 0, scheduleDay: 5 },
	},
];
