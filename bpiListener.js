// Long-running worker: polls the IMAP mailbox for unseen bank emails and credits deposits.
//   node bpiListener.js
import { loadConfig } from './config.js';
import { createDb, createDryRunDb } from './db.js';
import { processEmail } from './processor.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function main() {
  const cfg = loadConfig();
  const db = cfg.dryRun ? createDryRunDb(log) : createDb(cfg);
  const { ImapFlow } = await import('imapflow');
  const { simpleParser } = await import('mailparser');

  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; log('stopping...'); });

  while (!stopping) {
    const client = new ImapFlow({
      host: cfg.imap.host, port: cfg.imap.port, secure: cfg.imap.secure,
      auth: { user: cfg.imap.user, pass: cfg.imap.password }, logger: false,
    });
    client.on('error', (e) => log('imap error:', e.message));
    try {
      await client.connect();
      log(`connected to ${cfg.imap.host} as ${cfg.imap.user}, DRY_RUN=${cfg.dryRun}`);
      while (!stopping) {
        const lock = await client.getMailboxLock(cfg.imap.mailbox);
        try {
          const uids = await client.search({ seen: false }, { uid: true });
          for (const uid of uids) {
            const msg = await client.fetchOne(uid, { source: true }, { uid: true });
            const mail = await simpleParser(msg.source);
            const result = await processEmail({
              fromAddress: mail.from?.value?.[0]?.address,
              authResults: mail.headers.get('authentication-results'),
              subject: mail.subject,
              text: mail.text || '',
              html: typeof mail.html === 'string' ? mail.html : '',
              messageId: mail.messageId,
            }, { cfg, db, log });
            log(`uid=${uid} from=${mail.from?.value?.[0]?.address} -> ${result.status}`,
              result.detail ? JSON.stringify(result.detail) : '');
            if (result.ack) await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
          }
        } finally {
          lock.release();
        }
        await new Promise((r) => setTimeout(r, cfg.pollSeconds * 1000));
        await client.noop(); // keep the connection alive / surface drops
      }
    } catch (e) {
      log('connection problem, retrying in 15s:', e.message);
      await new Promise((r) => setTimeout(r, 15000));
    } finally {
      try { await client.logout(); } catch { /* already closed */ }
    }
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
