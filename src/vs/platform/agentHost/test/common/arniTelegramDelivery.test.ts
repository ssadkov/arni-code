/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH, buildAutomationTelegramSummary, tryValidateArniTelegramLink } from '../../common/arniTelegramDelivery.js';

suite('Arni Telegram delivery summary', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('buildAutomationTelegramSummary truncates like Arni Lite', () => {
		// allow-any-unicode-next-line
		const text = buildAutomationTelegramSummary('Report', '30.11.2026 09:00', 'я'.repeat(4000));
		assert.strictEqual(text.length, AUTOMATION_TELEGRAM_SUMMARY_MAX_LENGTH);
		assert.ok(text.startsWith('Report\n30.11.2026 09:00\n\n'));
	});

	test('buildAutomationTelegramSummary falls back to Arni without a name', () => {
		assert.strictEqual(buildAutomationTelegramSummary('  ', '', ''), 'Arni');
	});

	test('tryValidateArniTelegramLink allows Telegram hosts and tg scheme', () => {
		assert.strictEqual(tryValidateArniTelegramLink('https://t.me/arni_bot?start=abc123').ok, true);
		assert.strictEqual(tryValidateArniTelegramLink('https://telegram.me/arni_bot?start=abc123').ok, true);
		assert.strictEqual(tryValidateArniTelegramLink('https://telegram.dog/arni_bot?start=abc123').ok, true);
		assert.strictEqual(tryValidateArniTelegramLink('tg://resolve?domain=arni_bot&start=abc123').ok, true);
	});

	test('tryValidateArniTelegramLink rejects other hosts and schemes', () => {
		assert.strictEqual(tryValidateArniTelegramLink('https://evil.example/arni_bot').ok, false);
		assert.strictEqual(tryValidateArniTelegramLink('http://t.me/arni_bot').ok, false);
		assert.strictEqual(tryValidateArniTelegramLink('javascript:alert(1)').ok, false);
		assert.strictEqual(tryValidateArniTelegramLink('https://chat.arnion.kz/').ok, false);
	});
});
