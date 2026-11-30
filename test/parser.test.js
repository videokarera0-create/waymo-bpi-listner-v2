import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBpiEmail, parseBankDate, parseAmount, parseService, ParseError } from '../parser.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const marker = { bodyMarker: 'Interbank Funds Transfer Transaction Details' };

for (const [name, input] of [['text', { text: fx('instapay-sample.txt') }], ['html', { html: fx('instapay-sample.html') }]]) {
  test(`parses the sample email (${name})`, () => {
    const p = parseBpiEmail(input, marker);
    assert.equal(p.referenceNumber, '20261019GXCHPHM2XXXB000000001738406');
    assert.equal(p.transactionAt, '2026-10-19T06:35:30+08:00');
    assert.equal(p.transferTo, 'XXXXXXXXXX0026');
    assert.equal(p.transferFrom, 'XXXXXXXXXXXXX4153');
    assert.equal(p.bankName, 'G-Xchange, Inc.');
    assert.equal(p.amount, '2200.00');
    assert.equal(p.amountCents, 220000);
    assert.equal(p.service, 'INSTAPAY');
    assert.equal(p.note, 'user@example.com');
  });
}

test('date: PM, 12 AM, offset', () => {
  assert.equal(parseBankDate('Friday, Nov 6 2026; 11:05:09 PM(GMT + 8)'), '2026-11-06T23:05:09+08:00');
  assert.equal(parseBankDate('Friday, Nov 6 2026; 12:00:00 AM(GMT + 8)'), '2026-11-06T00:00:00+08:00');
  assert.equal(parseBankDate('garbage'), null);
});
test('amount: no float math, 1 decimal, no decimals, invalid', () => {
  assert.deepEqual(parseAmount('PHP 1,234,567.8'), { amount: '1234567.80', cents: 123456780 });
  assert.deepEqual(parseAmount('PHP 500'), { amount: '500.00', cents: 50000 });
  assert.equal(parseAmount('PHP 0.00'), null);
  assert.equal(parseAmount('USD 5'), null);
});
test('service: with and without note', () => {
  assert.deepEqual(parseService('INSTAPAY'), { service: 'INSTAPAY', note: '' });
  assert.deepEqual(parseService('PESONET ( A (B) )'), { service: 'PESONET', note: 'A (B)' });
});
test('rejects non-transfer text and missing fields', () => {
  assert.throws(() => parseBpiEmail({ text: 'Hello there' }, marker), ParseError);
  assert.throws(() => parseBpiEmail({ text: 'Interbank Funds Transfer Transaction Details\nReference Number\tABC' }, marker), ParseError);
});

test('parses the real BPI InstaPay email (no note line)', () => {
  const r = parseBpiEmail({ text: fx('bpi-real-sample.txt') }, { bodyMarker: 'Interbank Funds Transfer Transaction Details' });
  assert.equal(r.referenceNumber, '20261125UBPHPHMMXXXB358313940095821');
  assert.equal(r.transferTo, 'XXXXXX9004');
  assert.equal(r.amountCents, 100000);
  assert.equal(r.transactionAt, '2026-11-25T06:05:03+08:00');
  assert.equal(r.note, '');
});
