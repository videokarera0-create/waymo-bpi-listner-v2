// Feeds the sample bank email through the REAL parser + processor.
//   node simulate.js                      offline: in-memory DB, shows credit + replay protection
//   node simulate.js --live --note WM-CODE --amount 500
//        live: calls your Supabase credit_bpi_deposit() with a fresh reference + current time
//        (uses .env; skips only the IMAP/sender/DKIM steps, which are simulated as passed)
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { createDb } from './db.js';
import { processEmail } from './processor.js';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const live = args.includes('--live');

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function bankDate(d) { // as shown in the email, GMT+8
  const p = new Date(d.getTime() + 8 * 3600e3), pad = (n) => String(n).padStart(2, '0');
  const h = p.getUTCHours(), h12 = h % 12 || 12;
  return `${DAYS[p.getUTCDay()]}, ${MON[p.getUTCMonth()]} ${p.getUTCDate()} ${p.getUTCFullYear()}; ${pad(h12)}:${pad(p.getUTCMinutes())}:${pad(p.getUTCSeconds())} ${h < 12 ? 'AM' : 'PM'}(GMT + 8)`;
}
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let text = readFileSync(new URL('./test/fixtures/instapay-sample.txt', import.meta.url), 'utf8');
const note = opt('note', 'user@example.com');
const amount = opt('amount', '2200');
const ref = opt('ref', live ? `SIM${Date.now()}${randomBytes(3).toString('hex').toUpperCase()}` : '20261019GXCHPHM2XXXB000000001738406');
text = text
  .replace(/(Reference Number\t).*/, `$1${ref}`)
  .replace(/(Transfer Amount\tPHP ).*/, `$1${money(amount)}`)
  .replace(/(INSTAPAY\s+\().*(\))/, `$1 ${note} $2`);
if (live) text = text.replace(/(Transaction Date and Time\t).*/, `$1${bankDate(new Date())}`);

let cfg, db;
if (live) {
  cfg = loadConfig(process.env, { requireRuntime: false });
  if (!cfg.supabaseUrl || !cfg.serviceRoleKey) { console.error('--live needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in bpi-listener/.env'); process.exit(1); }
  db = createDb(cfg);
} else {
  cfg = loadConfig({ BPI_ALLOWED_SENDERS: 'bank.example.com', BPI_ACCOUNT_SUFFIX: '0026' }, { requireRuntime: false });
  const seen = new Set();
  db = { async creditDeposit(p) {
    if (seen.has(p.referenceNumber)) return { result: 'duplicate' };
    seen.add(p.referenceNumber); return { result: 'credited', amount: p.amount, note: p.note };
  } };
}
const mail = {
  fromAddress: `alerts@${cfg.allowedSenders[0].replace(/^.*@/, '')}`,
  authResults: 'simulated; dkim=pass', text, messageId: `<sim-${Date.now()}@simulate>`,
};

console.log(`--- ${live ? 'LIVE (Supabase)' : 'OFFLINE'} simulation | ref=${ref} amount=${money(amount)} note="${note}"`);
for (const n of [1, 2]) {
  const r = await processEmail(mail, { cfg, db, log: console.log });
  console.log(`delivery #${n}:`, r.status, JSON.stringify(r.detail));
}
console.log('Expected: delivery #1 credited/unmatched (depending on the note), delivery #2 duplicate.');
