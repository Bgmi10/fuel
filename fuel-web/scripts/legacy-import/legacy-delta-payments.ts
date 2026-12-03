/**
 * legacy-delta-payments.ts
 * Pure logic for the "what is new since the first import" payments:
 *   - payments of NEW memberships  -> real dates / modes / instalments
 *   - payments that arrive for an EXISTING invoice (balance paid later) -> added to that invoice
 *   - payments that match no membership -> listed, never guessed
 * Payments already in the DB (receipt LEGACY-RC-<old payment id>) are skipped.
 */
import { norm } from './legacy-transform';
import type { ImportPlan } from './legacy-transform';
import { readPayments, genId } from './legacy-payments-transform';
import type { DbInvoice, Row } from './legacy-payments-transform';

export interface DeltaPaymentOpts {
  modeMap: Record<string, string>;
  /** receipt numbers already in the DB */
  existingReceipts: Set<string>;
  /** "now" (UTC): nothing is dated in the future */
  now: Date;
}

export interface DeltaPay {
  id: string;
  receiptNumber: string;
  invoiceId: string;
  memberId: string;
  amount: number; // paise
  paymentMode: string;
  paymentType: 'INITIAL' | 'BALANCE';
  status: string;
  notes: string;
  paidAt: Date;
}

export interface InvoiceTopUp {
  invoiceId: string;
  legacyId: string;
  packageName: string;
  payments: DeltaPay[];
  newPaid: number;
  newBalance: number;
  newStatus: 'FULLY_PAID' | 'PARTIAL_PAID';
}

/** a payment that was only a placeholder (dated at the start of the membership) is replaced by the real one */
export interface FallbackReplacement {
  invoiceId: string;
  subscriptionId: string;
  memberId: string;
  legacyId: string;
  packageName: string;
  deletePaymentIds: string[];
  firstPaidAt: Date;
  staff: string | null;
  /** true when the placeholder was the invoice's only money, so the invoice date moves to the real payment date */
  setInvoiceDate: boolean;
}

export interface DeltaPaymentPlan {
  replacements: FallbackReplacement[];
  newPayments: DeltaPay[];
  topUps: InvoiceTopUp[];
  orphans: Record<string, string>[];
  exceptions: { type: string; legacyId: string; detail: string }[];
  stats: {
    reportPayments: number;
    alreadyInDb: number;
    newPaymentsCount: number;
    newPaymentsTotalPaise: number;
    topUpCount: number;
    topUpTotalPaise: number;
    replacedCount: number;
    orphanCount: number;
    orphanTotalPaise: number;
    byModePaise: Record<string, number>;
    dateOnlyPayments: number;
  };
}

