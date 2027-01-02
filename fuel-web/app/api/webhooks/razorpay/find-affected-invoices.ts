// Read-only. Lists memberships the old double-discount formula may have affected.
// Run: npx tsx find-affected-invoices.ts
import { prisma } from "@/prisma";

async function main() {
  const originals = await prisma.invoice.findMany({
    where: {
      intent: { in: ["NEW", "EXTEND"] },
      discountAmount: { gt: 0 },
    },
    include: { subscription: { include: { invoices: true } } },
  });

  for (const inv of originals) {
    const expected =
      inv.packageAmount - inv.discountAmount - (inv.referralDiscountAmount || 0);
    const rewritten = inv.finalAmount !== expected;
    const upgrades = (inv.subscription?.invoices ?? []).filter(
      (i) => i.intent === "UPGRADE"
    );

    if (rewritten || upgrades.length) {
      console.log({
        original: inv.invoiceNumber,
        member: inv.memberName,
        discountRupees: inv.discountAmount / 100,
        originalWasRewritten: rewritten,
        upgradeInvoices: upgrades.map((u) => u.invoiceNumber),
      });
    }
  }
}

main().finally(() => prisma.$disconnect());
