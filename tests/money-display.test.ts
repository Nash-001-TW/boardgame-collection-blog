import assert from 'node:assert/strict';
import test from 'node:test';
import { formatStoredMoney } from '../src/lib/money-display';

const plain = (text: string | null) => text?.replace(/\s/g, ' ');

test('stored purchase amounts are whole currency amounts, never divided by 100', () => {
    // Regression: the dashboard showed a stored TWD 5365 as "TWD 53.65".
    assert.equal(plain(formatStoredMoney('zh-TW', 'TWD', 5365)), 'TWD 5,365');
    assert.equal(plain(formatStoredMoney('en', 'TWD', 5365)), 'TWD 5,365');
    assert.equal(plain(formatStoredMoney('en', 'USD', 45)), 'USD 45');
    assert.equal(plain(formatStoredMoney('en', 'JPY', 500)), 'JPY 500');
    assert.equal(plain(formatStoredMoney('en', 'TWD', 0)), 'TWD 0');
});

test('amount-only output drops the currency code', () => {
    assert.equal(formatStoredMoney('zh-TW', 'TWD', 12800, false), '12,800');
});

test('large stored totals render exactly', () => {
    assert.equal(plain(formatStoredMoney('en', 'TWD', Number.MAX_SAFE_INTEGER)), 'TWD 9,007,199,254,740,991');
    assert.equal(plain(formatStoredMoney('en', 'TWD', 10n ** 20n)), 'TWD 100,000,000,000,000,000,000');
});

test('unknown or malformed currency codes are not formatted', () => {
    assert.equal(formatStoredMoney('en', 'twd', 1), null);
    assert.equal(formatStoredMoney('en', 'ZZZ', 1), null);
});
