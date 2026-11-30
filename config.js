// Loads .env (Node >= 20.6) and validates configuration. No secrets live in code.
try { process.loadEnvFile(new URL('./.env', import.meta.url).pathname); } catch { /* env may come from the shell */ }

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v).trim()));
const list = (v) => String(v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export function loadConfig(env = process.env, { requireRuntime = true } = {}) {
  const cfg = {
    supabaseUrl: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    imap: {
      host: env.IMAP_HOST || '',
      port: Number(env.IMAP_PORT || 993),
      secure: bool(env.IMAP_SECURE, true),
      user: env.IMAP_USER || '',
      password: env.IMAP_PASSWORD || '',
      mailbox: env.IMAP_MAILBOX || 'INBOX',
    },
    pollSeconds: Math.max(5, Number(env.POLL_SECONDS || 30)),
    allowedSenders: list(env.BPI_ALLOWED_SENDERS),
    accountSuffix: String(env.BPI_ACCOUNT_SUFFIX || '').replace(/\D/g, ''),
    requireDkim: bool(env.BPI_REQUIRE_DKIM, true),
    maxAgeHours: Number(env.BPI_MAX_AGE_HOURS || 72),
    allowCreate: bool(env.BPI_ALLOW_CREATE, true),
    bodyMarker: env.BPI_BODY_MARKER || 'Interbank Funds Transfer Transaction Details',
    dryRun: bool(env.DRY_RUN, false),
  };

  const missing = [];
  if (cfg.allowedSenders.length === 0) missing.push('BPI_ALLOWED_SENDERS');
  if (cfg.accountSuffix.length < 3) missing.push('BPI_ACCOUNT_SUFFIX (at least 3 digits)');
  if (requireRuntime) {
    if (!cfg.imap.host) missing.push('IMAP_HOST');
    if (!cfg.imap.user) missing.push('IMAP_USER');
    if (!cfg.imap.password) missing.push('IMAP_PASSWORD');
    if (!cfg.dryRun) {
      if (!cfg.supabaseUrl) missing.push('SUPABASE_URL');
      if (!cfg.serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
    }
  }
  if (missing.length) {
    throw new Error(`Missing/invalid configuration: ${missing.join(', ')} (see .env.example)`);
  }
  return cfg;
}
