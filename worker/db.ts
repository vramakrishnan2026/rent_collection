import type { D1Database, D1PreparedStatement, D1Result } from './env';
import { addMonths, buildLedger, financialYear, isValidDate, monthPeriods, monthLabel, type Ledger } from './rent.ts';

export class ValidationError extends Error {}
export class NotFoundError extends Error {}

// ---------- input helpers ----------

export const str = (v: unknown, max = 200): string => (v === null || v === undefined ? '' : String(v)).trim().slice(0, max);

export function rupees(v: unknown, field: string, { min = 0 } = {}): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[,₹\s]/g, ''));
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min) {
    throw new ValidationError(`${field} must be a whole number of rupees${min > 0 ? ` above ${min - 1}` : ''}`);
  }
  if (n > 100_000_000) throw new ValidationError(`${field} is too large`);
  return n;
}

export function date(v: unknown, field: string): string {
  const s = str(v, 10);
  if (!isValidDate(s)) throw new ValidationError(`${field} must be a date (YYYY-MM-DD)`);
  return s;
}

/** Indian mobile number → 10 digits, or null when empty. */
export function mobile(v: unknown, field: string): string | null {
  let d = str(v, 30).replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) throw new ValidationError(`${field} must be a 10-digit Indian mobile number`);
  return d;
}

export const ID_TYPES = ['Aadhaar', 'PAN', 'Passport', 'Driving licence', 'Voter ID', 'Other'];
export const METHODS = ['razorpay', 'upi', 'cash', 'bank', 'other'] as const;

const newId = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// ---------- settings ----------

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string | null }>();
  return row?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string | null) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

// ---------- rows ----------

export interface UnitRow {
  code: string;
  floor: string;
  sort: number;
  rent_free: number;
  note: string | null;
}

export interface TenancyRow {
  id: string;
  unit_code: string;
  contact_name: string;
  phone: string | null;
  whatsapp: string | null;
  start_date: string;
  end_date: string | null;
  base_rent: number;
  deposit: number;
  deposit_refund: number | null;
  deposit_refunded_on: string | null;
  deposit_maintenance: number | null;
  bill_from: string | null;
  next_increase_on: string | null;
  notes: string | null;
  created_at: string;
}

export interface PersonRow {
  id: string;
  tenancy_id: string;
  name: string;
  id_type: string | null;
  drive_file_id: string | null;
  drive_file_name: string | null;
  id_uploaded_at: string | null;
  address: string | null;
  back_file_id: string | null;
  back_file_name: string | null;
}

export interface PaymentRow {
  id: string;
  tenancy_id: string;
  amount: number;
  paid_on: string;
  method: string;
  reference: string | null;
  rzp_payment_id: string | null;
  test: number;
  note: string | null;
  created_by: string | null;
  created_at: string;
}

// ---------- loading everything (24-ish units: small enough to compute in memory) ----------

interface State {
  units: UnitRow[];
  tenancies: TenancyRow[];
  paidBy: Map<string, number>;
  people: Map<string, PersonRow[]>;
  lastSent: Map<string, string>;
}

/**
 * Everything the rent rules need, in one trip to the database. `extra` statements ride along in the
 * same trip (the database can be far from the phone, so each trip costs time); their results come back as `more`.
 */
async function loadStateWith(db: D1Database, extra: D1PreparedStatement[]): Promise<{ state: State; more: D1Result[] }> {
  const [units, tenancies, sums, people, sent, ...more] = await db.batch([
    db.prepare('SELECT code, floor, sort, rent_free, note FROM units ORDER BY sort, code'),
    db.prepare('SELECT * FROM tenancies ORDER BY start_date'),
    db.prepare('SELECT tenancy_id, SUM(amount) AS paid FROM payments GROUP BY tenancy_id'),
    db.prepare('SELECT * FROM people ORDER BY created_at'),
    db.prepare("SELECT tenancy_id, MAX(sent_at) AS sent_at FROM payment_links WHERE sent_at IS NOT NULL GROUP BY tenancy_id"),
    ...extra,
  ]);
  const paidBy = new Map<string, number>();
  for (const r of sums.results as any[]) paidBy.set(r.tenancy_id, Number(r.paid) || 0);
  const peopleBy = new Map<string, PersonRow[]>();
  for (const p of people.results as unknown as PersonRow[]) {
    if (!peopleBy.has(p.tenancy_id)) peopleBy.set(p.tenancy_id, []);
    peopleBy.get(p.tenancy_id)!.push(p);
  }
  const lastSent = new Map<string, string>();
  for (const r of sent.results as any[]) lastSent.set(r.tenancy_id, r.sent_at);
  const state = {
    units: units.results as unknown as UnitRow[],
    tenancies: tenancies.results as unknown as TenancyRow[],
    paidBy,
    people: peopleBy,
    lastSent,
  };
  return { state, more };
}

