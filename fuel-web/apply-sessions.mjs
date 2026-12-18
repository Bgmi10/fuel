// Web app only. Run from the web project root:
//   node apply-web-fixes.mjs "app/dashboard/workout-broadcasts/page.tsx"
// Adds a "Duplicate as new broadcast" button. Nothing is written unless every edit matches.
import { readFileSync, writeFileSync } from "node:fs";

const PAGE = process.argv[2];
if (!PAGE) throw new Error("Pass the path of the broadcasts page.tsx");

let text = readFileSync(PAGE, "utf8").replace(/\r\n/g, "\n");
if (text.includes("onDuplicate")) throw new Error("Already applied.");

function swap(anchor, code) {
  const pattern = anchor.trim().split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const found = text.match(new RegExp(pattern, "g"));
  if (!found || found.length !== 1) throw new Error("Expected one match for: " + anchor);
  text = text.replace(new RegExp(pattern), (m) => code.replace("@@MATCH@@", () => m));
}

swap("onControl, onDelete, }: {", "onControl,\n  onDelete,\n  onDuplicate,\n}: {");
swap('onControl: (action: "start" | "pause" | "resume" | "stop") => void; onDelete: () => void; }) {',
  'onControl: (action: "start" | "pause" | "resume" | "stop") => void;\n  onDelete: () => void;\n  onDuplicate: () => void;\n}) {');
swap("onDelete={() => void remove(broadcast)}", "onDelete={() => void remove(broadcast)}\n                    onDuplicate={() => duplicate(broadcast)}");
swap("function openPreview(broadcast: Broadcast, tvId?: string) {", String.raw`function duplicate(broadcast: Broadcast) {
    setError("");
    setSuccess("");
    resetPicker();
    setDraft({ ...draftFromBroadcast(broadcast), id: null, nextSession: "", sessions: [] });
  }

  @@MATCH@@`);
swap('{!running && ( <button type="button" onClick={onDelete}', String.raw`{!running && (
        <button
          type="button"
          onClick={onDuplicate}
          disabled={busy}
          className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-zinc-800 px-2 py-1.5 text-[11px] text-zinc-300 hover:border-lime-400/40 hover:text-lime-300"
        >
          Duplicate as new broadcast
        </button>
      )}

      @@MATCH@@`);

writeFileSync(PAGE, text);
console.log("Done. Updated: " + PAGE);