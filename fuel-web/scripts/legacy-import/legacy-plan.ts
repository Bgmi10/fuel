/**
 * legacy-plan.ts  (pure logic, no DB / Excel access)
 *
 * Turns the old software's Memberships_<year>.xlsx + Invoice_*.xlsx rows into
 * Invoice / Subscription / Payment records, following the same conventions as
 * legacy-transform.ts, legacy-payments-transform.ts and legacy-delta-payments.ts:
 *   - money in paise (rupees x100)
 *   - subscription start/end = UTC midnight of the calendar date
 *   - TXN is India time; "12:00 AM" means date only -> noon IST; nothing dated in the future
 *   - invoice  LEGACY-<year>-<seq>, receipt LEGACY-RC-<old payment id>
 *   - "paid + balance is the truth", cancelled memberships keep their money (invoice FULLY_PAID)
 *   - REFUNDED membership -> REFUNDED payment, invoice CANCELLED
 *   - payment rows missing from the report -> one "Legacy" placeholder payment for the difference
 *   - payments that match no membership are listed, never guessed
 */
export type RawSub = {
    year: number; seq: number; rowNo: number;
    id: string; plan: string; start: string; end: string;
    bal: number; status: string; act: number; disc: number; paid: number;
    /** built from payment rows because the membership is not in any membership export */
    synthetic?: boolean;
  };
  export type RawPay = {
    pid: string; id: string; plan: string; start: string; end: string;
    amt: number; mode: string; txn: string; staff: string; rem: string; file: string;
  };
  export type MemberInfo = { id: string; legacyId: string | null; name: string; phone: string; email: string | null };
  export type PkgInfo = { id: string; name: string; durationInDays: number; usageType: string; serviceName: string };
  export type SubCatInfo = { id: string; name: string; serviceName: string };
  export type Issue = { type: string; legacyId: string; detail: string };
  
  export const MODE_MAP: Record<string, string> = {
    "Google Pay": "GPay", Cash: "Cash", Card: "Card", Account: "Account", PhonePe: "UPI", Paytm: "UPI",
  };
  
  const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const IST_MS = 330 * 60000;
  const DAY = 86400000;
  
  export const norm = (s: string) => s.toUpperCase().replace(/\s+/g, " ").replace(/\s*-\s*/g, " - ").trim();
  
  type YMD = { y: number; m: number; d: number };
  export function parseDay(v: string): YMD | null {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(v.trim());
    if (!m || MONTHS[m[2].toUpperCase()] === undefined) return null;
    return { y: Number(m[3]), m: MONTHS[m[2].toUpperCase()], d: Number(m[1]) };
  }
  const utcMidnight = (x: YMD) => new Date(Date.UTC(x.y, x.m, x.d));
  const noonIST = (x: YMD) => new Date(Date.UTC(x.y, x.m, x.d, 6, 30));
  const iso = (x: YMD) => `${x.y}-${String(x.m + 1).padStart(2, "0")}-${String(x.d).padStart(2, "0")}`;
  
  /** "19-Nov-2026 08:33 PM" (IST) -> UTC. "12:00 AM" is date only -> noon IST. */
  export function parseTxn(v: string): { at: Date; dateOnly: boolean } | null {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(v.trim());
    if (!m || MONTHS[m[2].toUpperCase()] === undefined) return null;
    const y = Number(m[3]), mo = MONTHS[m[2].toUpperCase()], d = Number(m[1]);
    let h = Number(m[4]) % 12;
    if (m[6].toUpperCase() === "PM") h += 12;
    const min = Number(m[5]);
    if (h === 0 && min === 0) return { at: new Date(Date.UTC(y, mo, d, 6, 30)), dateOnly: true };
    return { at: new Date(Date.UTC(y, mo, d, h, min) - IST_MS), dateOnly: false };
  }
  
  const paise = (r: number) => Math.round(r * 100);
  
  function subCategoryName(plan: string, service: string): string | null {
    const p = plan.toLowerCase();
    if (service === "Yoga") {
      const off = p.includes("offline"), on = p.includes("online");
      const three = /3\s*days/.test(p), five = /5\s*days/.test(p);
      if (off && three) return "Yoga Offline (3D/Week)";
      if (off && five) return "Yoga Offline";
      if (on && three) return "Yoga Online (3D/Week)";
      if (on && five) return "Yoga Online";
      return null;
    }
    if (service === "Functional Training") return p.startsWith("fitness") ? "Fitness (legacy)" : "Gym";
    return null;
  }
  // plans whose real length varies per sale: use end - start + 1 for the snapshot
  const FLEXIBLE = new Set(["FUEL FLEX TRANSFER", "PERSONAL TRAINING"]);
  
  type PayOut = {
    id: string; receiptNumber: string; invoiceId: string; memberId: string; amount: number;
    paymentMode: string; paymentType: "INITIAL" | "BALANCE"; status: string; notes: string; paidAt: Date;
  };
  type SubOut = {
    key: string; legacyId: string; memberId: string; rawPlan: string; start: Date; end: Date; createdAt: Date;
    status: "ACTIVE" | "EXPIRED" | "CANCELLED"; intent: "NEW" | "EXTEND";
    packageAmount: number; discountAmount: number; finalAmount: number; paidAmount: number; balanceAmount: number;
    invoiceStatus: "PENDING" | "PARTIAL_PAID" | "FULLY_PAID" | "CANCELLED";
    paymentStatus: "PAID" | "REFUNDED" | null;
    invoiceNumber: string; placeholderReceipt: string; invoiceId: string; subscriptionId: string;
    pkg: PkgInfo; days: number; notes: string; salesRepName: string | null; member: MemberInfo; subCategoryId: string | null;
  };
  
  export function buildPlan(input: {
    subs: RawSub[]; pays: RawPay[]; members: MemberInfo[]; packages: PkgInfo[]; subCats: SubCatInfo[];
    branch: { id: string; name: string }; newId: () => string; today: Date; now: Date;
    /** create memberships from payment rows that match no membership row (price = amount paid) */
    fromPayments?: boolean;
  }) {
    const { subs, pays, members, packages, subCats, branch, newId, today, now } = input;
    const issues: Issue[] = [];
    const ex = (type: string, legacyId: string, detail: string) => issues.push({ type, legacyId, detail });
  
    const memberByLegacy = new Map(members.filter((m) => m.legacyId).map((m) => [m.legacyId as string, m]));
    const pkgByNorm = new Map<string, PkgInfo[]>();
    for (const p of packages) pkgByNorm.set(norm(p.name), [...(pkgByNorm.get(norm(p.name)) ?? []), p]);
    const catId = (service: string, name: string | null) =>
      name ? subCats.find((c) => c.serviceName === service && c.name === name)?.id ?? null : null;
  
    // ---- payments grouped by membership key (zero amounts ignored, like the reference scripts)
    const groups = new Map<string, (RawPay & { at: Date; dateOnly: boolean })[]>();
    for (const p of pays) {
      const sd = parseDay(p.start), ed = parseDay(p.end), t = parseTxn(p.txn);
      if (!sd || !ed || !t) { ex("UNREADABLE_PAYMENT_ROW", p.id, `payment ${p.pid}: start/end/TXN not readable`); continue; }
      if (p.amt <= 0) { ex("ZERO_AMOUNT_PAYMENT", p.id, `payment ${p.pid} (${p.plan}) amount ${p.amt} ignored`); continue; }
      const key = `${p.id}|${norm(p.plan)}|${iso(sd)}|${iso(ed)}`;
      groups.set(key, [...(groups.get(key) ?? []), { ...p, at: t.at, dateOnly: t.dateOnly }]);
    }
    for (const l of groups.values()) l.sort((a, b) => a.at.getTime() - b.at.getTime() || Number(a.pid) - Number(b.pid));
  
    // ---- payments with no membership row: optionally build the membership from the payments themselves
    let allSubs = subs;
    if (input.fromPayments) {
      const have = new Set<string>();
      for (const r of subs) {
        const sd = parseDay(r.start), ed = parseDay(r.end);
        if (sd && ed) have.add(`${r.id}|${norm(r.plan)}|${iso(sd)}|${iso(ed)}`);
      }
      const extra = [...groups.entries()].filter(([k]) => !have.has(k)).map(([, l]) => l).sort((a, b) => Number(a[0].pid) - Number(b[0].pid));
      const year = Math.max(...subs.map((x) => x.year));
      let seq = Math.max(0, ...subs.filter((x) => x.year === year).map((x) => x.seq));
      const synth: RawSub[] = [];
      for (const l of extra) {
        const p = l[0];
        if (!memberByLegacy.has(p.id)) continue; // stays in the unmatched list
        const total = l.reduce((t, x) => t + x.amt, 0);
        synth.push({ year, seq: ++seq, rowNo: 0, id: p.id, plan: p.plan, start: p.start, end: p.end, bal: 0, status: "ACTIVE", act: total, disc: total, paid: total, synthetic: true });
      }
      allSubs = [...subs, ...synth];
    }
  
    const out: SubOut[] = [];
    const payments: PayOut[] = [];
    const seenKeys = new Set<string>();
    const stats = { dateOnlyPayments: 0, placeholders: 0, laterPaymentApplied: 0, membershipPaidPaise: 0 };
  
    for (const r of allSubs) {
      const sd = parseDay(r.start), ed = parseDay(r.end);
      const ref = `${r.year} file row ${r.rowNo}`;
      if (!sd || !ed || utcMidnight(ed) < utcMidnight(sd)) { ex("BAD_DATE", r.id, `${ref}: start="${r.start}" end="${r.end}" skipped`); continue; }
      const member = memberByLegacy.get(r.id);
      if (!member) { ex("MEMBER_NOT_IN_DB", r.id, `${ref} ${r.plan} skipped`); continue; }
      const list = pkgByNorm.get(norm(r.plan)) ?? [];
      if (list.length !== 1) { ex(list.length ? "AMBIGUOUS_PACKAGE" : "NO_PACKAGE", r.id, `${ref}: ${r.plan}`); continue; }
      const pkg = list[0];
      const key = `${r.id}|${norm(r.plan)}|${iso(sd)}|${iso(ed)}`;
      if (seenKeys.has(key)) { ex("DUPLICATE_MEMBERSHIP", r.id, `${ref}: ${r.plan} ${r.start} repeated, skipped`); continue; }
      seenKeys.add(key);
      if (r.synthetic) ex("SUBSCRIPTION_FROM_PAYMENTS", r.id, `${r.plan} ${r.start}..${r.end}: built from payments, paid ${r.paid}, price assumed = paid (check for an unpaid balance)`);
  
      const raw = r.status.toUpperCase();
      const { act, disc, paid, bal } = r;
      stats.membershipPaidPaise += paise(paid);
  
      // money: what was paid + what is still owed is the truth
      const cancelledPaid = raw === "CANCELLED" && paid > 0;
      const fin = cancelledPaid ? paid : paid > 0 || bal > 0 ? paid + bal : disc;
      if (fin !== disc) ex("AMOUNT_ADJUSTED", r.id, `${r.year} ${r.plan}: discounted=${disc} paid=${paid} balance=${bal} -> final=${fin}`);
      const pkgAmt = Math.max(act, fin);
  
      let status: SubOut["status"];
      if (raw === "CANCELLED" || raw === "REFUNDED") status = "CANCELLED";
      else if (raw === "ACTIVE") {
        status = utcMidnight(ed) >= today ? "ACTIVE" : "EXPIRED";
        if (status === "EXPIRED") ex("ACTIVE_BUT_ENDED", r.id, `${r.plan} ended ${iso(ed)} -> EXPIRED`);
      } else if (raw === "INACTIVE" && utcMidnight(sd) >= today) status = "ACTIVE"; // queued renewal, not started yet
      else if (raw === "INACTIVE") status = "EXPIRED";
      else { ex("UNKNOWN_STATUS", r.id, `${ref}: "${r.status}" skipped`); continue; }
  
      let invoiceStatus: SubOut["invoiceStatus"];
      let balance = bal;
      if (cancelledPaid) { invoiceStatus = "FULLY_PAID"; balance = 0; }
      else if (status === "CANCELLED") { invoiceStatus = "CANCELLED"; balance = 0; }
      else if (balance > 0) invoiceStatus = paid > 0 ? "PARTIAL_PAID" : "PENDING";
      else invoiceStatus = fin === 0 || paid > 0 ? "FULLY_PAID" : "PENDING";
  
      let paymentStatus: SubOut["paymentStatus"] = null;
      if (paid > 0) {
        paymentStatus = raw === "REFUNDED" ? "REFUNDED" : "PAID";
        if (status === "CANCELLED") ex("CANCELLED_WITH_PAYMENT", r.id, `${r.year} ${r.plan}: paid ${paid} on ${raw} membership -> payment ${paymentStatus}`);
      }
  
      const days = FLEXIBLE.has(norm(r.plan)) ? Math.round((utcMidnight(ed).getTime() - utcMidnight(sd).getTime()) / DAY) + 1 : pkg.durationInDays;
      const seq4 = String(r.seq).padStart(4, "0");
      const s: SubOut = {
        key, legacyId: r.id, memberId: member.id, rawPlan: r.plan, start: utcMidnight(sd), end: utcMidnight(ed), createdAt: noonIST(sd),
        status, intent: "NEW", packageAmount: paise(pkgAmt), discountAmount: paise(pkgAmt - fin), finalAmount: paise(fin),
        paidAmount: paise(paid), balanceAmount: paise(balance), invoiceStatus, paymentStatus,
        invoiceNumber: `LEGACY-${r.year}-${seq4}`, placeholderReceipt: `LEGACY-RC-${r.year}-${seq4}`,
        invoiceId: newId(), subscriptionId: newId(), pkg, days, member, salesRepName: null,
        subCategoryId: catId(pkg.serviceName, subCategoryName(pkg.name, pkg.serviceName)),
        notes: r.synthetic
          ? `Legacy import: built from payment rows only (membership not in the membership exports). Price taken as amount paid (${paid}); real balance unknown.`
          : `Legacy import (${r.year} file, row ${r.rowNo}). Original: actual=${act}, discounted=${disc}, paid=${paid}, balance=${bal}, status=${raw}`,
      };
  
      // ---- payments of this membership
      const list2 = groups.get(key) ?? [];
      groups.delete(key);
      const pstatus = s.paymentStatus ?? "PAID";
      const rows: PayOut[] = list2.map((p, i) => {
        if (p.dateOnly) stats.dateOnlyPayments++;
        return {
          id: newId(), receiptNumber: `LEGACY-RC-${p.pid}`, invoiceId: s.invoiceId, memberId: s.memberId, amount: paise(p.amt),
          paymentMode: MODE_MAP[p.mode] ?? (p.mode || "Unknown"), paymentType: i === 0 ? "INITIAL" : "BALANCE", status: pstatus,
          notes: `Legacy payment #${p.pid}${p.rem ? " | " + p.rem : ""}`, paidAt: p.at,
        };
      });
      const sum = rows.reduce((t, x) => t + x.amount, 0);
      if (sum > s.paidAmount) {
        const newFinal = Math.max(s.finalAmount, sum);
        stats.laterPaymentApplied++;
        ex("LATER_PAYMENT_APPLIED", s.legacyId, `${s.rawPlan}: paid ${s.paidAmount / 100} -> ${sum / 100}`);
        s.paidAmount = sum; s.finalAmount = newFinal;
        s.packageAmount = Math.max(s.packageAmount, newFinal); s.discountAmount = s.packageAmount - newFinal;
        if (s.invoiceStatus !== "CANCELLED" && s.invoiceStatus !== "FULLY_PAID") {
          s.balanceAmount = newFinal - sum;
          s.invoiceStatus = s.balanceAmount === 0 ? "FULLY_PAID" : "PARTIAL_PAID";
        }
        s.paymentStatus = s.paymentStatus ?? "PAID";
      } else if (sum < s.paidAmount) {
        const diff = s.paidAmount - sum;
        stats.placeholders++;
        ex("PAYMENT_NOT_IN_REPORT", s.legacyId, `${s.rawPlan}: ${diff / 100} of ${s.paidAmount / 100} has no payment row (mode Legacy, dated at start)`);
        rows.push({
          id: newId(), receiptNumber: s.placeholderReceipt, invoiceId: s.invoiceId, memberId: s.memberId, amount: diff,
          paymentMode: "Legacy", paymentType: rows.length ? "BALANCE" : "INITIAL", status: pstatus,
          notes: "Legacy payment (not in payment report)", paidAt: s.createdAt,
        });
      }
      if (rows.length) { s.createdAt = rows[0].paidAt; s.salesRepName = list2[0]?.staff || null; }
      if (s.createdAt > now) s.createdAt = now;
      for (const p of rows) { if (p.paidAt > now) p.paidAt = now; payments.push(p); }
      out.push(s);
    }
  
    // ---- intent: first membership NEW; later EXTEND when it starts within 30 days of the previous end
    const byMember = new Map<string, SubOut[]>();
    for (const s of out) byMember.set(s.legacyId, [...(byMember.get(s.legacyId) ?? []), s]);
    for (const l of byMember.values()) {
      l.sort((a, b) => a.start.getTime() - b.start.getTime());
      let prevEnd = -Infinity;
      l.forEach((s, i) => {
        s.intent = i > 0 && s.start.getTime() <= prevEnd + 30 * DAY ? "EXTEND" : "NEW";
        prevEnd = Math.max(prevEnd, s.end.getTime());
      });
    }
  
    // ---- whatever is left matches no membership: listed, never guessed
    const orphans: RawPay[] = [];
    for (const l of groups.values()) orphans.push(...l);
  
    return { subs: out, payments, issues, orphans, stats };
  }