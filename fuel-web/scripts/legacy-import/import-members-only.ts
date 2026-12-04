/**
 * import-members-only.ts
 *
 * Imports ONLY Member rows from the two legacy Excel workbooks.
 *
 * Dry run:
 *   npx tsx scripts/legacy-import/import-members-only.ts
 *
 * Commit:
 *   npx tsx scripts/legacy-import/import-members-only.ts --commit
 *
 * Expected workbook paths (relative to project root):
 *   legacy-data/Members 1 (1)(1).xlsx
 *   legacy-data/Members 2 (1)(1).xlsx
 *
 * Safety:
 * - Uses legacyId as the upsert key, so rerunning does not duplicate members.
 * - Does not delete any members.
 * - Does not touch invoices, subscriptions, payments, packages, or other tables.
 * - Preserves duplicate / invalid source phone numbers in legacyPhone.
 * - Uses non-mobile placeholder numbers (0000 + padded legacy ID) when a
 *   source phone is missing, invalid, duplicated, or already owned by a
 *   non-legacy member.
 */

import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";

const prisma = new PrismaClient();

const COMMIT = process.argv.includes("--commit");
const PROJECT_ROOT = process.cwd();

const FILES = [
  path.join(PROJECT_ROOT, "legacy-data", "Members1.xlsx"),
  path.join(PROJECT_ROOT, "legacy-data", "Members2.xlsx"),
];

// Existing Fuel Gym Purasawalkam branch.
const BRANCH_ID =
  process.env.LEGACY_BRANCH_ID || "cmsue7qvi0000onjeo7iwxyaa";

type SourceMember = {
  legacyId: string;
  name: string;
  sourcePhone: string | null;
  normalizedPhone: string | null;
  dob: string | null;
  gender: string | null;
  address: string | null;
  sourceRow: string;
};

type PlannedMember = SourceMember & {
  phone: string;
  legacyPhone: string | null;
  email: string;
};

