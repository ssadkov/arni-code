/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry, IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { AccessibilityVerbositySettingId } from '../../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { DAYS_OF_WEEK } from '../../../../../workbench/contrib/chat/common/automations/schedule.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { AutomationsCustomViewFocusContext } from '../../../../common/contextkeys.js';
import { ISessionsManagementService } from '../../../../services/sessions/common/sessionsManagement.js';
import { AUTOMATION_TEMPLATES } from './automationTemplates.js';

class AutomationsCustomViewAccessibilityHelp implements IAccessibleViewImplementation {
	readonly type = AccessibleViewType.Help;
	readonly priority = 106;
	readonly name = 'sessions-automations-help';
	readonly when = AutomationsCustomViewFocusContext;

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider {
		const layoutService = accessor.get(IAgentWorkbenchLayoutService);
		const automationService = accessor.get(IAutomationService);
		const restoreFocus = createFocusRestorer(layoutService);
		const templatesVisible = automationService.automations.get().length === 0;
		const content = [
			// allow-any-unicode-next-line
			localize('automationsCustomView.help.overview', "Вы в представлении «Автоматизации». Сначала идут карточки доступных автоматизаций, затем история запусков. Сообщения о загрузке, недоступности и ошибках означают, что каталог может быть неполным."),
			...(templatesVisible ? [
				// allow-any-unicode-next-line
				localize('automationsCustomView.help.templates', "Доступны стартовые шаблоны. Перейдите Tab к шаблону и нажмите Enter или Пробел, чтобы открыть диалог новой автоматизации с редактируемыми названием, промптом и расписанием."),
			] : []),
			// allow-any-unicode-next-line
			localize('automationsCustomView.help.cards', "Для сохранённых автоматизаций перейдите Tab к элементу «Изменить» и кнопкам действий карточки. Стрелки влево и вправо переключают «Запустить сейчас» и «Удалить». Enter или Пробел активируют элемент. «Изменить» или щелчок по другой части карточки открывают диалог автоматизации. Откройте контекстное меню карточки{0} (например, Shift+F10). «Дублировать» открывает заполненный диалог новой автоматизации, «Отключить» останавливает запуски по расписанию, а «Удалить» запрашивает подтверждение. «Запустить сейчас» сразу запускает сессию.", '<keybinding:editor.action.showContextMenu>'),
			// allow-any-unicode-next-line
			localize('automationsCustomView.help.history', "История запусков сгруппирована по дате. Пока запуск ждёт сессию, в лёгкой строке показываются имя автоматизации и описание «Выполняется...». Когда сессия доступна, стрелки вверх и вниз перемещают по списку сессий, Enter открывает её, а Tab ведёт к «Остановить», настроенному действию архивации или «Отметить как выполненное», либо к «Удалить», если доступно. Контекстное меню строки, например через Shift+F10, позволяет переименовать, изменить состояние активности или прочтения либо удалить. «Удалить» безвозвратно удаляет сессию и убирает её из истории запусков после подтверждения."),
			// allow-any-unicode-next-line
			localize('automationsCustomView.help.read', "Завершённые и неудачные запуски, которые ещё не открывали, объявляются как непрочитанные. «Отметить все как прочитанные» снимает непрочитанность со всех доступных запусков."),
			// allow-any-unicode-next-line
			localize('automationsCustomView.help.accessibleView', "Используйте «Открыть доступное представление», чтобы прочитать текущие автоматизации и историю запусков текстом."),
		].join('\n');
		return new AccessibleContentProvider(
			AccessibleViewProviderId.Automations,
			{ type: AccessibleViewType.Help },
			() => content,
			restoreFocus,
			AccessibilityVerbositySettingId.Automations,
		);
	}
}

class AutomationsCustomViewAccessibleView implements IAccessibleViewImplementation {
	readonly type = AccessibleViewType.View;
	readonly priority = 106;
	readonly name = 'sessions-automations-view';
	readonly when = AutomationsCustomViewFocusContext;

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider {
		const automationService = accessor.get(IAutomationService);
		const layoutService = accessor.get(IAgentWorkbenchLayoutService);
		const sessionsManagementService = accessor.get(ISessionsManagementService);
		const restoreFocus = createFocusRestorer(layoutService);
		return new AccessibleContentProvider(
			AccessibleViewProviderId.Automations,
			{ type: AccessibleViewType.View },
			() => buildAutomationsAccessibleContent(
				automationService.automations.get(),
				automationService.runs.get().filter(run =>
					run.status === 'pending'
					|| run.status === 'running'
					|| (!!run.sessionResource && !!sessionsManagementService.getSession(run.sessionResource))
				),
				automationService.catalogueState.get(),
			),
			restoreFocus,
			AccessibilityVerbositySettingId.Automations,
		);
	}
}

function createFocusRestorer(layoutService: IAgentWorkbenchLayoutService): () => void {
	const focusedElement = getActiveElement();
	return () => {
		if (isHTMLElement(focusedElement) && focusedElement.isConnected) {
			focusedElement.focus();
		} else {
			layoutService.focusPart(Parts.CUSTOM_VIEW_GRID_PART);
		}
	};
}

