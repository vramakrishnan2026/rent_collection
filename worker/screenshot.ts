import type { Env } from './env';
import { ValidationError, overview, savePaymentReview, str } from './db.ts';
import { ROOT, accessToken, ensureFolder, uploadFile } from './drive.ts';
import { bestMatch } from './ids.ts';
import { getUpi } from './razorpay.ts';

const PRIMARY = '@cf/meta/llama-4-scout-17b-16e-instruct';
const FALLBACK = '@cf/meta/llama-3.2-11b-vision-instruct';
const MAX_BYTES = 10 * 1024 * 1024;
const SHOTS = 'Payment screenshots';

export interface ReadPayment {
  status: 'success' | 'failed' | 'pending' | null;
  amount: number | null;
  date: string | null;
  time: string | null;
  utr: string | null;
  payer: string | null;
  payee: string | null;
  bankApp: string | null;
  riskFlags: string[];
  riskNote: string | null;
}

const PROMPT = \`Read this UPI / bank payment screenshot from India. Reply ONLY as JSON:
{"status":"success|failed|pending","amount":1234,"date":"YYYY-MM-DD","time":"HH:MM","utr":"reference","payer":"payer name","payee":"recipient name or UPI ID","bank_app":"bank or UPI app name","risk_flags":["visible signs of editing, inconsistent branding, mismatched fonts/alignment, unusual overlays, conflicting details"],"risk_note":"brief visible observations, or null"}
Use null for fields not visible and [] if no visible alteration indicators. Do not guess. A screenshot cannot prove that money reached the recipient; describe only visible evidence. Do not infer fraud from image quality alone.\`;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');

export function cleanDate(raw: unknown, today: string): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'null') return null;
  let y: number, m: number, d: number;
  let r = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (r) [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = s.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/))) [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = s.match(/(\d{1,2})\s*([a-z]{3})[a-z]*,?\s*(\d{4})?/)) && MONTHS[r[2]]) [d, m, y] = [Number(r[1]), MONTHS[r[2]], Number(r[3] || today.slice(0, 4))];
  else if ((r = s.match(/([a-z]{3})[a-z]*\s+(\d{1,2}),?\s*(\d{4})?/)) && MONTHS[r[1]]) [m, d, y] = [MONTHS[r[1]], Number(r[2]), Number(r[3] || today.slice(0, 4))];
  else return null;
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return \`\${y}-\${pad(m)}-\${pad(d)}\`;
}

export function cleanAmount(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').replace(/[₹,\s]|rs\.?|inr/gi, ''));
  return Number.isFinite(n) && n > 0 && n < 10_000_000 ? Math.round(n) : null;
}

export function cleanUtr(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{8,35}$/.test(s) && /\d{6}/.test(s) ? s : null;
}

export function cleanTime(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]), min = Number(m[2]);
  if (min > 59 || h > 23 || (!m[3] && h > 23)) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = h % 12 + (m[3].toLowerCase() === 'pm' ? 12 : 0);
  }
  return \`\${pad(h)}:\${pad(min)}\`;
}

export function readFromReply(reply: any, today: string): ReadPayment | null {
  const out = typeof reply === 'string' ? reply : reply?.response ?? reply?.result?.response ?? reply;
  let o: any = out && typeof out === 'object' ? out : null;
  if (!o && typeof out === 'string') {
    const m = out.match(/\{[\s\S]*\}/);
    if (m) { try { o = JSON.parse(m[0]); } catch { o = null; } }
  }
  if (!o) return null;
  const st = String(o.status ?? '').toLowerCase();
  const name = (v: unknown) => {
    const t = String(v ?? '').trim();
    return t && t.toLowerCase() !== 'null' ? t.slice(0, 100) : null;
  };
  const flags = Array.isArray(o.risk_flags) ? o.risk_flags.map((v: unknown) => String(v).trim().slice(0, 180)).filter(Boolean).slice(0, 8) : [];
  return {
    status: /success|paid|complete|debited|credited/.test(st) ? 'success' : /fail|declin/.test(st) ? 'failed' : /pend|process/.test(st) ? 'pending' : null,
    amount: cleanAmount(o.amount),
    date: cleanDate(o.date, today),
    time: cleanTime(o.time),
    utr: cleanUtr(o.utr),
    payer: name(o.payer),
    payee: name(o.payee),
    bankApp: name(o.bank_app || o.bank || o.app),
    riskFlags: flags,
    riskNote: name(o.risk_note),
  };
}

async function readScreenshot(env: Env, imageBase64: string, today: string): Promise<ReadPayment | null> {
  if (!env.AI) return null;
  const image = imageBase64.startsWith('data:') ? imageBase64 : \`data:image/jpeg;base64,\${imageBase64}\`;
  try {
    const reply = await env.AI.run(PRIMARY, {
      messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: image } }] }],
      max_tokens: 500, temperature: 0,
    });
    const r = readFromReply(reply, today);
    if (r && (r.amount || r.utr || r.riskFlags.length)) return r;
  } catch (e) { console.error('Screenshot read failed (primary)', e); }
  try {
    const reply = await env.AI.run(FALLBACK, { messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: image } }] }], max_tokens: 500, temperature: 0 });
    return readFromReply(reply, today);
  } catch (e) {
    console.error('Screenshot read failed (fallback)', e);
    return null;
  }
}

const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, '') === b.toLowerCase().replace(/\s+/g, '');

export async function handleScreenshot(request: Request, env: Env, email: string, today: string) {
  const form = await request.formData().catch(() => null);
  if (!form) throw new ValidationError('Send the screenshot as a form upload');
  const photo = form.get('photo');
  if (!photo || typeof photo === 'string') throw new ValidationError('No screenshot attached');
  const blob = photo as Blob;
  if (blob.size > MAX_BYTES) throw new ValidationError('That file is over 10 MB');
  const preview = String(form.get('preview') || '');
  if (preview.length < 100) throw new ValidationError('Use a photo or screenshot (PDFs can’t be read)');
  const chosen = str(form.get('tenancy_id'), 60) || null;
  const read = await readScreenshot(env, preview, today);
  const { units, former } = await overview(env.DB, today);
  const tenants = [...units.filter((u) => u.tenancy).map((u) => u.tenancy!), ...former];
  const people = (await env.DB.prepare('SELECT id, tenancy_id, name FROM people').all<{ id: string; tenancy_id: string; name: string }>()).results;

  let tenant = chosen ? tenants.find((t) => t.id === chosen) || null : null;
  if (!tenant && read?.payer) {
    const candidates = [
      ...tenants.map((t) => ({ id: t.id, name: t.contact_name })),
      ...people.filter((p) => tenants.some((t) => t.id === p.tenancy_id)).map((p) => ({ id: p.tenancy_id, name: p.name })),
    ];
    const ids = new Set(candidates.filter((c) => bestMatch(read.payer!, [c]) === c.id).map((c) => c.id));
    if (ids.size === 1) tenant = tenants.find((t) => t.id === [...ids][0]) || null;
  }
  if (!tenant && read?.amount) {
    const byAmount = tenants.filter((t) => t.collectable === read.amount || (t.outstanding > 0 && t.outstanding === read.amount) || t.owedThroughEnd === read.amount);
    if (byAmount.length === 1) tenant = byAmount[0];
  }

  let fileId: string | null = null;
  const type = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  const fileName = \`\${tenant ? tenant.unit_code + ' - ' : ''}\${read?.date || today} - INR-\${read?.amount ?? 'unknown'}\${read?.utr ? ' - ' + read.utr : ''}.\${type === 'image/png' ? 'png' : 'jpg'}\`;
  try {
    const token = await accessToken(env);
    const root = await ensureFolder(token, ROOT);
    const folder = await ensureFolder(token, SHOTS, root);
    const month = await ensureFolder(token, today.slice(0, 7), folder);
    fileId = (await uploadFile(token, { name: fileName, mimeType: type, parents: [month] }, blob)).id;
  } catch (e) { console.log('Screenshot not saved to Drive', String(e)); }

  const upi = await getUpi(env.DB);
  const flags: string[] = [];
  if (!read) flags.push('Screenshot could not be read by the AI reader');
  else {
    if (read.status !== 'success') flags.push(read.status === 'failed' ? 'Screenshot displays a failed payment' : read.status === 'pending' ? 'Screenshot displays a pending payment' : 'Payment success status is unclear');
    if (!read.amount) flags.push('Amount could not be read');
    if (!read.date) flags.push('Transaction date could not be read');
    else if (read.date > today) flags.push('Transaction date is in the future');
    else if (Date.parse(today) - Date.parse(read.date) > 90 * 86_400_000) flags.push('Transaction date is more than 90 days old');
    if (!read.time) flags.push('Transaction time could not be read');
    if (!read.utr) flags.push('UTR could not be read or failed format validation');
    else {
      const dup = await env.DB.prepare('SELECT 1 FROM payments WHERE upper(replace(reference, " ", "")) = ? LIMIT 1').bind(read.utr).first();
      const pendingDup = await env.DB.prepare("SELECT 1 FROM payment_screenshot_reviews WHERE upper(replace(utr, ' ', '')) = ? AND status = 'pending' LIMIT 1").bind(read.utr).first();
      if (dup || pendingDup) flags.push('UTR matches an existing payment or pending screenshot review');
    }
    if (!read.payee) flags.push('Recipient / payee is missing');
    else if (upi && read.payee.includes('@') && !same(read.payee, upi.id)) flags.push('Recipient UPI ID does not match the registered UPI ID');
    else if (upi && !read.payee.includes('@')) flags.push('Recipient is shown as a name, so the registered UPI ID cannot be verified');
    if (read.riskFlags.length) flags.push(...read.riskFlags.map((f) => 'Image review: ' + f));
  }
  if (!tenant) flags.push('Tenant could not be identified confidently');
  if (!fileId) flags.push('Screenshot could not be saved to Google Drive');
  const id = crypto.randomUUID();
  await savePaymentReview(env.DB, {
    id, tenancyId: tenant?.id || null, driveFileId: fileId, fileName,
    amount: read?.amount ?? null, paidOn: read?.date ?? null, paidAt: read?.time ?? null,
    utr: read?.utr ?? null, payer: read?.payer ?? null, payee: read?.payee ?? null,
    bankApp: read?.bankApp ?? null, riskFlags: flags, riskNote: read?.riskNote ?? null, uploadedBy: email,
  });
  return {
    recorded: false, reviewId: id, queued: true, reasons: flags,
    unit: tenant?.unit_code ?? null, name: tenant?.contact_name ?? null, tenancyId: tenant?.id ?? null,
    read, fileId,
  };
}