function clean(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function normalizePhone(value: string): string | null {
  const digits = digitsOnly(value);
  return digits.length ? digits : null;
}

function isValidIndianMobile(phone: string | null): phone is string {
  return !!phone && /^[6-9]\d{9}$/.test(phone);
}

function parseWorkbook(filePath: string): SourceMember[] {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Workbook not found: ${filePath}`);
  }

  const workbook = XLSX.readFile(filePath, { cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error(`No worksheet found in ${filePath}`);

  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
    header: 1,
    defval: "",
    raw: false,
  });

  // These reports have a title row, then the actual column-header row.
  const headerRow = (rows[1] || []).map((v) => clean(v).toUpperCase());
  const index = (column: string) => headerRow.indexOf(column);

  const required = ["MEMBER ID", "MEMBER NAME", "CONTACT"];
  for (const column of required) {
    if (index(column) < 0) {
      throw new Error(
        `${path.basename(filePath)} is missing required column "${column}".`,
      );
    }
  }

  const col = {
    id: index("MEMBER ID"),
    name: index("MEMBER NAME"),
    gender: index("GENDER"),
    dob: index("DATE OF BIRTH"),
    contact: index("CONTACT"),
    address: index("ADDRESS"),
  };

  const result: SourceMember[] = [];

  // Data starts after title row (0) and header row (1).
  for (let i = 2; i < rows.length; i++) {
    const row = rows[i] || [];
    const rawId = clean(row[col.id]);

    // Ignore blank rows and report footer such as "Number of records: 1000".
    if (!/^\d+$/.test(rawId)) continue;

    const name = clean(row[col.name]);
    if (!name) {
      throw new Error(
        `${path.basename(filePath)} row ${i + 1}: member ${rawId} has no name.`,
      );
    }

    const sourcePhone = clean(row[col.contact]) || null;
    const normalizedPhone = sourcePhone
      ? normalizePhone(sourcePhone)
      : null;

    result.push({
      legacyId: rawId,
      name,
      sourcePhone,
      normalizedPhone,
      dob: clean(row[col.dob]) || null,
      gender: clean(row[col.gender]) || null,
      address: clean(row[col.address]) || null,
      sourceRow: `${path.basename(filePath)}:${i + 1}`,
    });
  }

  return result;
}

function placeholderPhone(
  legacyId: string,
  usedPhones: Set<string>,
): string {
  // Deliberately not a valid Indian mobile number (starts with 0-5).
  // Try alternate four-digit prefixes if a placeholder is already in use.
  if (!/^\d{1,6}$/.test(legacyId)) {
    throw new Error(
      `Legacy ID ${legacyId} cannot be converted to a 10-digit placeholder phone.`,
    );
  }

  const suffix = legacyId.padStart(6, "0");
  for (let prefix = 0; prefix <= 5999; prefix++) {
    const candidate = `${String(prefix).padStart(4, "0")}${suffix}`;
    if (!usedPhones.has(candidate)) return candidate;
  }

  throw new Error(`No placeholder phone available for legacy ID ${legacyId}.`);
}

async function main() {
  const sourceRows = FILES.flatMap(parseWorkbook);

  if (!sourceRows.length) {
    throw new Error("No member rows were found in the workbooks.");
  }

  // Validate source IDs before making any DB changes.
  const sourceIds = new Set<string>();
  for (const member of sourceRows) {
    if (sourceIds.has(member.legacyId)) {
      throw new Error(`Duplicate MEMBER ID in Excel files: ${member.legacyId}`);
    }
    sourceIds.add(member.legacyId);
  }

  const phoneCounts = new Map<string, number>();
  for (const member of sourceRows) {
    if (isValidIndianMobile(member.normalizedPhone)) {
      phoneCounts.set(
        member.normalizedPhone,
        (phoneCounts.get(member.normalizedPhone) || 0) + 1,
      );
    }
  }

  const existingMembers = await prisma.member.findMany({
    select: {
      id: true,
      legacyId: true,
      phone: true,
      email: true,
      branchId: true,
    },
  });

  const existingByLegacyId = new Map(
    existingMembers
      .filter((m) => m.legacyId !== null)
      .map((m) => [m.legacyId as string, m]),
  );

  const incomingIds = new Set(sourceRows.map((m) => m.legacyId));

  // Phone/email values belonging to records outside this import must not be
  // overwritten or collided with.
  const externalMembers = existingMembers.filter(
    (m) => !m.legacyId || !incomingIds.has(m.legacyId),
  );
  const externalPhones = new Set(externalMembers.map((m) => m.phone));
  const externalEmails = new Set(externalMembers.map((m) => m.email));

  const assignedPhones = new Set<string>(externalPhones);
  const planned: PlannedMember[] = [];
  const seenSourcePhones = new Set<string>();

  let duplicatePhoneRows = 0;
  let missingPhoneRows = 0;
  let invalidPhoneRows = 0;
  let dbPhoneCollisionRows = 0;
  let placeholderRows = 0;

  for (const member of sourceRows) {
    const sourcePhone = member.normalizedPhone;
    const valid = isValidIndianMobile(sourcePhone);
    const duplicateInFile =
      valid && (phoneCounts.get(sourcePhone) || 0) > 1;

    let chosenPhone: string;
    let legacyPhone: string | null = null;

    if (!member.sourcePhone) {
      missingPhoneRows++;
      chosenPhone = placeholderPhone(member.legacyId, assignedPhones);
    } else if (!valid) {
      invalidPhoneRows++;
      legacyPhone = member.sourcePhone;
      chosenPhone = placeholderPhone(member.legacyId, assignedPhones);
    } else if (duplicateInFile) {
      duplicatePhoneRows++;
      legacyPhone = member.sourcePhone;

      // The first occurrence keeps the real number, if no other member
      // outside this import already owns it. Later occurrences get placeholders.
      if (
        !seenSourcePhones.has(sourcePhone) &&
        !assignedPhones.has(sourcePhone)
      ) {
        chosenPhone = sourcePhone;
        seenSourcePhones.add(sourcePhone);
      } else {
        chosenPhone = placeholderPhone(member.legacyId, assignedPhones);
      }
    } else if (assignedPhones.has(sourcePhone)) {
      // Do not steal a phone number from an unrelated/live member.
      dbPhoneCollisionRows++;
      legacyPhone = member.sourcePhone;
      chosenPhone = placeholderPhone(member.legacyId, assignedPhones);
    } else {
      chosenPhone = sourcePhone;
    }

    if (chosenPhone !== sourcePhone) placeholderRows++;

    if (assignedPhones.has(chosenPhone)) {
      throw new Error(
        `Generated phone collision "${chosenPhone}" for legacy ID ${member.legacyId}. No DB changes made.`,
      );
    }
    assignedPhones.add(chosenPhone);

    const email = `legacy${member.legacyId}@gmail.com`;
    if (externalEmails.has(email)) {
      throw new Error(
        `Email ${email} is already used by a member outside this import. No DB changes made.`,
      );
    }

    planned.push({
      ...member,
      phone: chosenPhone,
      legacyPhone,
      email,
    });
  }

  const insertCount = planned.filter(
    (m) => !existingByLegacyId.has(m.legacyId),
  ).length;
  const updateCount = planned.length - insertCount;

  // Validate the branch reference before commit.
  const branch = await prisma.branch.findUnique({
    where: { id: BRANCH_ID },
    select: { id: true, name: true },
  });
  if (!branch) {
    throw new Error(
      `Branch ${BRANCH_ID} was not found. Set LEGACY_BRANCH_ID to the correct branch ID.`,
    );
  }

  console.log("\n========== MEMBER IMPORT REVIEW ==========");
  console.log(`Source rows:                 ${sourceRows.length}`);
  console.log(`New members to insert:       ${insertCount}`);
  console.log(`Existing members to update:  ${updateCount}`);
  console.log(`Duplicate-phone rows:        ${duplicatePhoneRows}`);
  console.log(`Missing-phone rows:          ${missingPhoneRows}`);
  console.log(`Invalid-phone rows:          ${invalidPhoneRows}`);
  console.log(`Phone collisions in DB:      ${dbPhoneCollisionRows}`);
  console.log(`Placeholder phones assigned: ${placeholderRows}`);
  console.log(`Branch:                      ${branch.name} (${branch.id})`);
  console.log("Other tables touched:        NONE");
  console.log("==========================================\n");

  if (!COMMIT) {
    console.log("DRY RUN ONLY — database was NOT changed.");
    console.log("Review the counts above. To import, rerun with --commit.");
    return;
  }

  // Interactive transaction: first move existing incoming members to unique
  // temporary phone values. This safely handles phone swaps / duplicate-phone
  // reassignment without violating the unique phone constraint mid-import.
  await prisma.$transaction(
    async (tx) => {
      // Block every current phone while staging, including phones belonging
      // to incoming legacy members that will be reassigned in this transaction.
      const temporaryPhones = new Set<string>([
        ...assignedPhones,
        ...existingMembers.map((m) => m.phone),
      ]);
      const temporaryEmails = new Set<string>(
        existingMembers.map((m) => m.email),
      );

      for (const member of planned) {
        const existing = existingByLegacyId.get(member.legacyId);
        if (!existing) continue;

        const tempPhone = placeholderPhone(member.legacyId, temporaryPhones);
        temporaryPhones.add(tempPhone);

        let tempEmail = `member-import-${existing.id}@temporary.invalid`;
        let suffix = 0;
        while (temporaryEmails.has(tempEmail)) {
          suffix++;
          tempEmail = `member-import-${existing.id}-${suffix}@temporary.invalid`;
        }
        temporaryEmails.add(tempEmail);

        await tx.member.update({
          where: { id: existing.id },
          data: { phone: tempPhone, email: tempEmail },
        });
      }

      for (const member of planned) {
        const existing = existingByLegacyId.get(member.legacyId);

        const data = {
          name: member.name,
          phone: member.phone,
          email: member.email,
          dob: member.dob,
          gender: member.gender,
          address: member.address,
          legacyPhone: member.legacyPhone,
          // Preserve an existing branch assignment; assign this branch to new
          // members and to existing legacy members that do not have one.
          branchId: existing?.branchId || BRANCH_ID,
        };

        if (existing) {
          await tx.member.update({
            where: { id: existing.id },
            data,
          });
        } else {
          await tx.member.create({
            data: {
              legacyId: member.legacyId,
              ...data,
            },
          });
        }
      }
    },
    {
      maxWait: 10_000,
      timeout: 120_000,
    },
  );

  console.log("COMMITTED successfully.");
  console.log(`Inserted: ${insertCount}`);
  console.log(`Updated:  ${updateCount}`);
  console.log("Only the Member table was modified.");
}

main()
  .catch((error) => {
    console.error("\nMEMBER IMPORT FAILED:");
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