async function loadState(db: D1Database): Promise<State> {
  return (await loadStateWith(db, [])).state;
}

const isOpen = (t: TenancyRow, today: string) => !t.end_date || t.end_date > today;

export type UnitStatus = 'paid' | 'pending' | 'vacant' | 'free' | 'upcoming';

function tenancySummary(t: TenancyRow, s: State, today: string) {
  const ledger = buildLedger(t, s.paidBy.get(t.id) || 0, today);
  const people = s.people.get(t.id) || [];
  return {
    id: t.id,
    unit_code: t.unit_code,
    contact_name: t.contact_name,
    phone: t.phone,
    whatsapp: t.whatsapp,
    start_date: t.start_date,
    end_date: t.end_date,
    base_rent: t.base_rent,
    deposit: t.deposit,
    deposit_refund: t.deposit_refund,
    deposit_refunded_on: t.deposit_refunded_on,
    deposit_maintenance: t.deposit_maintenance,
    bill_from: t.bill_from,
    next_increase_on: t.next_increase_on,
    notes: t.notes,
    collectable: ledger.collectable,
    unpaidMonths: ledger.unpaidMonths,
    owedThroughEnd: ledger.owedThroughEnd,
    currentRent: ledger.currentRent,
    outstanding: ledger.outstanding,
    pendingMonths: ledger.pendingMonths,
    nextDueDate: ledger.nextDueDate,
    nextRent: ledger.nextRent,
    nextIncreaseOn: ledger.nextIncreaseOn,
    nextIncreaseRent: ledger.nextIncreaseRent,
    peopleCount: people.length,
    idsMissing: people.filter((p) => !p.drive_file_id).length,
    lastSentAt: s.lastSent.get(t.id) || null,
  };
}

function unitStatus(u: UnitRow, t: ReturnType<typeof tenancySummary> | null, today: string): UnitStatus {
  if (u.rent_free) return 'free';
  if (!t) return 'vacant';
  if (t.start_date > today) return 'upcoming';
  return t.outstanding > 0 ? 'pending' : 'paid';
}

/** Every unit with its current tenancy, plus former tenants who still owe money. */
export async function overview(db: D1Database, today: string) {
  return overviewOf(await loadState(db), today);
}

function overviewOf(s: State, today: string) {
  const units = s.units.map((u) => {
    const open = s.tenancies.filter((t) => t.unit_code === u.code && isOpen(t, today));
    const t = open.length ? tenancySummary(open[open.length - 1], s, today) : null;
    return { ...u, rent_free: Boolean(u.rent_free), tenancy: t, status: unitStatus(u, t, today) };
  });
  const former = s.tenancies
    .filter((t) => !isOpen(t, today))
    .map((t) => tenancySummary(t, s, today))
    .filter((t) => t.owedThroughEnd > 0);
  return { today, units, former, state: s };
}

// ---------- dashboard ----------

