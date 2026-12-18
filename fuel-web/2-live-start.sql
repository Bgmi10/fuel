-- Opens 6 fake "recording now" sessions for the test members (for the live panel).
WITH tv AS (
  SELECT "branchId" FROM "TvDevice" WHERE "revokedAt" IS NULL ORDER BY "createdAt" LIMIT 1
), mem AS (
  SELECT m.id, right(m.id, 1)::int AS n FROM "Member" m WHERE m.id LIKE 'dummy-member-%' ORDER BY m.id LIMIT 50
)
INSERT INTO "HeartRateSession"
  (id, "memberId", "branchId", "bandCode", "dateKey", "startedAt", "lastActivityAt", "maxHrUsed", "updatedAt")
SELECT 'dummy-live-' || mem.id, mem.id, tv."branchId", 'LIVE' || mem.n,
       to_char((now() AT TIME ZONE 'UTC' AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
       (now() AT TIME ZONE 'UTC') - interval '10 minutes', now() AT TIME ZONE 'UTC', 190, now() AT TIME ZONE 'UTC'
FROM mem, tv
ON CONFLICT (id) DO UPDATE SET "lastActivityAt" = excluded."lastActivityAt", "endedAt" = NULL;