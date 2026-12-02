/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAutomationSchedule } from './automation.js';
import { localize } from '../../../../../nls.js';

export const DAYS_OF_WEEK: readonly string[] = [
	// allow-any-unicode-next-line
	localize('automation.day.sun', "Воскресенье"),
	// allow-any-unicode-next-line
	localize('automation.day.mon', "Понедельник"),
	// allow-any-unicode-next-line
	localize('automation.day.tue', "Вторник"),
	// allow-any-unicode-next-line
	localize('automation.day.wed', "Среда"),
	// allow-any-unicode-next-line
	localize('automation.day.thu', "Четверг"),
	// allow-any-unicode-next-line
	localize('automation.day.fri', "Пятница"),
	// allow-any-unicode-next-line
	localize('automation.day.sat', "Суббота"),
];

/**
 * Computes the next fire time for a schedule. Daily/weekdays/weekly times are
 * local wall-clock (not UTC) so DST transitions don't shift them.
 * Day advances use `Date` constructor overflow, not milliseconds, to
 * avoid skipping spring-forward days. Returns `undefined` for `manual`.
 *
 * Note: {@link IAutomationSchedule.timeZoneId} is authoritative for Agent Host
 * cron projection; this helper keeps the legacy in-process scheduler on the
 * process local zone.
 */
export function computeNextRunAt(schedule: IAutomationSchedule, now: Date): Date | undefined {
	const { interval, scheduleHour, scheduleMinute, scheduleDay } = schedule;

	switch (interval) {
		case 'manual':
			return undefined;

		case 'hourly':
			return new Date(now.getTime() + 60 * 60 * 1000);

		case 'daily': {
			if (!isValidHourMinute(scheduleHour, scheduleMinute)) {
				return undefined;
			}
			const today = buildLocalDate(now.getFullYear(), now.getMonth(), now.getDate(), scheduleHour, scheduleMinute);
			if (today.getTime() > now.getTime()) {
				return today;
			}
			// Advance by calendar date, not milliseconds, so spring-forward
			// days are not skipped (a `+ 24 * 60 * 60 * 1000` jump on the
			// DST day can land on the day after the target).
			return buildLocalDate(now.getFullYear(), now.getMonth(), now.getDate() + 1, scheduleHour, scheduleMinute);
		}

		case 'weekdays': {
			if (!isValidHourMinute(scheduleHour, scheduleMinute)) {
				return undefined;
			}
			// Search up to 10 calendar days ahead (Fri evening → next Mon).
			for (let extra = 0; extra < 10; extra++) {
				const candidate = buildLocalDate(now.getFullYear(), now.getMonth(), now.getDate() + extra, scheduleHour, scheduleMinute);
				const day = candidate.getDay();
				if (day === 0 || day === 6) {
					continue;
				}
				if (candidate.getTime() > now.getTime()) {
					return candidate;
				}
			}
			return undefined;
		}

		case 'weekly': {
			if (!isValidHourMinute(scheduleHour, scheduleMinute)) {
				return undefined;
			}
			if (!Number.isInteger(scheduleDay) || scheduleDay < 0 || scheduleDay > 6) {
				return undefined;
			}
			const currentDay = now.getDay();
			let daysAhead = scheduleDay - currentDay;
			const sameDayButPassed = daysAhead === 0 && (now.getHours() > scheduleHour ||
				(now.getHours() === scheduleHour && now.getMinutes() >= scheduleMinute));
			if (daysAhead < 0 || sameDayButPassed) {
				daysAhead += 7;
			}
			return buildLocalDate(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, scheduleHour, scheduleMinute);
		}

		default:
			return undefined;
	}
}

function isValidHourMinute(hour: number, minute: number): boolean {
	return Number.isInteger(hour) && hour >= 0 && hour <= 23
		&& Number.isInteger(minute) && minute >= 0 && minute <= 59;
}

/**
 * Builds a Date for a specific local wall-clock time. If the requested time
 * falls in a DST spring-forward gap (e.g. 2:30 AM on a day that jumps from
 * 2:00 to 3:00), shifts forward in 1-hour increments until a valid time is
 * found. Ambiguous fall-back times are resolved to the first occurrence,
 * matching JavaScript's default behavior.
 */
function buildLocalDate(year: number, monthIndex: number, day: number, hour: number, minute: number): Date {
	const candidate = new Date(year, monthIndex, day, hour, minute, 0, 0);
	if (candidate.getHours() === hour && candidate.getMinutes() === minute) {
		return candidate;
	}
	for (let shift = 1; shift <= 3; shift++) {
		const shifted = new Date(year, monthIndex, day, hour + shift, minute, 0, 0);
		if (shifted.getHours() === (hour + shift) % 24 && shifted.getMinutes() === minute) {
			return shifted;
		}
	}
	return candidate;
}
