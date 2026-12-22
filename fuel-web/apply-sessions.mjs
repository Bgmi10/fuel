// Web project, from the root. Sessions run hourly: ads may only use the hour minus the workout.
//   node apply-slot-limit.mjs "app/dashboard/workout-broadcasts/page.tsx"
// Nothing is written unless every edit finds its place.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const PAGE = process.argv[2];
if (!PAGE) throw new Error("Pass the path of the broadcasts page.tsx");
const SERVICE = "src/lib/tv/broadcast-service.ts";
const TIMELINE = "src/components/tv/idle-timeline.tsx";

const files = {};
for (const f of [PAGE, SERVICE, TIMELINE]) {
  if (!existsSync(f)) throw new Error("Not found: " + f);
  files[f] = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
}
if (files[PAGE].includes("SLOT_SECONDS")) throw new Error("Already applied.");

function swap(file, anchor, code) {
  const pattern = anchor.trim().split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const found = files[file].match(new RegExp(pattern, "g"));
  if (!found || found.length !== 1) throw new Error(file + ": expected one match for: " + anchor);
  files[file] = files[file].replace(new RegExp(pattern), (m) => code.replace(/@@MATCH@@/g, () => m));
}

// ---------------- Page ----------------
swap(PAGE, "const inputClass =", "/** Sessions run on the hour: the time free for ads is the hour minus the workout. */\nconst SLOT_SECONDS = 3600;\n\n@@MATCH@@");

const memo = /const idleGap = useMemo\(\(\) => \{[\s\S]*?\}, \[draft, overall, broadcasts\]\);/;
if (!memo.test(files[PAGE])) throw new Error(PAGE + ": could not find the idleGap block from step 3.");
files[PAGE] = files[PAGE].replace(memo, () => String.raw`const idleGap = useMemo(() => {
    if (!draft || !overall || !("totalMs" in overall)) {
      return null;
    }

    // The hour minus the workout. This holds even without an auto-start time.
    const hourFree = Math.floor(SLOT_SECONDS - overall.totalMs / 1000);
    const startIso = fromLocalInput(draft.nextSession);

    if (!startIso) {
      return hourFree;
    }

    const start = Date.parse(startIso);
    const tvIds = Object.keys(draft.tvSelections);

    const nextStart = broadcasts
      .filter(
        (b) =>
          b.id !== draft.id &&
          b.status === "SCHEDULED" &&
          b.dateKey === draft.dateKey &&
          b.nextSessionStartsAt &&
          b.tvs.some((tv) => tvIds.includes(tv.tvDeviceId))
      )
      .map((b) => Date.parse(b.nextSessionStartsAt as string))
      .filter((ms) => ms > start)
      .sort((a, b) => a - b)[0];

    // Whichever ends first: the hour, or the next scheduled session.
    return nextStart === undefined
      ? hourFree
      : Math.min(hourFree, Math.floor((nextStart - start - overall.totalMs) / 1000));
  }, [draft, overall, broadcasts]);`);

swap(PAGE, "Set an Auto-start time so the free time before the next session can be checked.",
  "Set an Auto-start time to also check the free time before the next session.");

// ---------------- Idle timeline wording ----------------
swap(TIMELINE, '" · no later session today, it loops until the end of the day"', '" · add the timers to see how much time is free"');
swap(TIMELINE, '" free before the next session"', '" free this hour (after the workout)"');
swap(TIMELINE, "There is no free time before the next session, so no idle items can be added.",
  "There is no free time left in this hour, so no idle items can be added.");

// ---------------- Server: same rule, checked on save ----------------
swap(SERVICE, "if (idleItems.length > 0 && input.nextSessionStartsAt) {", "if (idleItems.length > 0) {");
swap(SERVICE, "const startMs = Date.parse(input.nextSessionStartsAt);",
  "const startMs = input.nextSessionStartsAt ? Date.parse(input.nextSessionStartsAt) : 0;");
swap(SERVICE, "const next = await prisma.workoutBroadcast.findFirst({ where: { ...(selfId ?", String.raw`// Sessions run on the hour: ads may only use the hour minus the workout.
    const hourFree = 3600 - Math.floor(lengthMs / 1000);

    if (total > hourFree) {
      throw new HttpError(
        400,
        "The idle items add up to " + total + " s but only " + Math.max(0, hourFree) + " s are free this hour after the workout."
      );
    }

    const next = !input.nextSessionStartsAt ? null : await prisma.workoutBroadcast.findFirst({ where: { ...(selfId ?`);

for (const [path, content] of Object.entries(files)) writeFileSync(path, content);
console.log("Done. Updated:\n" + Object.keys(files).join("\n"));