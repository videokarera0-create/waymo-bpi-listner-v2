// Decides what to do with ONE parsed email. Pure apart from db.creditDeposit().
import { parseBpiEmail, ParseError } from './parser.js';

export function senderAllowed(fromAddress, allowed) {
  const addr = String(fromAddress || '').trim().toLowerCase();
  const domain = addr.split('@')[1] || '';
  return allowed.some((a) => (a.includes('@') ? addr === a : domain === a || domain.endsWith(`.${a}`)));
}

export function dkimPassed(authResults) {
  const h = Array.isArray(authResults) ? authResults.join(' ') : String(authResults || '');
  return /\bdkim\s*=\s*pass\b/i.test(h);
}

/**
 * mail: { fromAddress, authResults, subject, text, html, messageId }
 * returns { status, ack, detail? }
 *   ack=true  -> mark the email as handled (never look at it again)
 *   ack=false -> transient failure, retry next poll (safe: the RPC is idempotent)
 */
export async function processEmail(mail, { cfg, db, log = () => {} }) {
  if (!senderAllowed(mail.fromAddress, cfg.allowedSenders)) {
    return { status: 'ignored', ack: true, detail: `sender not allowed: ${mail.fromAddress}` };
  }
  if (cfg.requireDkim && !dkimPassed(mail.authResults)) {
    log(`SECURITY: allowed sender but DKIM not passed, refusing (${mail.fromAddress}, ${mail.messageId})`);
    return { status: 'rejected_auth', ack: true, detail: 'DKIM did not pass' };
  }

  let parsed;
  try {
    parsed = parseBpiEmail({ text: mail.text, html: mail.html }, { bodyMarker: cfg.bodyMarker });
  } catch (e) {
    if (e instanceof ParseError) return { status: 'parse_error', ack: true, detail: e.message };
    throw e;
  }

  if (!parsed.transferTo.replace(/\D/g, '').endsWith(cfg.accountSuffix)) {
    return { status: 'wrong_account', ack: true, detail: `Transfer To ${parsed.transferTo} does not end with ${cfg.accountSuffix}` };
  }
  if (parsed.service && !/^(INSTAPAY|PESONET)$/.test(parsed.service)) {
    return { status: 'ignored', ack: true, detail: `unsupported service ${parsed.service}` };
  }

  try {
    const res = await db.creditDeposit({ ...parsed, messageId: mail.messageId });
    return { status: res.result, ack: true, detail: res, parsed };
  } catch (e) {
    if (e.fatal) return { status: 'db_error_fatal', ack: true, detail: e.message };
    return { status: 'db_error_retry', ack: false, detail: e.message };
  }
}