export async function dashboard(db: D1Database, today: string) {
  const monthStart = today.slice(0, 8) + '01';
  const [fyStart, fyEnd] = financialYear(today);
  // One trip to the database for the whole Home screen.
  const { state, more } = await loadStateWith(db, [
    db.prepare('SELECT amount, paid_on, test FROM payments WHERE paid_on >= ? AND paid_on <= ?').bind(fyStart, fyEnd),
    db.prepare(
      `SELECT p.amount, p.paid_on, p.method, p.test, t.unit_code, t.contact_name FROM payments p JOIN tenancies t ON t.id = p.tenancy_id
       ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 8`
    ),
    db.prepare("SELECT unit_code AS unit, COUNT(*) AS n FROM id_uploads WHERE status = 'new' GROUP BY unit_code ORDER BY unit_code"),
  ]);
  const { units, former } = overviewOf(state, today);
  const pays = more[0].results as { amount: number; paid_on: string; test: number }[];
  const recent = more[1].results;
  const idsWaiting = more[2].results as { unit: string; n: number }[];

  const mtd = pays.filter((p) => p.paid_on >= monthStart && p.paid_on <= today).reduce((a, p) => a + p.amount, 0);
  const ytd = pays.filter((p) => p.paid_on <= today).reduce((a, p) => a + p.amount, 0);
  const testTotal = pays.filter((p) => p.test).reduce((a, p) => a + p.amount, 0);

  // Rent that fell due in each month of this financial year, and what was collected.
  const months: { month: string; due: number; collected: number }[] = [];
  for (let m = fyStart.slice(0, 7); m <= today.slice(0, 7); m = addMonths(m + '-01', 1).slice(0, 7)) {
    months.push({ month: m, due: 0, collected: 0 });
  }
  const byMonth = new Map(months.map((m) => [m.month, m]));
  // Post-paid: a month's rent "falls due" in the month its due date (the 10th of the next month) is in.
  for (const t of state.tenancies) {
    for (const p of monthPeriods(t, today)) {
      const row = byMonth.get(p.due.slice(0, 7));
      if (row) row.due += p.rent;
    }
  }
  for (const p of pays) {
    const row = byMonth.get(p.paid_on.slice(0, 7));
    if (row) row.collected += p.amount;
  }

  const current = units.filter((u) => u.tenancy && u.status !== 'free');
  const pending = [
    ...units.filter((u) => u.status === 'pending').map((u) => ({ ...pendingItem(u.tenancy!), unit: u.code, former: false })),
    ...former.map((t) => ({ ...pendingItem(t), amount: t.owedThroughEnd, months: Math.max(1, t.pendingMonths), unit: t.unit_code, former: true })),
  ].sort((a, b) => b.months - a.months || b.amount - a.amount);

  const rentable = units.filter((u) => !u.rent_free);
  const weekAhead = new Date(Date.parse(today + 'T00:00:00Z') + 7 * 86400_000).toISOString().slice(0, 10);
  const upcoming = units
    .filter((u) => u.tenancy && !u.rent_free && u.tenancy.nextDueDate && u.tenancy.nextDueDate <= weekAhead)
    .map((u) => ({ unit: u.code, name: u.tenancy!.contact_name, date: u.tenancy!.nextDueDate!, amount: u.tenancy!.nextRent || 0, tenancyId: u.tenancy!.id }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    units, // for the "Send rent links" bar (not sent to the phone)
    idsWaiting,
    upcoming,
    recent,
    // Rent & occupancy grid: from the 1st, a unit turns red as soon as last month's rent is unpaid (not only once it's
    // overdue on the 10th), and goes green only when every month that has ended is paid in full.
    unitMap: units.map((u) => {
      const t = u.tenancy;
      const owes = (u.status === 'paid' || u.status === 'pending') && t && (t.collectable > 0 || t.outstanding > 0);
      return {
        code: u.code,
        floor: u.floor,
        status: owes ? 'pending' : u.status === 'pending' ? 'paid' : u.status,
        months: owes ? Math.max(t.unpaidMonths, t.pendingMonths, 1) : 0,
        name: t?.contact_name || null,
      };
    }),
    rentMonth: addMonths(monthStart, -1).slice(0, 7),
    today,
    financialYear: { start: fyStart, end: fyEnd },
    collected: { mtd, ytd, testTotal },
    dueThisMonth: byMonth.get(today.slice(0, 7))?.due ?? 0,
    pendingTotal: pending.reduce((a, p) => a + p.amount, 0),
    pendingUnits: pending.length,
    depositsHeld: state.tenancies.filter((t) => !t.deposit_refunded_on).reduce((a, t) => a + t.deposit, 0),
    occupied: current.filter((u) => u.status !== 'upcoming').length,
    rentableUnits: rentable.length,
    vacant: rentable.filter((u) => u.status === 'vacant').map((u) => u.code),
    monthlyRentRoll: current.reduce((a, u) => a + (u.tenancy?.currentRent || 0), 0),
    months,
    pending,
  };
}

function pendingItem(t: ReturnType<typeof tenancySummary>) {
  return {
    tenancyId: t.id,
    name: t.contact_name,
    months: t.pendingMonths,
    amount: t.outstanding,
    lastSentAt: t.lastSentAt,
    hasPhone: Boolean(t.whatsapp || t.phone),
  };
}

// ---------- security guard's screen: months only, no amounts ----------

export async function securityView(db: D1Database, today: string) {
  const { units } = await overview(db, today);
  return {
    today,
    units: units.map((u) => ({
      code: u.code,
      floor: u.floor,
      status: u.status,
      months: u.status === 'pending' ? u.tenancy!.pendingMonths : 0,
      name: u.tenancy?.contact_name ?? null,
      action: u.status === 'pending' ? 'Remind tenant' : null,
    })),
  };
}

// ---------- units ----------

export async function addUnit(db: D1Database, body: any) {
  const code = str(body?.code, 12).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(code)) throw new ValidationError('Unit code must be letters and numbers, e.g. G7');
  const floor = str(body?.floor, 30) || 'Other';
  const exists = await db.prepare('SELECT 1 FROM units WHERE code = ?').bind(code).first();
  if (exists) throw new ValidationError(`Unit ${code} already exists`);
  const max = await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM units WHERE floor = ?').bind(floor).first<{ m: number }>();
  const maxAll = await db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM units').first<{ m: number }>();
  const sort = max && max.m ? max.m + 1 : Math.ceil(((maxAll?.m || 0) + 1) / 100) * 100 + 1;
  await db.prepare('INSERT INTO units (code, floor, sort) VALUES (?, ?, ?)').bind(code, floor, sort).run();
  return code;
}