const isoDate = (d: Date) =>
  `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

export function planDeltaPayments(
  plan: ImportPlan,
  files: { name: string; rows: Row[] }[],
  dbInvoices: DbInvoice[],
  opt: DeltaPaymentOpts,
): DeltaPaymentPlan {
  const exceptions: DeltaPaymentPlan['exceptions'] = [];
  const ex = (type: string, legacyId: string, detail: string) => exceptions.push({ type, legacyId, detail });

  // ---- all payments from all report files, one row per old payment id
  const seen = new Set<string>();
  const all = files
    .flatMap((f) => readPayments(f.rows, f.name))
    .filter((p) => (seen.has(p.paymentId) ? false : (seen.add(p.paymentId), true)));

  const fresh = all.filter((p) => !opt.existingReceipts.has(`LEGACY-RC-${p.paymentId}`));
  const stats: DeltaPaymentPlan['stats'] = {
    reportPayments: all.length,
    alreadyInDb: all.length - fresh.length,
    newPaymentsCount: 0,
    newPaymentsTotalPaise: 0,
    topUpCount: 0,
    topUpTotalPaise: 0,
    replacedCount: 0,
    orphanCount: 0,
    orphanTotalPaise: 0,
    byModePaise: {},
    dateOnlyPayments: 0,
  };

  const groups = new Map<string, typeof fresh>();
  for (const p of fresh) {
    if (p.amount <= 0) {
      ex('ZERO_AMOUNT_PAYMENT', p.legacyId, `payment ${p.paymentId} (${p.plan}) amount ${p.amount} ignored`);
      continue;
    }
    groups.set(p.key, [...(groups.get(p.key) ?? []), p]);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime() || Number(a.paymentId) - Number(b.paymentId));
  }

  const mode = (m: string) => opt.modeMap[m] ?? m;
  const count = (np: DeltaPay) => {
    stats.newPaymentsCount++;
    stats.newPaymentsTotalPaise += np.amount;
    stats.byModePaise[np.paymentMode] = (stats.byModePaise[np.paymentMode] ?? 0) + np.amount;
  };

  // ---- 1. payments of NEW memberships
  const newPayments: DeltaPay[] = [];
  for (const s of plan.subs) {
    const list = groups.get(s.key) ?? [];
    groups.delete(s.key);
    const status = s.paymentStatus ?? 'PAID';
    const rows: DeltaPay[] = list.map((p, i) => {
      if (p.dateOnly) stats.dateOnlyPayments++;
      return {
        id: genId(),
        receiptNumber: `LEGACY-RC-${p.paymentId}`,
        invoiceId: s.invoiceId,
        memberId: s.memberId,
        amount: p.amount * 100,
        paymentMode: mode(p.mode),
        paymentType: i === 0 ? 'INITIAL' : 'BALANCE',
        status,
        notes: `Legacy payment #${p.paymentId}${p.remark ? ' | ' + p.remark : ''}`,
        paidAt: p.at,
      } as DeltaPay;
    });
    const sumPaise = rows.reduce((t, r) => t + r.amount, 0);

    if (sumPaise > s.paidAmount) {
      // more money in the payment report than on the membership row (paid after that export)
      const newFinal = Math.max(s.finalAmount, sumPaise);
      ex('LATER_PAYMENT_APPLIED', s.legacyId, `${s.rawPlan}: paid ${s.paidAmount / 100} -> ${sumPaise / 100}`);
      s.paidAmount = sumPaise;
      s.finalAmount = newFinal;
      s.packageAmount = Math.max(s.packageAmount, newFinal);
      s.discountAmount = s.packageAmount - newFinal;
      if (s.invoiceStatus !== 'CANCELLED' && s.invoiceStatus !== 'FULLY_PAID') {
        s.balanceAmount = newFinal - sumPaise;
        s.invoiceStatus = s.balanceAmount === 0 ? 'FULLY_PAID' : 'PARTIAL_PAID';
      }
      s.paymentStatus = s.paymentStatus ?? 'PAID';
    } else if (sumPaise < s.paidAmount) {
      // the membership row says more was paid than the report lists -> keep the money, label it honestly
      const diff = s.paidAmount - sumPaise;
      ex('PAYMENT_NOT_IN_REPORT', s.legacyId, `${s.rawPlan}: ${diff / 100} of ${s.paidAmount / 100} has no payment row (mode Legacy, dated at start)`);
      rows.push({
        id: genId(),
        receiptNumber: s.receiptNumber,
        invoiceId: s.invoiceId,
        memberId: s.memberId,
        amount: diff,
        paymentMode: 'Legacy',
        paymentType: rows.length ? 'BALANCE' : 'INITIAL',
        status,
        notes: 'Legacy payment (not in payment report)',
        paidAt: s.createdAt,
      });
    }
    if (rows.length) {
      s.createdAt = rows[0].paidAt;
      s.salesRepName = list[0]?.staff || null;
    }
    // nothing is dated in the future (queued renewals start later, but were sold now)
    if (s.createdAt.getTime() > opt.now.getTime()) s.createdAt = opt.now;
    for (const r of rows) {
      if (r.paidAt.getTime() > opt.now.getTime()) r.paidAt = opt.now;
      newPayments.push(r);
      count(r);
    }
  }

  // ---- 2. payments for invoices that are already in the DB (balance paid later)
  const dbByKey = new Map(
    dbInvoices.map((i) => [`${i.legacyId}|${norm(i.packageName)}|${isoDate(i.startDate)}|${isoDate(i.endDate)}`, i]),
  );
  const topUps: InvoiceTopUp[] = [];
  const replacements: FallbackReplacement[] = [];
  const PLACEHOLDER = 'Legacy payment (not in payment report)';
  for (const [key, list] of [...groups]) {
    const inv = dbByKey.get(key);
    if (!inv) continue;
    groups.delete(key);
    const sumPaise = list.reduce((t, p) => t + p.amount * 100, 0);

    // the DB holds a placeholder payment for this invoice, and the real payment(s) have now arrived
    const placeholders = inv.payments.filter((p) => (p.notes ?? '').startsWith(PLACEHOLDER));
    if (placeholders.length && sumPaise === placeholders.reduce((t, p) => t + p.amount, 0)) {
      const onlyPlaceholders = placeholders.length === inv.payments.length;
      const rows: DeltaPay[] = list.map((p, i) => {
        if (p.dateOnly) stats.dateOnlyPayments++;
        return {
          id: genId(),
          receiptNumber: `LEGACY-RC-${p.paymentId}`,
          invoiceId: inv.invoiceId,
          memberId: inv.memberId,
          amount: p.amount * 100,
          paymentMode: mode(p.mode),
          paymentType: onlyPlaceholders && i === 0 ? 'INITIAL' : 'BALANCE',
          status: placeholders[0].status,
          notes: `Legacy payment #${p.paymentId}${p.remark ? ' | ' + p.remark : ''}`,
          paidAt: p.at.getTime() > opt.now.getTime() ? opt.now : p.at,
        } as DeltaPay;
      });
      replacements.push({
        invoiceId: inv.invoiceId,
        subscriptionId: inv.subscriptionId,
        memberId: inv.memberId,
        legacyId: inv.legacyId,
        packageName: inv.packageName,
        deletePaymentIds: placeholders.map((p) => p.id),
        firstPaidAt: rows[0].paidAt,
        staff: list[0].staff || null,
        setInvoiceDate: onlyPlaceholders,
      });
      for (const r of rows) {
        newPayments.push(r);
        count(r);
      }
      stats.replacedCount++;
      ex('PLACEHOLDER_PAYMENT_REPLACED', inv.legacyId, `${inv.packageName}: placeholder replaced by the real payment(s) of ${sumPaise / 100}`);
      continue;
    }
    if (inv.invoiceStatus === 'CANCELLED') {
      ex('TOPUP_ON_CANCELLED_INVOICE', inv.legacyId, `${inv.packageName}: ${sumPaise / 100} not applied (invoice is cancelled)`);
      for (const p of list) groups.set(key + '#skipped#' + p.paymentId, [p]);
      continue;
    }
    const newPaid = inv.paidAmount + sumPaise;
    if (newPaid > inv.finalAmount) {
      ex('TOPUP_EXCEEDS_FINAL', inv.legacyId, `${inv.packageName}: paid ${inv.paidAmount / 100} + ${sumPaise / 100} is more than the final amount ${inv.finalAmount / 100} -> not applied`);
      for (const p of list) groups.set(key + '#skipped#' + p.paymentId, [p]);
      continue;
    }
    const rows: DeltaPay[] = list.map((p, i) => ({
      id: genId(),
      receiptNumber: `LEGACY-RC-${p.paymentId}`,
      invoiceId: inv.invoiceId,
      memberId: inv.memberId,
      amount: p.amount * 100,
      paymentMode: mode(p.mode),
      paymentType: inv.paidAmount === 0 && i === 0 ? 'INITIAL' : 'BALANCE',
      status: 'PAID',
      notes: `Legacy payment #${p.paymentId}${p.remark ? ' | ' + p.remark : ''}`,
      paidAt: p.at,
    }));
    const newBalance = inv.finalAmount - newPaid;
    topUps.push({
      invoiceId: inv.invoiceId,
      legacyId: inv.legacyId,
      packageName: inv.packageName,
      payments: rows,
      newPaid,
      newBalance,
      newStatus: newBalance === 0 ? 'FULLY_PAID' : 'PARTIAL_PAID',
    });
    for (const r of rows) {
      newPayments.push(r);
      count(r);
    }
    stats.topUpCount++;
    stats.topUpTotalPaise += sumPaise;
    ex('BALANCE_PAYMENT_ADDED', inv.legacyId, `${inv.packageName}: +${sumPaise / 100}, balance ${inv.balanceAmount / 100} -> ${newBalance / 100}`);
  }

  // ---- 3. whatever is left matches no membership: list it, never guess
  const orphans: Record<string, string>[] = [];
  for (const list of groups.values()) {
    for (const p of list) {
      stats.orphanCount++;
      stats.orphanTotalPaise += p.amount * 100;
      orphans.push({ ...p.raw, __txnUtc: p.at.toISOString() });
    }
  }

  // ---- member join date = first real payment of the member's new memberships
  const firstBySub = new Map<string, Date>();
  for (const s of plan.subs) firstBySub.set(s.memberId, new Date(Math.min(firstBySub.get(s.memberId)?.getTime() ?? Infinity, s.createdAt.getTime())));
  for (const m of plan.members) {
    const f = firstBySub.get(m.id);
    if (f && f.getTime() < m.createdAt.getTime()) {
      m.createdAt = f;
      m.updatedAt = f;
    }
    if (m.createdAt.getTime() > opt.now.getTime()) {
      m.createdAt = opt.now;
      m.updatedAt = opt.now;
    }
  }

  return { replacements, newPayments, topUps, orphans, exceptions, stats };
}