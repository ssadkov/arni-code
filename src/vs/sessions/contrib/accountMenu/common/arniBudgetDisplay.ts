/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IArniBudgetWindow {
	readonly usedMicros: number;
	readonly limitMicros: number;
	readonly requests: number;
	readonly requestLimit: number;
	readonly resetsAt: string | null;
}

export interface IArniDeepSeekBonus {
	readonly balanceMicros: number;
	readonly grantedMicros: number;
	readonly expiresAt: string;
	readonly expired: boolean;
	readonly fiveHour: { readonly remainingMicros: number };
	readonly weekly: { readonly remainingMicros: number };
}

export interface IArniTariffPlan {
	readonly id: string;
	readonly title: string;
	readonly active?: boolean;
	readonly models: readonly string[];
	readonly paidUntil: string | null;
	readonly periodEndsAt: string | null;
	readonly periodLeftMicros: number;
	readonly periodGrantedMicros: number;
	readonly amazonLeftMicros: number;
	readonly amazonGrantedMicros?: number;
}

export interface IArniBudget {
	readonly balanceMicros: number;
	readonly enabled: boolean;
	readonly expired: boolean;
	readonly validUntil: string;
	readonly limitsEnabled?: boolean;
	/** Absent when an older backend answers. */
	readonly fiveHour?: IArniBudgetWindow;
	readonly weekly?: IArniBudgetWindow;
	readonly bonus?: IArniDeepSeekBonus | null;
}

export function activeArniTariffPlan(plan: IArniTariffPlan | null | undefined, now = Date.now()): IArniTariffPlan | undefined {
	if (!plan) {
		return undefined;
	}
	const active = typeof plan.active === 'boolean' ? plan.active : Boolean(plan.paidUntil && Date.parse(plan.paidUntil) > now);
	return active ? plan : undefined;
}

export function canShowArniTopUp(plansOpen: boolean | undefined, plan: IArniTariffPlan | null | undefined, now = Date.now()): boolean {
	return !plansOpen || Boolean(activeArniTariffPlan(plan, now));
}

/** Remaining share of the current 30-day plan period, from 0 to 1. */
export function arniTariffPeriodShare(plan: IArniTariffPlan): number {
	return plan.periodGrantedMicros > 0 ? Math.min(1, Math.max(0, plan.periodLeftMicros / plan.periodGrantedMicros)) : 0;
}

/** Remaining whole percentage (0..100) for any granted/left pair. */
export function arniRemainingPercent(leftMicros: number, grantedMicros: number): number {
	return grantedMicros > 0 ? Math.max(0, Math.min(100, Math.round(leftMicros / grantedMicros * 100))) : 0;
}

/** A bonus can still pay for DeepSeek after the main budget has expired. */
export function activeArniDeepSeekBonus(budget: IArniBudget | null | undefined, now = Date.now()): IArniDeepSeekBonus | undefined {
	const bonus = budget?.bonus;
	return budget?.enabled && bonus && !bonus.expired && bonus.balanceMicros > 0 && Date.parse(bonus.expiresAt) > now ? bonus : undefined;
}

export type ArniBudgetLimit = 'balance' | 'fiveHour' | 'weekly';

export interface IArniBudgetAvailability {
	readonly availableMicros: number;
	/** What stops spending first. */
	readonly limit: ArniBudgetLimit;
	readonly level: 'ok' | 'warning' | 'exhausted';
}

const WARNING_SHARE = 0.8;

function windowRemaining(window: IArniBudgetWindow, ignoreRequestLimit = false): number {
	return !ignoreRequestLimit && window.requests >= window.requestLimit ? 0 : Math.max(0, window.limitMicros - window.usedMicros);
}

function isWindowNearLimit(window: IArniBudgetWindow, ignoreRequestLimit = false): boolean {
	return window.usedMicros >= window.limitMicros * WARNING_SHARE || (!ignoreRequestLimit && window.requests >= window.requestLimit * WARNING_SHARE);
}

/** What a window still allows by its own limits: its money left, or zero once its requests are used up. */
export function arniBudgetWindowRemainingMicros(window: IArniBudgetWindow, ignoreRequestLimit = false): number {
	return windowRemaining(window, ignoreRequestLimit);
}