export async function updateUnit(db: D1Database, code: string, body: any, rentFreePin = '1234') {
  const unit = await db.prepare('SELECT * FROM units WHERE code = ?').bind(code).first<UnitRow>();
  if (!unit) throw new NotFoundError('Unit not found');
  const rentFree = body?.rent_free === undefined ? unit.rent_free : body.rent_free ? 1 : 0;
  // Turning rent-free ON needs the PIN (checked here, never sent to the browser).
  if (rentFree && !unit.rent_free && str(body?.pin, 20) !== rentFreePin) throw new ValidationError('Wrong PIN');
  const note = body?.note === undefined ? unit.note : str(body.note, 300) || null;
  await db.prepare('UPDATE units SET rent_free = ?, note = ? WHERE code = ?').bind(rentFree, note, code).run();
  if (rentFree) {
    // A rent-free unit (the security guard's) charges nothing, from the start of the stay.
    await db.prepare('UPDATE tenancies SET base_rent = 0, updated_at = ? WHERE unit_code = ? AND end_date IS NULL').bind(nowIso(), code).run();
  }
}

export async function unitDetail(db: D1Database, code: string, today: string) {
  // One trip to the database: the unit, the rent state, and this unit's payments and links.
  const { state: s, more } = await loadStateWith(db, [
    db.prepare('SELECT * FROM units WHERE code = ?').bind(code),
    db.prepare('SELECT p.* FROM payments p JOIN tenancies t ON t.id = p.tenancy_id WHERE t.unit_code = ? ORDER BY p.paid_on DESC, p.created_at DESC').bind(code),
    db.prepare('SELECT l.* FROM payment_links l JOIN tenancies t ON t.id = l.tenancy_id WHERE t.unit_code = ? ORDER BY l.created_at DESC').bind(code),
  ]);
  const unit = more[0].results[0] as unknown as UnitRow | undefined;
  if (!unit) throw new NotFoundError('Unit not found');
  const all = s.tenancies.filter((t) => t.unit_code === code);
  const openRow = [...all].reverse().find((t) => isOpen(t, today)) || null;

  let current: any = null;
  if (openRow) {
    const ledger: Ledger = buildLedger(openRow, s.paidBy.get(openRow.id) || 0, today);
    const payments = { results: (more[1].results as any[]).filter((p) => p.tenancy_id === openRow.id) };
    const links = { results: (more[2].results as any[]).filter((l) => l.tenancy_id === openRow.id).slice(0, 5) };
    current = {
      ...tenancySummary(openRow, s, today),
      periods: [...ledger.periods].reverse(),
      totalDue: ledger.totalDue,
      totalPaid: ledger.totalPaid,
      people: s.people.get(openRow.id) || [],
      payments: payments.results,
      links: links.results,
    };
  }
  const past = all
    .filter((t) => t !== openRow)
    .reverse()
    .map((t) => ({ ...tenancySummary(t, s, today), people: s.people.get(t.id) || [], paidTotal: s.paidBy.get(t.id) || 0 }));
  return { unit: { ...unit, rent_free: Boolean(unit.rent_free) }, current, past, today };
}

// ---------- tenancies ----------

function tenancyFields(body: any, rentFree: boolean) {
  const contact_name = str(body?.contact_name, 80);
  if (!contact_name) throw new ValidationError('Tenant name is required');
  const phone = mobile(body?.phone, 'Phone');
  const whatsapp = mobile(body?.whatsapp, 'WhatsApp number') ?? phone;
  const start_date = date(body?.start_date, 'Move-in date');
  // Tenants who were here before the app: charge from a later date, with an owner-entered next increase.
  const existing = body?.existing === true || body?.existing === 'on' || body?.existing === 'true';
  let bill_from: string | null = null;
  let next_increase_on: string | null = null;
  if (existing) {
    bill_from = date(body?.bill_from, 'Charge rent from');
    if (bill_from <= start_date) bill_from = null;
    next_increase_on = str(body?.next_increase_on, 10) ? date(body?.next_increase_on, 'Next 5% increase') : null;
    if (next_increase_on && next_increase_on <= start_date) throw new ValidationError('The next 5% increase must be after the move-in date');
  }
  return {
    contact_name,
    phone,
    whatsapp,
    start_date,
    bill_from,
    next_increase_on,
    base_rent: rentFree ? 0 : rupees(body?.base_rent, 'Rent', { min: 1 }),
    deposit: rupees(body?.deposit ?? 0, 'Deposit'),
    notes: str(body?.notes, 500) || null,
  };
}

