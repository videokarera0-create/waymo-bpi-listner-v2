import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { processEmail } from '../processor.js';
import { loadConfig } from '../config.js';

const text = readFileSync(new URL('./fixtures/instapay-sample.txt', import.meta.url), 'utf8');
const cfg = loadConfig({ BPI_ALLOWED_SENDERS: 'bank.example.com', BPI_ACCOUNT_SUFFIX: '0026', DRY_RUN: 'true' }, { requireRuntime: false });

// In-memory stand-in with the same idempotency contract as the SQL function.
function fakeDb() {
  const seen = new Set(); const calls = [];
  return { calls, async creditDeposit(p) {
    calls.push(p);
    if (seen.has(p.referenceNumber)) return { result: 'duplicate' };
    seen.add(p.referenceNumber); return { result: 'credited', amount: p.amount };
  } };
}
const mail = (o = {}) => ({ fromAddress: 'alerts@bank.example.com', authResults: 'mx; dkim=pass header.d=bank.example.com', text, messageId: '<1@x>', ...o });

test('valid email is credited once; replay is a duplicate', async () => {
  const db = fakeDb();
  const a = await processEmail(mail(), { cfg, db });
  const b = await processEmail(mail({ messageId: '<2@x>' }), { cfg, db });
  assert.equal(a.status, 'credited'); assert.equal(a.detail.amount, '2200.00');
  assert.equal(b.status, 'duplicate');
  assert.equal(db.calls[0].note, 'user@example.com');
});
test('spoofed sender / no DKIM / wrong account never reach the DB', async () => {
  const db = fakeDb();
  assert.equal((await processEmail(mail({ fromAddress: 'evil@attacker.test' }), { cfg, db })).status, 'ignored');
  assert.equal((await processEmail(mail({ authResults: 'mx; dkim=fail' }), { cfg, db })).status, 'rejected_auth');
  assert.equal((await processEmail(mail({ authResults: undefined }), { cfg, db })).status, 'rejected_auth');
  assert.equal((await processEmail(mail({ text: text.replace('0026', '9999') }), { cfg, db })).status, 'wrong_account');
  assert.equal(db.calls.length, 0);
});
test('subdomain of allowed domain is accepted; lookalike domain is not', async () => {
  const db = fakeDb();
  assert.equal((await processEmail(mail({ fromAddress: 'a@mail.bank.example.com' }), { cfg, db })).status, 'credited');
  assert.equal((await processEmail(mail({ fromAddress: 'a@notbank.example.com' }), { cfg, db })).status, 'ignored');
});
test('transient DB error is NOT acked (retried later); fatal is', async () => {
  const flaky = { creditDeposit: async () => { throw new Error('network down'); } };
  const r = await processEmail(mail(), { cfg, db: flaky });
  assert.equal(r.ack, false);
  const fatal = { creditDeposit: async () => { throw Object.assign(new Error('401'), { fatal: true }); } };
  assert.equal((await processEmail(mail(), { cfg, db: fatal })).ack, true);
});
test('config refuses to start without trust settings', () => {
  assert.throws(() => loadConfig({}, { requireRuntime: false }), /BPI_ALLOWED_SENDERS/);
});