/** Whether the window, not the balance, is what limits spending now. A larger window limit is only a ceiling. */
export function arniBudgetWindowLimits(budget: IArniBudget, window: IArniBudgetWindow, plan?: IArniTariffPlan | null): boolean {
	const ignoreRequestLimit = Boolean(activeArniTariffPlan(plan));
	return windowRemaining(window, ignoreRequestLimit) < arniBudgetTotalMicros(budget, plan);
}

/** The whole remaining balance of an active budget (including active plan period); zero when access is paused or expired. */
export function arniBudgetTotalMicros(budget: IArniBudget, plan?: IArniTariffPlan | null): number {
	if (!budget.enabled || budget.expired) {
		return 0;
	}
	const activePlan = activeArniTariffPlan(plan);
	return Math.max(0, budget.balanceMicros) + (activePlan ? Math.max(0, activePlan.periodLeftMicros) : 0);
}

/** What can be spent right now: the smallest of the balance and both rate windows. */
export function arniBudgetAvailability(budget: IArniBudget, plan?: IArniTariffPlan | null): IArniBudgetAvailability {
	const activePlan = activeArniTariffPlan(plan);
	let availableMicros = Math.max(0, budget.balanceMicros) + (activePlan ? Math.max(0, activePlan.periodLeftMicros) : 0);
	if (budget.limitsEnabled === false) {
		return { availableMicros, limit: 'balance', level: availableMicros <= 0 ? 'exhausted' : 'ok' };
	}
	const ignoreRequestLimit = Boolean(activePlan);
	let limit: ArniBudgetLimit = 'balance';
	for (const [name, window] of [['fiveHour', budget.fiveHour], ['weekly', budget.weekly]] as const) {
		if (window && windowRemaining(window, ignoreRequestLimit) < availableMicros) {
			availableMicros = windowRemaining(window, ignoreRequestLimit);
			limit = name;
		}
	}
	const nearLimit = [budget.fiveHour, budget.weekly].some(window => window && isWindowNearLimit(window, ignoreRequestLimit));
	return { availableMicros, limit, level: availableMicros <= 0 ? 'exhausted' : nearLimit ? 'warning' : 'ok' };
}

/** Share of the window's money or requests already used, whichever is larger, from 0 to 1. */
export function arniBudgetWindowShare(window: IArniBudgetWindow, ignoreRequestLimit = false): number {
	const money = window.limitMicros > 0 ? window.usedMicros / window.limitMicros : 1;
	const requests = !ignoreRequestLimit && window.requestLimit > 0 ? window.requests / window.requestLimit : 0;
	return Math.min(1, Math.max(0, money, requests));
}

/** Remaining share (0..1) of a budget window. */
export function arniBudgetWindowRemainingShare(window: IArniBudgetWindow, ignoreRequestLimit = false): number {
	if (ignoreRequestLimit) {
		return window.limitMicros > 0 ? Math.min(1, Math.max(0, (window.limitMicros - window.usedMicros) / window.limitMicros)) : 0;
	}
	return Math.max(0, 1 - arniBudgetWindowShare(window, false));
}

/** Remaining whole percentage (0..100) of a budget window. */
export function arniBudgetWindowRemainingPercent(window: IArniBudgetWindow, ignoreRequestLimit = false): number {
	return Math.round(arniBudgetWindowRemainingShare(window, ignoreRequestLimit) * 100);
}

export type ArniBillingRates = Partial<Record<'RUB' | 'KZT', number | null>>;

export function formatArniMoney(micros: number, preferred: string | undefined, rates: ArniBillingRates | undefined, fractionDigits = 2): string {
	const localCurrency = preferred === 'KZT' ? 'KZT' : preferred === 'USD' ? undefined : 'RUB';
	const rate = localCurrency ? rates?.[localCurrency] : undefined;
	const converted = typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
	const currency = (converted || micros === 0) && localCurrency ? localCurrency : 'USD';
	const locale = { USD: 'en-US', RUB: 'ru-RU', KZT: 'ru-KZ' }[currency];
	const amount = micros / 1_000_000 * (converted ? rate : 1);
	// Rubles and tenge are shown to the kopeck; only dollars keep the finer digits.
	const digits = currency === 'USD' ? fractionDigits : 2;
	const format = new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits });
	if (currency !== 'USD' && amount > 0 && amount < 0.005) {
		return '< ' + format.format(0.01);
	}
	const formatted = format.format(amount);
	return converted && micros !== 0 ? '≈ ' + formatted : formatted;
}
