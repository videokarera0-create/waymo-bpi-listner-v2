import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleWebhook } from '../webhook.js';
import { loadConfig } from '../config.js';

const text = readFileSync(new URL('./fixtures/instapay-sample.txt', import.meta.url), 'utf8');
const cfg = loadConfig({ BPI_ALLOWED_SENDERS: 'bank.example.com', BPI_ACCOUNT_SUFFIX: '0026' }, { requireRuntime: false });
const secret = 'x'.repeat(32);
const mkDb = () => { const seen = new Set(); return { calls: 0, async creditDeposit(p) { this.calls++; if (seen.has(p.referenceNumber)) return { result: 'duplicate' }; seen.add(p.referenceNumber); return { result: 'credited', amount: p.amount }; } }; };
const req = (over = {}, body = {}) => ({ method: 'POST', headers: { 'x-webhook-secret': secret, ...over }, rawBody: JSON.stringify({ messageId: '<m1>', from: 'alerts@bank.example.com', authResults: 'dkim=pass', text, ...body }) });

test('rejects wrong secret and wrong method', async () => {
  const db = mkDb();
  assert.equal((await handleWebhook(req({ 'x-webhook-secret': 'nope' }), { cfg, db, secret })).code, 401);
  assert.equal((await handleWebhook({ ...req(), method: 'GET' }, { cfg, db, secret })).code, 405);
  assert.equal(db.calls, 0);
});

test('credits once, second delivery is duplicate (both ack)', async () => {
  const db = mkDb();
  const a = await handleWebhook(req(), { cfg, db, secret });
  const b = await handleWebhook(req(), { cfg, db, secret });
  assert.deepEqual([a.code, a.body.status, a.body.reference], [200, 'credited', '20261019GXCHPHM2XXXB000000001738406']);
  assert.deepEqual([b.code, b.body.status], [200, 'duplicate']);
});

test('wrong target account is never credited', async () => {
  const db = mkDb();
  const r = await handleWebhook(req({}, { text: text.replace('XXXXXXXXXX0026', 'XXXXXXXXXX9999') }), { cfg, db, secret });
  assert.equal(r.body.status, 'wrong_account');
  assert.equal(db.calls, 0);
});

test('missing DKIM is refused; DB outage returns 503 so Gmail retries', async () => {
  const db = mkDb();
  assert.equal((await handleWebhook(req({}, { authResults: '' }), { cfg, db, secret })).body.status, 'rejected_auth');
  const down = { async creditDeposit() { throw new Error('boom'); } };
  const r = await handleWebhook(req(), { cfg, db: down, secret });
  assert.deepEqual([r.code, r.body.ack], [503, false]);
});
