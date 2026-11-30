// Parses the bank "Interbank Funds Transfer Transaction Details" notification
// (HTML table or plain text). Pure functions, no I/O.

export class ParseError extends Error {}

const ENTITIES = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };

export function htmlToText(html) {
  return String(html)
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(td|th)>/gi, '\t')
    .replace(/<\/(tr|p|div|li|h\d|table)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m);
}

export function normalizeText(text) {
  return String(text)
    .replace(/\r/g, '')
    .replace(/[ ​]/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, ''))
    .join('\n');
}

const LABELS = {
  reference: 'Reference Number',
  dateTime: 'Transaction Date and Time',
  from: 'Transfer From',
  to: 'Transfer To',
  bank: 'Bank Name',
  amount: 'Transfer Amount',
  service: 'Transfer Service',
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function field(lines, label) {
  const re = new RegExp(`^${escapeRe(label)}\\s*(?::|\\t|\\s{2,})?\\s*(.*)$`, 'i');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    let value = m[1].replace(/^[:\t ]+/, '').replace(/\t+/g, ' ').trim();
    if (!value) {
      // label and value on separate lines
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim()) { value = lines[j].replace(/\t+/g, ' ').trim(); break; }
      }
    }
    return value || null;
  }
  return null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "Monday, Oct 19 2026; 06:35:30 AM(GMT + 8)" -> "2026-10-19T06:35:30+08:00" */
export function parseBankDate(s) {
  const m = String(s || '').match(
    /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\D+?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*\(?\s*GMT\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/i,
  );
  if (!m) return null;
  const mon = MONTHS[m[1].toLowerCase()];
  if (!mon) return null;
  let hh = Number(m[4]);
  const ap = (m[7] || '').toUpperCase();
  if (ap === 'PM' && hh < 12) hh += 12;
  if (ap === 'AM' && hh === 12) hh = 0;
  if (hh > 23) return null;
  const p = (n) => String(n).padStart(2, '0');
  const iso = `${m[3]}-${p(mon)}-${p(m[2])}T${p(hh)}:${m[5]}:${p(m[6] || 0)}${m[8]}${p(m[9])}:${m[10] || '00'}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** "PHP 2,200.00" -> { amount: "2200.00", cents: 220000 } (no float math) */
export function parseAmount(s) {
  const m = String(s || '').match(/(?:PHP|PhP|₱)\s*([\d,]+)(?:\.(\d{1,2}))?/);
  if (!m) return null;
  const whole = m[1].replace(/,/g, '');
  const frac = (m[2] || '').padEnd(2, '0');
  const cents = Number(whole) * 100 + Number(frac || 0);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return { amount: `${whole}.${frac || '00'}`, cents };
}

/** "INSTAPAY   ( note text )" -> { service: "INSTAPAY", note: "note text" } */
export function parseService(s) {
  const m = String(s || '').match(/^([A-Za-z][A-Za-z ]*?)\s*(?:\((.*)\))?\s*$/s);
  if (!m) return { service: String(s || '').trim(), note: '' };
  return { service: m[1].trim().toUpperCase(), note: (m[2] || '').trim() };
}

export function parseBpiEmail({ text = '', html = '' } = {}, { bodyMarker } = {}) {
  const source = html && !text.trim() ? htmlToText(html) : text.trim() ? text : htmlToText(html);
  const norm = normalizeText(source);
  if (bodyMarker && !norm.toLowerCase().includes(bodyMarker.toLowerCase())) {
    throw new ParseError('not a transfer notification (marker text not found)');
  }
  const lines = norm.split('\n').filter((l) => l.trim());

  const raw = Object.fromEntries(Object.entries(LABELS).map(([k, label]) => [k, field(lines, label)]));
  const missing = ['reference', 'dateTime', 'to', 'amount'].filter((k) => !raw[k]);
  if (missing.length) throw new ParseError(`missing fields: ${missing.join(', ')}`);

  const reference = raw.reference.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9]{12,64}$/.test(reference)) throw new ParseError(`bad reference number: ${raw.reference}`);

  const amt = parseAmount(raw.amount);
  if (!amt) throw new ParseError(`bad amount: ${raw.amount}`);
  const transactionAt = parseBankDate(raw.dateTime);
  if (!transactionAt) throw new ParseError(`bad date: ${raw.dateTime}`);
  const { service, note } = parseService(raw.service);

  return {
    referenceNumber: reference,
    transactionAt,
    transferFrom: raw.from,
    transferTo: raw.to,
    bankName: raw.bank,
    amount: amt.amount,
    amountCents: amt.cents,
    service,
    note,
  };
}
