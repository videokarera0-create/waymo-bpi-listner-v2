// HTTP bridge: receives Gmail messages pushed by gmail-bridge/Code.gs (Google Apps Script),
// runs them through the SAME processor as the IMAP worker, replies { status, ack }.
//   node webhook.js        (needs WEBHOOK_SECRET in .env; put behind HTTPS, e.g. Caddy/nginx/Cloudflare Tunnel)
import http from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { loadConfig } from './config.js';
import { createDb, createDryRunDb } from './db.js';
import { processEmail } from './processor.js';

const MAX_BODY = 512 * 1024;

const sha = (s) => createHash('sha256').update(String(s)).digest();
export const secretOk = (given, expected) => !!expected && timingSafeEqual(sha(given), sha(expected));

/** Pure request handler, exported for tests. Returns { code, body }. */
export async function handleWebhook({ method, headers, rawBody }, { cfg, db, secret, log = () => {} }) {
  if (method !== 'POST') return { code: 405, body: { error: 'method not allowed' } };
  if (!secretOk(headers['x-webhook-secret'], secret)) return { code: 401, body: { error: 'unauthorized' } };
  let p;
  try { p = JSON.parse(rawBody); } catch { return { code: 400, body: { error: 'invalid json' } }; }
  if (!p || typeof p !== 'object' || !p.messageId) return { code: 400, body: { error: 'messageId required' } };
  const mail = {
    fromAddress: String(p.from || ''),
    authResults: p.authResults || '',
    subject: String(p.subject || ''),
    text: String(p.text || ''),
    html: String(p.html || ''),
    messageId: String(p.messageId),
  };
  const r = await processEmail(mail, { cfg, db, log });
  log(`webhook ${mail.messageId} from=${mail.fromAddress} -> ${r.status}`);
  // ack=false => Apps Script leaves the mail unlabeled so the next run retries (RPC is idempotent)
  const detail = typeof r.detail === 'string' ? r.detail : (r.detail?.reason ?? null); // why it was not credited (safe: caller is authenticated)
  return { code: r.ack ? 200 : 503, body: { status: r.status, ack: r.ack, reference: r.parsed?.referenceNumber ?? null, detail } };
}

async function main() {
  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const cfg = loadConfig(process.env, { requireRuntime: false });
  if (!cfg.dryRun && (!cfg.supabaseUrl || !cfg.serviceRoleKey)) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const secret = process.env.WEBHOOK_SECRET || '';
  if (secret.length < 24) throw new Error('WEBHOOK_SECRET must be at least 24 characters');
  const db = cfg.dryRun ? createDryRunDb(log) : createDb(cfg);
  const port = Number(process.env.WEBHOOK_PORT || 8787);

  http.createServer((req, res) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on('end', async () => {
      let out;
      try { out = await handleWebhook({ method: req.method, headers: req.headers, rawBody: Buffer.concat(chunks).toString('utf8') }, { cfg, db, secret, log }); }
      catch (e) { log('webhook error', e.message); out = { code: 500, body: { error: 'internal error' } }; }
      res.writeHead(out.code, { 'Content-Type': 'application/json' }).end(JSON.stringify(out.body));
    });
  }).listen(port, () => log(`webhook listening on :${port} DRY_RUN=${cfg.dryRun}`));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