export function buildAutomationsAccessibleContent(automations: readonly IAutomationDescriptor[], runs: readonly IAutomationRun[], catalogueState: AutomationCatalogueState): string {
	// allow-any-unicode-next-line
	const lines = [localize('automationsAccessibleView.title', "Запланировано")];
	if (automations.length > 0) {
		if (catalogueState === 'loading') {
			// allow-any-unicode-next-line
			lines.push(localize('automationsAccessibleView.partialLoading', "Загружаются дополнительные автоматизации."));
		} else if (catalogueState === 'unavailable') {
			// allow-any-unicode-next-line
			lines.push(localize('automationsAccessibleView.partialUnavailable', "Некоторые автоматизации недоступны."));
		} else if (catalogueState === 'error') {
			// allow-any-unicode-next-line
			lines.push(localize('automationsAccessibleView.partialLoadError', "Некоторые автоматизации не удалось загрузить."));
		}
		for (const automation of automations) {
			lines.push('');
			lines.push(automation.enabled
				// allow-any-unicode-next-line
				? localize('automationsAccessibleView.automation', "{0}, включена", automation.name)
				// allow-any-unicode-next-line
				: localize('automationsAccessibleView.automationDisabled', "{0}, отключена", automation.name));
			// allow-any-unicode-next-line
			lines.push(localize('automationsAccessibleView.schedule', "Расписание: {0}", formatSchedule(automation.schedule)));
			// allow-any-unicode-next-line
			lines.push(localize('automationsAccessibleView.prompt', "Промпт: {0}", automation.prompt));
		}
	} else if (catalogueState === 'loading') {
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.loading', "Загрузка автоматизаций."));
	} else if (catalogueState === 'unavailable') {
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.unavailable', "Некоторые автоматизации недоступны. Один или несколько провайдеров отключены, выключены или не поддерживают автоматизации."));
	} else if (catalogueState === 'error') {
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.loadError', "Не удалось загрузить автоматизации."));
	} else {
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.empty', "Нет автоматизаций."));
	}
	if (automations.length === 0) {
		lines.push('');
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.templates', "Доступные шаблоны"));
		for (const template of AUTOMATION_TEMPLATES) {
			lines.push(localize('automationsAccessibleView.template', "{0}, {1}. {2}", template.name, formatSchedule(template.schedule), template.prompt));
		}
	}

	lines.push('');
	// allow-any-unicode-next-line
	lines.push(localize('automationsAccessibleView.history', "История запусков"));
	if (runs.length === 0) {
		// allow-any-unicode-next-line
		lines.push(localize('automationsAccessibleView.noRuns', "Нет запусков."));
	} else {
		const automationNames = new Map(automations.map(automation => [automation.id, automation.name]));
		for (const run of runs) {
			lines.push(localize(
				'automationsAccessibleView.run',
				// allow-any-unicode-next-line
				"{0}, {1}, запущено {2}",
				// allow-any-unicode-next-line
				automationNames.get(run.automationId) ?? localize('automationsAccessibleView.unknown', "Неизвестная автоматизация"),
				formatRunStatus(run),
				new Date(run.startedAt).toLocaleString(),
			));
			if (run.errorMessage) {
				// allow-any-unicode-next-line
				lines.push(localize('automationsAccessibleView.runError', "Ошибка: {0}", run.errorMessage));
			}
		}
	}
	return lines.join('\n');
}

function formatSchedule(schedule: IAutomationSchedule): string {
	switch (schedule.interval) {
		case 'manual':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.manual', "Вручную");
		case 'hourly':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.hourly', "Каждый час");
		case 'daily':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.daily', "Каждый день в {0}", formatTime(schedule.scheduleHour, schedule.scheduleMinute));
		case 'weekdays':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.weekdays', "По будням в {0}", formatTime(schedule.scheduleHour, schedule.scheduleMinute));
		case 'weekly':
			return localize(
				'automationsAccessibleView.weekly',
				// allow-any-unicode-next-line
				"{0} в {1}",
				DAYS_OF_WEEK[((schedule.scheduleDay % 7) + 7) % 7],
				formatTime(schedule.scheduleHour, schedule.scheduleMinute),
			);
	}
}

function formatTime(hour: number, minute: number): string {
	const date = new Date(Date.UTC(2000, 0, 1, Math.max(0, Math.min(23, hour | 0)), Math.max(0, Math.min(59, minute | 0))));
	return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
}

function formatRunStatus(run: IAutomationRun): string {
	switch (run.status) {
		case 'pending':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.pending', "Ожидание");
		case 'running':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.running', "Выполняется");
		case 'completed':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.completed', "Завершено");
		case 'failed':
			// allow-any-unicode-next-line
			return localize('automationsAccessibleView.failed', "С ошибкой");
	}
}

AccessibleViewRegistry.register(new AutomationsCustomViewAccessibilityHelp());
AccessibleViewRegistry.register(new AutomationsCustomViewAccessibleView());
