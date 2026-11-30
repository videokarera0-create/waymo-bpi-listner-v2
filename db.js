// Calls the credit_bpi_deposit() RPC with the service-role key (plain fetch, no SDK needed).
// The function is atomic and idempotent on the bank reference number.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createDb(cfg, fetchImpl = fetch) {
  return {
    async creditDeposit(p) {
      const body = {
        p_reference_number: p.referenceNumber,
        p_amount: p.amount, // string "2200.00" -> numeric, no float rounding
        p_note: p.note,
        p_transfer_from: p.transferFrom,
        p_transfer_to: p.transferTo,
        p_bank_name: p.bankName,
        p_transfer_service: p.service,
        p_transaction_at: p.transactionAt,
        p_message_id: p.messageId || null,
        p_max_age_hours: cfg.maxAgeHours,
        p_allow_create: cfg.allowCreate,
      };
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetchImpl(`${cfg.supabaseUrl}/rest/v1/rpc/credit_bpi_deposit`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: cfg.serviceRoleKey,
              Authorization: `Bearer ${cfg.serviceRoleKey}`,
            },
            body: JSON.stringify(body),
          });
          if (res.ok) return await res.json();
          const text = await res.text();
          if (res.status < 500 && res.status !== 429) throw Object.assign(new Error(`RPC ${res.status}: ${text}`), { fatal: true });
          lastErr = new Error(`RPC ${res.status}: ${text}`);
        } catch (e) {
          if (e.fatal) throw e;
          lastErr = e;
        }
        await sleep(500 * attempt);
      }
      throw lastErr;
    },
  };
}

/** Used by DRY_RUN and by tests: same contract as the real RPC, nothing persisted. */
export function createDryRunDb(log = console.log) {
  return {
    async creditDeposit(p) {
      log('[dry-run] would call credit_bpi_deposit', JSON.stringify(p));
      return { result: 'dry_run' };
    },
  };
}
