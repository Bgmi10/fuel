-- Fake heart rates for 1:35 PM to 2:00 PM IST on 17 Dec 2026 (test members).
-- Change the two timestamps to match your broadcast. Safe to run more than once.
WITH win AS (
  SELECT (timestamptz '2026-12-17 13:35:00+05:30' AT TIME ZONE 'UTC') AS s,
         (timestamptz '2026-12-17 14:00:00+05:30' AT TIME ZONE 'UTC') AS e
), tv AS (
  SELECT "branchId" FROM "TvDevice" WHERE "revokedAt" IS NULL ORDER BY "createdAt" LIMIT 1
), mem AS (
  SELECT m.id, right(m.id, 1)::int AS n FROM "Member" m WHERE m.id LIKE 'dummy-member-%' ORDER BY m.id LIMIT 6
), ins AS (
  INSERT INTO "HeartRateSession"
    (id, "memberId", "branchId", "bandCode", "dateKey", "startedAt", "endedAt", "lastActivityAt", "maxHrUsed", "updatedAt")
  SELECT 'dummy-1335-' || mem.id, mem.id, tv."branchId", 'DUMMY' || mem.n,
         to_char((win.s AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
         win.s, win.e, win.e, 190, now() AT TIME ZONE 'UTC'
  FROM mem, win, tv
  ON CONFLICT (id) DO NOTHING
  RETURNING id, "memberId"
)
INSERT INTO "HeartRateSample" ("sessionId", ts, bpm)
SELECT ins.id, t, round(120 + 10 * mem.n + 35 * sin(extract(epoch FROM t) / 90 + mem.n))::int
FROM ins
JOIN mem ON mem.id = ins."memberId",
     win,
     generate_series(win.s, win.e, interval '1 second') AS t
ON CONFLICT DO NOTHING;