export async function createTenancy(db: D1Database, body: any) {
  const code = str(body?.unit_code, 12).toUpperCase();
  const unit = await db.prepare('SELECT * FROM units WHERE code = ?').bind(code).first<UnitRow>();
  if (!unit) throw new NotFoundError('Unit not found');
  const open = await db.prepare('SELECT id FROM tenancies WHERE unit_code = ? AND end_date IS NULL').bind(code).first();
  if (open) throw new ValidationError(`${code} already has a tenant. Record their move-out first.`);
  const f = tenancyFields(body, Boolean(unit.rent_free));
  const id = newId();
  const stmts = [
    db
      .prepare(
        'INSERT INTO tenancies (id, unit_code, contact_name, phone, whatsapp, start_date, bill_from, next_increase_on, base_rent, deposit, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(id, code, f.contact_name, f.phone, f.whatsapp, f.start_date, f.bill_from, f.next_increase_on, f.base_rent, f.deposit, f.notes),
  ];
  const people: any[] = Array.isArray(body?.people) && body.people.length ? body.people : [{ name: f.contact_name }];
  for (const p of people.slice(0, 12)) {
    const name = str(p?.name, 80);
    if (!name) continue;
    stmts.push(db.prepare('INSERT INTO people (id, tenancy_id, name, id_type) VALUES (?, ?, ?, ?)').bind(newId(), id, name, idType(p?.id_type)));
  }
  await db.batch(stmts);
  return id;
}

const idType = (v: unknown) => {
  const s = str(v, 30);
  return ID_TYPES.includes(s) ? s : null;
};

async function getTenancy(db: D1Database, id: string) {
  const t = await db.prepare('SELECT * FROM tenancies WHERE id = ?').bind(id).first<TenancyRow>();
  if (!t) throw new NotFoundError('Tenancy not found');
  return t;
}

export async function updateTenancy(db: D1Database, id: string, body: any) {
  const t = await getTenancy(db, id);
  const unit = await db.prepare('SELECT rent_free FROM units WHERE code = ?').bind(t.unit_code).first<{ rent_free: number }>();
  const f = tenancyFields({ ...t, existing: Boolean(t.bill_from || t.next_increase_on), ...body }, Boolean(unit?.rent_free));
  if (t.end_date && f.start_date >= t.end_date) throw new ValidationError('Move-in date must be before the move-out date');
  await db
    .prepare(
      'UPDATE tenancies SET contact_name = ?, phone = ?, whatsapp = ?, start_date = ?, bill_from = ?, next_increase_on = ?, base_rent = ?, deposit = ?, notes = ?, updated_at = ? WHERE id = ?'
    )
    .bind(f.contact_name, f.phone, f.whatsapp, f.start_date, f.bill_from, f.next_increase_on, f.base_rent, f.deposit, f.notes, nowIso(), id)
    .run();
}

export async function endTenancy(db: D1Database, id: string, body: any) {
  const t = await getTenancy(db, id);
  const end = date(body?.end_date, 'Move-out date');
  if (end < t.start_date) throw new ValidationError('Move-out date can’t be before the move-in date');
  await db.prepare('UPDATE tenancies SET end_date = ?, updated_at = ? WHERE id = ?').bind(end, nowIso(), id).run();
}

/** What the deposit settlement looks like for a tenant who has moved out (or is moving out). */
export async function settlementPreview(db: D1Database, id: string, today: string) {
  const t = await getTenancy(db, id);
  if (!t.end_date) throw new ValidationError('Record the move-out date first');
  const paid = await db.prepare('SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE tenancy_id = ?').bind(id).first<{ paid: number }>();
  const ledger = buildLedger(t, paid?.paid || 0, today);
  const maintenance = Math.min(t.deposit, ledger.currentRent);
  const owed = Math.max(0, ledger.owedThroughEnd);
  const fromDeposit = Math.min(owed, Math.max(0, t.deposit - maintenance));
  return {
    deposit: t.deposit,
    maintenance,
    owed,
    unpaidMonths: ledger.periods.filter((p) => p.paid < p.rent).map((p) => ({ month: monthLabel(p.month), amount: p.rent - p.paid, days: p.days, full: p.full })),
    fromDeposit,
    refund: t.deposit - maintenance - fromDeposit,
    stillOwed: owed - fromDeposit,
    done: Boolean(t.deposit_refunded_on),
  };
}

/**
 * Settles the deposit at move-out: keeps the maintenance amount (one month's rent by default),
 * optionally takes the rent still owed from the deposit (recorded as a payment), and records the refund.
 */
export async function settleDeposit(db: D1Database, id: string, body: any, by: string, today: string) {
  const t = await getTenancy(db, id);
  if (!t.end_date) throw new ValidationError('Record the move-out date first');
  if (t.deposit_refunded_on) throw new ValidationError('The deposit has already been settled');
  const on = date(body?.date, 'Refund date');
  const maintenance = rupees(body?.maintenance ?? 0, 'Maintenance');
  if (maintenance > t.deposit) throw new ValidationError('Maintenance can’t be more than the deposit');
  const preview = await settlementPreview(db, id, today);
  const fromDeposit = body?.take_rent === false ? 0 : Math.min(preview.owed, t.deposit - maintenance);
  const refund = t.deposit - maintenance - fromDeposit;
  const stmts = [
    db
      .prepare('UPDATE tenancies SET deposit_maintenance = ?, deposit_refund = ?, deposit_refunded_on = ?, updated_at = ? WHERE id = ?')
      .bind(maintenance, refund, on, nowIso(), id),
  ];
  if (fromDeposit > 0) {
    stmts.push(
      db
        .prepare("INSERT INTO payments (id, tenancy_id, amount, paid_on, method, reference, note, created_by) VALUES (?, ?, ?, ?, 'other', 'From deposit', 'Rent taken from the deposit at move-out', ?)")
        .bind(newId(), id, fromDeposit, on, by)
    );
  }
  await db.batch(stmts);
  return { maintenance, fromDeposit, refund };
}

export async function deleteTenancy(db: D1Database, id: string) {
  await getTenancy(db, id);
  const pays = await db.prepare('SELECT COUNT(*) AS n FROM payments WHERE tenancy_id = ?').bind(id).first<{ n: number }>();
  if (pays && pays.n > 0) throw new ValidationError('This tenancy has payments. Record a move-out instead of deleting it.');
  await db.batch([
    db.prepare('DELETE FROM people WHERE tenancy_id = ?').bind(id),
    db.prepare('DELETE FROM payment_links WHERE tenancy_id = ?').bind(id),
    db.prepare('DELETE FROM tenancies WHERE id = ?').bind(id),
  ]);
}

/**
 * Removes a tenant who has moved out, with everything recorded for them: payments, people and
 * rent links. For test entries and mistakes; the route asks for the owner's PIN.
 * A current tenant can't be removed this way (move them out first), so one tap can't wipe
 * someone who lives there. ID photos already in Google Drive are not touched.
 */
export async function deletePastTenancy(db: D1Database, id: string) {
  const t = await getTenancy(db, id);
  if (!t.end_date) throw new ValidationError('Only a tenant who has moved out can be deleted here. Record their move-out first.');
  const pays = await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM payments WHERE tenancy_id = ?').bind(id).first<{ n: number; total: number }>();
  await db.batch([
    db.prepare('UPDATE id_uploads SET tenancy_id = NULL WHERE tenancy_id = ?').bind(id), // photos stay with the unit
    db.prepare('DELETE FROM payments WHERE tenancy_id = ?').bind(id),
    db.prepare('DELETE FROM payment_links WHERE tenancy_id = ?').bind(id),
    db.prepare('DELETE FROM people WHERE tenancy_id = ?').bind(id),
    db.prepare('DELETE FROM tenancies WHERE id = ?').bind(id),
  ]);
  return { name: t.contact_name, unit: t.unit_code, payments: pays?.n ?? 0, paid: pays?.total ?? 0 };
}

// ---------- people ----------

export async function addPerson(db: D1Database, tenancyId: string, body: any) {
  await getTenancy(db, tenancyId);
  const name = str(body?.name, 80);
  if (!name) throw new ValidationError('Name is required');
  const id = newId();
  await db.prepare('INSERT INTO people (id, tenancy_id, name, id_type) VALUES (?, ?, ?, ?)').bind(id, tenancyId, name, idType(body?.id_type)).run();
  return id;
}

export async function getPerson(db: D1Database, id: string) {
  const p = await db
    .prepare('SELECT p.*, t.unit_code FROM people p JOIN tenancies t ON t.id = p.tenancy_id WHERE p.id = ?')
    .bind(id)
    .first<PersonRow & { unit_code: string }>();
  if (!p) throw new NotFoundError('Person not found');
  return p;
}

export async function updatePerson(db: D1Database, id: string, body: any) {
  const p = await getPerson(db, id);
  const name = body?.name === undefined ? p.name : str(body.name, 80);
  if (!name) throw new ValidationError('Name is required');
  const type = body?.id_type === undefined ? p.id_type : idType(body.id_type);
  const address = body?.address === undefined ? p.address : str(body.address, 300) || null;
  await db.prepare('UPDATE people SET name = ?, id_type = ?, address = ? WHERE id = ?').bind(name, type, address, id).run();
}

export async function setPersonIdFile(db: D1Database, id: string, fileId: string, fileName: string) {
  await db.prepare('UPDATE people SET drive_file_id = ?, drive_file_name = ?, id_uploaded_at = ? WHERE id = ?').bind(fileId, fileName, nowIso(), id).run();
}

export async function deletePerson(db: D1Database, id: string) {
  await getPerson(db, id);
  await db.prepare('DELETE FROM people WHERE id = ?').bind(id).run();
}

// ---------- payments ----------

export async function recordPayment(db: D1Database, body: any, by: string, today: string) {
  const t = await getTenancy(db, str(body?.tenancy_id, 60));
  const amount = rupees(body?.amount, 'Amount', { min: 1 });
  const paid_on = date(body?.paid_on, 'Payment date');
  if (paid_on > today) throw new ValidationError('Payment date can’t be in the future');
  const method = str(body?.method, 20);
  if (!(METHODS as readonly string[]).includes(method)) throw new ValidationError('Choose how it was paid');
  const reference = str(body?.reference, 80).replace(/\s+/g, '').toUpperCase() || null;
  if (method === 'upi') {
    if (!reference) throw new ValidationError('A UPI UTR / reference number is required');
    if (!/^[A-Z0-9]{8,35}$/.test(reference) || !/\d{6}/.test(reference)) throw new ValidationError('Enter a valid UPI UTR / reference number');
    const duplicate = await db.prepare("SELECT t.unit_code, p.paid_on FROM payments p JOIN tenancies t ON t.id = p.tenancy_id WHERE upper(replace(p.reference, ' ', '')) = ? LIMIT 1").bind(reference).first<{ unit_code: string; paid_on: string }>();
    if (duplicate) throw new ValidationError('This UTR is already recorded for ' + duplicate.unit_code + ' on ' + duplicate.paid_on);
  }
  const id = newId();
  await db
    .prepare('INSERT INTO payments (id, tenancy_id, amount, paid_on, method, reference, note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, t.id, amount, paid_on, method, reference, str(body?.note, 300) || null, by)
    .run();
  return id;
}

/** A screenshot is evidence to review, never an automatic payment. */
export async function savePaymentReview(db: D1Database, review: {
  id: string; tenancyId: string | null; driveFileId: string | null; fileName: string;
  amount: number | null; paidOn: string | null; paidAt: string | null; utr: string | null;
  payer: string | null; payee: string | null; bankApp: string | null; riskFlags: string[];
  riskNote: string | null; uploadedBy: string;
}) {
  await db.prepare("INSERT INTO payment_screenshot_reviews (id, tenancy_id, drive_file_id, file_name, amount, paid_on, paid_at, utr, payer, payee, bank_app, risk_flags, risk_note, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(review.id, review.tenancyId, review.driveFileId, review.fileName, review.amount, review.paidOn, review.paidAt,
      review.utr, review.payer, review.payee, review.bankApp, JSON.stringify(review.riskFlags), review.riskNote, review.uploadedBy).run();
}

export async function listPaymentReviews(db: D1Database) {
  const rows = await db.prepare("SELECT r.*, t.unit_code, t.contact_name FROM payment_screenshot_reviews r LEFT JOIN tenancies t ON t.id = r.tenancy_id WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100").all<any>();
  return rows.results.map((r) => ({
    ...r,
    risk_flags: (() => { try { return JSON.parse(r.risk_flags || '[]'); } catch { return []; } })(),
    image_url: r.drive_file_id ? 'https://drive.google.com/file/d/' + encodeURIComponent(r.drive_file_id) + '/view' : null,
  }));
}

/** Confirms a reviewed screenshot exactly once after the owner checks the bank statement. */
export async function confirmPaymentReview(db: D1Database, id: string, body: any, by: string, today: string) {
  const review = await db.prepare("SELECT * FROM payment_screenshot_reviews WHERE id = ? AND status = 'pending'").bind(id).first<any>();
  if (!review) throw new NotFoundError('This screenshot is no longer waiting for review');
  const tenancyId = str(body?.tenancy_id, 60) || review.tenancy_id;
  const t = await getTenancy(db, tenancyId);
  const amount = rupees(body?.amount ?? review.amount, 'Amount', { min: 1 });
  const paid_on = date(body?.paid_on ?? review.paid_on, 'Payment date');
  if (paid_on > today) throw new ValidationError('Payment date can’t be in the future');
  const reference = str(body?.utr ?? review.utr, 80).replace(/\s+/g, '').toUpperCase() || null;
  if (!reference) throw new ValidationError('A UPI UTR / reference number is required');
  if (!/^[A-Z0-9]{8,35}$/.test(reference) || !/\d{6}/.test(reference)) throw new ValidationError('Enter a valid UPI UTR / reference number');
  const paymentId = newId();
  const now = nowIso();
  const insert = await db.prepare("INSERT INTO payments (id, tenancy_id, amount, paid_on, method, reference, note, created_by) SELECT ?, ?, ?, ?, 'upi', ?, 'Confirmed against bank statement', ? WHERE EXISTS (SELECT 1 FROM payment_screenshot_reviews WHERE id = ? AND status = 'pending') AND NOT EXISTS (SELECT 1 FROM payments WHERE ? IS NOT NULL AND upper(replace(reference, ' ', '')) = ?) AND NOT EXISTS (SELECT 1 FROM payment_screenshot_reviews WHERE id <> ? AND status = 'pending' AND upper(replace(utr, ' ', '')) = ?)")
    .bind(paymentId, t.id, amount, paid_on, reference, by, id, reference, reference, id, reference).run();
  if (Number((insert.meta as any)?.changes || 0) !== 1) throw new ValidationError('This UTR is already recorded, or the screenshot was already reviewed');
  const update = await db.prepare("UPDATE payment_screenshot_reviews SET status = 'received', tenancy_id = ?, payment_id = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'")
    .bind(t.id, paymentId, now, id).run();
  if (Number((update.meta as any)?.changes || 0) !== 1) {
    await db.prepare('DELETE FROM payments WHERE id = ?').bind(paymentId).run();
    throw new ValidationError('This screenshot was already reviewed');
  }
  return { paymentId, unit: t.unit_code, name: t.contact_name, amount, paid_on };
}

export async function dismissPaymentReview(db: D1Database, id: string) {
  const r = await db.prepare("UPDATE payment_screenshot_reviews SET status = 'not_received', reviewed_at = ? WHERE id = ? AND status = 'pending'").bind(nowIso(), id).run();
  if (!Number((r.meta as any)?.changes || 0)) throw new NotFoundError('This screenshot is no longer waiting for review');
}
/** Records a Razorpay payment once (the payment id is unique). Returns true if it was new. */
export async function recordRazorpayPayment(
  db: D1Database,
  p: { tenancyId: string; amount: number; paidOn: string; paymentId: string; linkId: string; test: boolean }
) {
  const res = await db
    .prepare(
      "INSERT OR IGNORE INTO payments (id, tenancy_id, amount, paid_on, method, reference, rzp_payment_id, test, created_by) VALUES (?, ?, ?, ?, 'razorpay', ?, ?, ?, 'razorpay')"
    )
    .bind(newId(), p.tenancyId, p.amount, p.paidOn, p.linkId, p.paymentId, p.test ? 1 : 0)
    .run();
  return Number((res.meta as any)?.changes || 0) > 0;
}

export async function listPayments(db: D1Database, from: string, to: string) {
  return (
    await db
      .prepare(
        `SELECT p.*, t.unit_code, t.contact_name FROM payments p JOIN tenancies t ON t.id = p.tenancy_id
         WHERE p.paid_on >= ? AND p.paid_on <= ? ORDER BY p.paid_on DESC, p.created_at DESC`
      )
      .bind(from, to)
      .all()
  ).results;
}

export async function deletePayment(db: D1Database, id: string) {
  const res = await db.prepare('DELETE FROM payments WHERE id = ?').bind(id).run();
  if (!Number((res.meta as any)?.changes || 0)) throw new NotFoundError('Payment not found');
}

export async function deleteTestPayments(db: D1Database) {
  const res = await db.prepare('DELETE FROM payments WHERE test = 1').run();
  return Number((res.meta as any)?.changes || 0);
}

// ---------- export ----------

export async function exportAll(db: D1Database) {
  const tables = ['units', 'tenancies', 'people', 'payments', 'payment_links', 'payment_screenshot_reviews'];
  const results = await db.batch(tables.map((t) => db.prepare(`SELECT * FROM ${t}`)));
  return {
    app: 'challaghatta-rent',
    exported_at: nowIso(),
    ...Object.fromEntries(tables.map((t, i) => [t, results[i].results])),
  };
}

export { getTenancy };
