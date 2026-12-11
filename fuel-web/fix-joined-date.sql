-- fix-member-joined-dates.sql
-- Sets "Joined" (Member.createdAt) of every MIGRATED member (legacyId is set) to the
-- start date of their FIRST membership. Members created in the new software
-- (no legacyId) are never touched.
--
--   * member has memberships  -> joined = start date of the earliest one (12:00 noon IST),
--                                never later than now
--   * member has no membership -> joined = same as the nearest older member id that has one
--                                (member ids are given in order of registration)
--
-- DRY RUN (default; the last line is ROLLBACK, so nothing changes):
--   sudo docker exec -i fuel-postgres psql -U postgres -d fuel < fix-member-joined-dates.sql
--
-- REAL RUN: take a backup, then change the last line to COMMIT:
--   sudo docker exec fuel-postgres pg_dump -U postgres -d fuel -Fc > ~/fuel_backup_pre_joined.dump
--   sed -i 's/^ROLLBACK;/COMMIT;/' fix-member-joined-dates.sql
--   sudo docker exec -i fuel-postgres psql -U postgres -d fuel < fix-member-joined-dates.sql

\set ON_ERROR_STOP on
BEGIN;

\echo '=== BEFORE: most common Joined dates of migrated members ==='
SELECT ("createdAt" + interval '5 hours 30 minutes')::date AS joined_date, count(*) AS members
FROM "Member"
WHERE "legacyId" IS NOT NULL
GROUP BY 1
ORDER BY 2 DESC, 1 DESC
LIMIT 8;

-- ---------------------------------------------------------------
-- 1. work out the correct date for each migrated member
-- ---------------------------------------------------------------
CREATE TEMP TABLE j AS
SELECT m.id,
       m.name,
       NULLIF(regexp_replace(m."legacyId", '\D', '', 'g'), '')::int AS n,
       m."createdAt" AS old_joined,
       (SELECT min(s."startDate") FROM "Subscription" s WHERE s."memberId" = m.id) AS first_start,
       NULL::timestamp AS new_joined,
       NULL::text AS source
FROM "Member" m
WHERE m."legacyId" IS NOT NULL;

-- members with at least one membership: start date of the first one, at 12:00 noon IST
UPDATE j
SET new_joined = LEAST(first_start + interval '6 hours 30 minutes', (now() AT TIME ZONE 'UTC')),
    source = '1 first membership start'
WHERE first_start IS NOT NULL;

-- members with no membership: the nearest older member id that has one (else the nearest newer one)
UPDATE j x
SET new_joined = COALESCE(
      (SELECT y.new_joined FROM j y WHERE y.first_start IS NOT NULL AND y.n < x.n ORDER BY y.n DESC LIMIT 1),
      (SELECT y.new_joined FROM j y WHERE y.first_start IS NOT NULL AND y.n > x.n ORDER BY y.n ASC LIMIT 1)),
    source = '2 estimated from neighbouring member id'
WHERE x.first_start IS NULL;

\echo '=== WHAT WILL CHANGE ==='
SELECT source,
       count(*) AS members,
       count(*) FILTER (WHERE old_joined IS DISTINCT FROM new_joined) AS will_change
FROM j
GROUP BY source
ORDER BY source;

\echo '=== SAMPLE of members that change (those with the newest wrong date first) ==='
SELECT n AS member_id, name,
       (old_joined + interval '5 hours 30 minutes')::date AS joined_now,
       (new_joined + interval '5 hours 30 minutes')::date AS joined_will_be,
       source
FROM j
WHERE old_joined IS DISTINCT FROM new_joined
ORDER BY old_joined DESC
LIMIT 15;

-- ---------------------------------------------------------------
-- 2. apply
-- ---------------------------------------------------------------
UPDATE "Member" m
SET "createdAt" = j.new_joined
FROM j
WHERE j.id = m.id
  AND j.new_joined IS NOT NULL
  AND m."createdAt" IS DISTINCT FROM j.new_joined;

\echo '=== AFTER: most common Joined dates of migrated members ==='
SELECT ("createdAt" + interval '5 hours 30 minutes')::date AS joined_date, count(*) AS members
FROM "Member"
WHERE "legacyId" IS NOT NULL
GROUP BY 1
ORDER BY 2 DESC, 1 DESC
LIMIT 8;

\echo '=== AFTER: sanity (joined_in_future must be 0) ==='
SELECT count(*) AS migrated_members,
       count(*) FILTER (WHERE "createdAt" > now()) AS joined_in_future,
       min(("createdAt" + interval '5 hours 30 minutes')::date) AS earliest_joined,
       max(("createdAt" + interval '5 hours 30 minutes')::date) AS latest_joined
FROM "Member"
WHERE "legacyId" IS NOT NULL;

-- ---------------------------------------------------------------
-- 3. INFO only: are the invoice / payment dates also wrong?
--    If one single day (like the day the data was re-loaded) dominates here, tell me.
-- ---------------------------------------------------------------
\echo '=== INFO: most common invoice dates (migrated invoices) ==='
SELECT ("createdAt" + interval '5 hours 30 minutes')::date AS invoice_date, count(*) AS invoices
FROM "Invoice"
WHERE "invoiceNumber" LIKE 'LEGACY-%'
GROUP BY 1
ORDER BY 2 DESC
LIMIT 4;

\echo '=== INFO: most common payment dates (migrated payments) ==='
SELECT ("paidAt" + interval '5 hours 30 minutes')::date AS paid_date, count(*) AS payments
FROM "Payment"
WHERE "receiptNumber" LIKE 'LEGACY-RC-%'
GROUP BY 1
ORDER BY 2 DESC
LIMIT 4;

ROLLBACK;  -- change to COMMIT; for the real run (see the header)