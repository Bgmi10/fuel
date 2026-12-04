// Pure planning logic: turns legacy rows into Subscription / Invoice / Payment records.
// No database or file access here, so it can be tested on its own.

export type RawSub = {
    src: string; id: string; plan: string; start: string; end: string;
    bal: number; status: string; act: number; fin: number; paid: number;
  };
  export type RawPay = {
    pid: string; id: string; plan: string; start: string; end: string;
    amt: number; mode: string; txn: string; staff: string; rem: string;
  };
  export type MemberInfo = { id: string; legacyId: string | null; name: string; phone: string; email: string | null };
  export type PkgInfo = { id: string; name: string; durationInDays: number; price: number; usageType: string; serviceName: string };
  export type SubCatInfo = { id: string; name: string; serviceName: string };
  export type Issue = { level: "ERROR" | "WARN" | "INFO"; code: string; ref: string };
  
  const MONTHS: Record<string, string> = {
    jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
    jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
  };
  
  // All legacy dates are Asia/Kolkata. Start = 00:00 IST, end = 23:59:59.999 IST.
  export function parseDate(s: string, endOfDay = false): Date | null {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
    if (!m || !MONTHS[m[2].toLowerCase()]) return null;
    const t = endOfDay ? "23:59:59.999" : "00:00:00.000";
    return new Date(`${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}T${t}+05:30`);
  }
  
  export function parseTxn(s: string): Date | null {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(s.trim());
    if (!m || !MONTHS[m[2].toLowerCase()]) return null;
    let h = Number(m[4]) % 12;
    if (m[6].toUpperCase() === "PM") h += 12;
    return new Date(`${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}T${String(h).padStart(2, "0")}:${m[5]}:00.000+05:30`);
  }
  
  const paise = (rupees: number) => Math.round(rupees * 100);
  const keyOf = (id: string, plan: string, start: string, end: string) =>
    [id, plan, start, end].map((v) => v.trim().toLowerCase()).join("|");
  
  function subCategoryName(planName: string, serviceName: string): string | null {
    const p = planName.toLowerCase();
    if (serviceName === "Yoga") {
      const offline = p.includes("offline"), online = p.includes("online");
      const three = /3\s*days/.test(p), five = /5\s*days/.test(p);
      if (offline && three) return "Yoga Offline (3D/Week)";
      if (offline && five) return "Yoga Offline";
      if (online && three) return "Yoga Online (3D/Week)";
      if (online && five) return "Yoga Online";
      return null;
    }
    if (serviceName === "Functional Training") return p.startsWith("fitness") ? "Fitness (legacy)" : "Gym";
    return null;
  }
  
  const STATUS_MAP: Record<string, "ACTIVE" | "EXPIRED" | "CANCELLED"> = {
    ACTIVE: "ACTIVE", INACTIVE: "EXPIRED", CANCELLED: "CANCELLED", REFUNDED: "CANCELLED",
  };
  
  type Group = {
    key: string; member: MemberInfo; pkg: PkgInfo; row: RawSub | null;
    plan: string; start: string; end: string; pays: RawPay[];
  };
  
  export function buildPlan(input: {
    subs: RawSub[]; pays: RawPay[]; members: MemberInfo[]; packages: PkgInfo[];
    subCats: SubCatInfo[]; branch: { id: string; name: string }; newId: () => string;
  }) {
    const { subs, pays, members, packages, subCats, branch, newId } = input;
    const issues: Issue[] = [];
    const add = (level: Issue["level"], code: string, ref: string) => issues.push({ level, code, ref });
  
    const memberByLegacy = new Map(members.filter((m) => m.legacyId).map((m) => [m.legacyId as string, m]));
    const pkgByName = new Map<string, PkgInfo[]>();
    for (const p of packages) {
      const k = p.name.trim().toLowerCase();
      pkgByName.set(k, [...(pkgByName.get(k) || []), p]);
    }
    const catId = (service: string, name: string | null) =>
      name ? subCats.find((c) => c.serviceName === service && c.name === name)?.id ?? null : null;
  
    const findPkg = (plan: string, ref: string): PkgInfo | null => {
      const list = pkgByName.get(plan.trim().toLowerCase()) || [];
      if (list.length === 0) { add("ERROR", "NO_PACKAGE:" + plan, ref); return null; }
      if (list.length > 1) { add("ERROR", "AMBIGUOUS_PACKAGE:" + plan, ref); return null; }
      return list[0];
    };
  
    // 1. Group payments by membership key
    const groups = new Map<string, Group>();
    for (const s of subs) {
      const key = keyOf(s.id, s.plan, s.start, s.end);
      const ref = `member ${s.id} / ${s.plan} / ${s.start}`;
      if (groups.has(key)) { add("ERROR", "DUPLICATE_MEMBERSHIP_KEY", ref); continue; }
      const member = memberByLegacy.get(s.id);
      if (!member) { add("ERROR", "MEMBER_NOT_IN_DB", ref); continue; }
      const pkg = findPkg(s.plan, ref);
      if (!pkg) continue;
      groups.set(key, { key, member, pkg, row: s, plan: s.plan, start: s.start, end: s.end, pays: [] });
    }
    let syntheticCount = 0;
    for (const p of pays) {
      const key = keyOf(p.id, p.plan, p.start, p.end);
      const ref = `payment ${p.pid} / member ${p.id}`;
      let g = groups.get(key);
      if (!g) {
        const member = memberByLegacy.get(p.id);
        if (!member) { add("ERROR", "PAYMENT_MEMBER_NOT_IN_DB", ref); continue; }
        const pkg = findPkg(p.plan, ref);
        if (!pkg) continue;
        g = { key, member, pkg, row: null, plan: p.plan, start: p.start, end: p.end, pays: [] };
        groups.set(key, g);
        syntheticCount++;
        add("INFO", "SUBSCRIPTION_CREATED_FROM_PAYMENT_ONLY", `member ${p.id} / ${p.plan} / ${p.start}`);
      }
      g.pays.push(p);
    }
  
    // 2. Order each member's subscriptions to decide intent (first = NEW, later = EXTEND)
    const byMember = new Map<string, Group[]>();
    for (const g of groups.values()) byMember.set(g.member.id, [...(byMember.get(g.member.id) || []), g]);
    const intentOf = new Map<string, "NEW" | "EXTEND">();
    for (const list of byMember.values()) {
      list.sort((a, b) => (parseDate(a.start)?.getTime() ?? 0) - (parseDate(b.start)?.getTime() ?? 0));
      list.forEach((g, i) => intentOf.set(g.key, i === 0 ? "NEW" : "EXTEND"));
    }
  
    const subscriptions: any[] = [];
    const invoices: any[] = [];
    const payments: any[] = [];
    const usedInvoiceNumbers = new Set<string>();
    const usedReceipts = new Set<string>();
    const stats = { finalPriceFilled: 0, finalPriceRaised: 0, balanceWrittenOff: 0, refunded: 0, noPaymentRows: 0 };
  
    for (const g of groups.values()) {
      const r = g.row;
      const ref = `member ${g.member.legacyId} / ${g.plan} / ${g.start}`;
      const start = parseDate(g.start), end = parseDate(g.end, true);
      if (!start || !end) { add("ERROR", "BAD_DATE", ref); continue; }
  
      const ps = [...g.pays].sort((a, b) => {
        const da = parseTxn(a.txn)?.getTime() ?? start.getTime();
        const db = parseTxn(b.txn)?.getTime() ?? start.getTime();
        return da - db || Number(a.pid) - Number(b.pid);
      });
      const ledger = ps.reduce((t, p) => t + p.amt, 0);
      const legacyStatus = r ? r.status.toUpperCase() : "ACTIVE";
      const status = STATUS_MAP[legacyStatus];
      if (!status) { add("ERROR", "UNKNOWN_STATUS:" + legacyStatus, ref); continue; }
      const refunded = legacyStatus === "REFUNDED";
  
      // Prices (rupees here, converted to paise at the end)
      const notes: string[] = [`Legacy member ${g.member.legacyId}`];
      let actual = r ? r.act : 0;
      let final = r ? r.fin : ledger;
      let balance = r ? r.bal : 0;
      if (r && final === 0 && r.paid > 0) {
        final = actual > 0 ? actual : r.paid;
        stats.finalPriceFilled++;
        notes.push("Legacy discounted price was blank; used actual/paid amount");
      }
      if (!refunded && ledger > final) {
        stats.finalPriceRaised++;
        notes.push(`Legacy price ${final}, payments total ${ledger}; price raised to match`);
        final = ledger;
      }
      if (!r) notes.push("Created from invoice rows only (membership not in legacy membership export)");
      if (refunded) {
        stats.refunded++;
        balance = 0;
        notes.push(`REFUNDED in legacy. Legacy paid amount ${r!.paid}; payment rows total ${ledger}`);
      } else if (r && balance === 0 && ledger < final) {
        stats.balanceWrittenOff++;
        notes.push(`Legacy balance 0 but payments (${ledger}) are below price (${final}); treated as written off`);
      }
      if (r && ps.length === 0 && r.paid > 0) {
        stats.noPaymentRows++;
        notes.push(`Legacy paid ${r.paid} but no payment rows exist; no payment imported`);
        add("WARN", "PAID_BUT_NO_PAYMENT_ROWS", ref);
      }
      const remarks = [...new Set(ps.map((p) => p.rem.trim()).filter(Boolean))];
      if (remarks.length) notes.push("Remarks: " + remarks.join("; "));
      const staffNames = [...new Set(ps.map((p) => p.staff.trim()).filter(Boolean))];
      if (staffNames.length > 1) notes.push("Staff on payments: " + staffNames.join(", "));
  
      const packageAmount = Math.max(actual, final);
      const discount = Math.max(0, packageAmount - final);
      const paidAmount = refunded ? ledger : ledger;
      const invStatus = refunded ? "CANCELLED" : balance > 0 ? (ledger > 0 ? "PARTIAL_PAID" : "PENDING") : "FULLY_PAID";
  
      let invoiceNumber = ps.length ? `LEG-${ps[0].pid}` : `LEG-M${g.member.legacyId}-${start.toISOString().slice(0, 10).replace(/-/g, "")}`;
      while (usedInvoiceNumbers.has(invoiceNumber)) invoiceNumber += "-X";
      usedInvoiceNumbers.add(invoiceNumber);
  
      const createdAt = (ps.length ? parseTxn(ps[0].txn) : null) ?? start;
      const subId = newId(), invId = newId();
      const subCategoryId = catId(g.pkg.serviceName, subCategoryName(g.pkg.name, g.pkg.serviceName));
  
      subscriptions.push({
        id: subId, memberId: g.member.id, branchId: branch.id, packageId: g.pkg.id, subCategoryId,
        serviceName: g.pkg.serviceName, packageName: g.pkg.name, packageDurationInDays: g.pkg.durationInDays,
        originalPrice: paise(packageAmount), finalPrice: paise(final), branchName: branch.name,
        usageType: g.pkg.usageType, startDate: start, endDate: end, status, createdAt,
      });
      invoices.push({
        id: invId, invoiceNumber, memberId: g.member.id, branchId: branch.id, packageId: g.pkg.id, subCategoryId,
        linkedSubscriptionId: subId, salesRepName: staffNames[0] ?? null, intent: intentOf.get(g.key) ?? "NEW",
        serviceName: g.pkg.serviceName, packageName: g.pkg.name, packageDurationInDays: g.pkg.durationInDays,
        branchName: branch.name, memberName: g.member.name, memberPhone: g.member.phone, memberEmail: g.member.email,
        packageAmount: paise(packageAmount), discountAmount: paise(discount), finalAmount: paise(final),
        paidAmount: paise(paidAmount), balanceAmount: paise(balance), status: invStatus,
        notes: notes.join(" | "), createdAt,
      });
      ps.forEach((p, i) => {
        let receiptNumber = `LEG-${p.pid}`;
        if (usedReceipts.has(receiptNumber)) { add("ERROR", "DUPLICATE_RECEIPT", receiptNumber); return; }
        usedReceipts.add(receiptNumber);
        const paidAt = parseTxn(p.txn) ?? start;
        if (!parseTxn(p.txn)) add("WARN", "BAD_TXN_DATE_USED_START", `payment ${p.pid}`);
        payments.push({
          receiptNumber, invoiceId: invId, memberId: g.member.id, amount: paise(p.amt),
          paymentMode: p.mode.trim() || "Unknown", paymentType: i === 0 ? "INITIAL" : "BALANCE", status: "PAID",
          notes: [p.rem.trim(), p.staff.trim() ? `Staff: ${p.staff.trim()}` : ""].filter(Boolean).join(" | ") || null,
          paidAt, createdAt: paidAt,
        });
      });
    }
  
    return { subscriptions, invoices, payments, issues, stats, syntheticCount };
  }