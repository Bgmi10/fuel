"use client";

/**
 * Idle playlist editor: the ads and next-session cards the TV loops through after a
 * session, until the next one starts. A bar shows how much of the free time is used;
 * nothing can be added or lengthened beyond it.
 */
import { ChevronDown, ChevronUp, Copy, Film, ImageIcon, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

export interface AdOption {
  id: string;
  name: string;
  kind: "IMAGE" | "VIDEO";
  format: "FULLSCREEN" | "L_SHAPE";
  mediaUrl: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  isActive: boolean;
}

export interface DraftIdleItem {
  key: string;
  kind: "IMAGE" | "VIDEO" | "IDLE_SCREEN";
  adId: string | null;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number;
}

const MIN_SECONDS = 3;

const fmt = (seconds: number) =>
  String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(Math.max(0, seconds) % 60).padStart(2, "0");

const COLOR = { IMAGE: "bg-lime-400", VIDEO: "bg-sky-400", IDLE_SCREEN: "bg-zinc-500" } as const;

const newKey = () => crypto.randomUUID();

export function IdleTimeline({
  items,
  ads,
  gapSeconds,
  idleScreenSeconds,
  onChange,
  onIdleScreenSecondsChange,
}: {
  items: DraftIdleItem[];
  /** Full-screen ads only. */
  ads: AdOption[];
  /** Free seconds before the next session. null => no limit (nothing scheduled later today). */
  gapSeconds: number | null;
  idleScreenSeconds: number;
  onChange: (next: DraftIdleItem[]) => void;
  onIdleScreenSecondsChange: (seconds: number) => void;
}) {
  const [pick, setPick] = useState("");

  const total = items.reduce((sum, item) => sum + item.durationSeconds, 0);
  const remaining = gapSeconds === null ? Infinity : gapSeconds - total;
  const barBase = Math.max(gapSeconds ?? 0, total, 1);
  const over = gapSeconds !== null && total > gapSeconds;
  const adById = new Map(ads.map((ad) => [ad.id, ad]));

  function update(index: number, changes: Partial<DraftIdleItem>) {
    onChange(items.map((item, i) => (i === index ? { ...item, ...changes } : item)));
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;

    if (target < 0 || target >= items.length) {
      return;
    }

    const next = items.slice();
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  }

  function addAd() {
    const ad = adById.get(pick);

    if (!ad) {
      return;
    }

    const seconds = ad.kind === "VIDEO" ? ad.durationSeconds ?? 10 : Math.max(MIN_SECONDS, ad.durationSeconds ?? 10);

    if (seconds > remaining) {
      return;
    }

    onChange([
      ...items,
      { key: newKey(), kind: ad.kind, adId: ad.id, mediaUrl: ad.mediaUrl, thumbnailUrl: ad.thumbnailUrl, durationSeconds: seconds },
    ]);
  }

  function addIdleScreen() {
    if (idleScreenSeconds > remaining) {
      return;
    }

    onChange([
      ...items,
      { key: newKey(), kind: "IDLE_SCREEN", adId: null, mediaUrl: null, thumbnailUrl: null, durationSeconds: idleScreenSeconds },
    ]);
  }

  const chosen = adById.get(pick);
  const chosenSeconds = chosen ? (chosen.kind === "VIDEO" ? chosen.durationSeconds ?? 10 : Math.max(MIN_SECONDS, chosen.durationSeconds ?? 10)) : 0;

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="font-medium text-zinc-400">Idle playlist</span>
          <span className={over ? "text-red-400" : "text-zinc-500"}>
            {gapSeconds === null
              ? "Used " + fmt(total) + " · add the timers to see how much time is free"
              : "Used " + fmt(total) + " of " + fmt(Math.max(0, gapSeconds)) + " free this hour (after the workout)"}
          </span>
        </div>

        <div className="flex h-3 w-full overflow-hidden rounded-full bg-zinc-800">
          {items.map((item) => (
            <div
              key={item.key}
              title={item.kind + " " + item.durationSeconds + "s"}
              className={"h-full border-r border-zinc-900 " + COLOR[item.kind]}
              style={{ width: (item.durationSeconds / barBase) * 100 + "%" }}
            />
          ))}
        </div>

        {gapSeconds !== null && gapSeconds <= 0 && (
          <p className="mt-1.5 text-[11px] text-amber-400">
            There is no free time left in this hour, so no idle items can be added.
          </p>
        )}
      </div>

      <div className="space-y-2">
        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 py-6 text-center text-xs text-zinc-600">
            Nothing added. The idle screen alone shows the next session.
          </div>
        ) : (
          items.map((item, index) => {
            const ad = item.adId ? adById.get(item.adId) : undefined;
            const fixed = item.kind === "VIDEO";
            const max = remaining === Infinity ? 3600 : item.durationSeconds + remaining;

            return (
              <div key={item.key} className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                <span className={"h-8 w-1.5 shrink-0 rounded " + COLOR[item.kind]} />

                {item.thumbnailUrl || item.kind === "IMAGE" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.thumbnailUrl ?? item.mediaUrl ?? ""} alt="" className="h-9 w-16 shrink-0 rounded object-cover" />
                ) : (
                  <div className="flex h-9 w-16 shrink-0 items-center justify-center rounded bg-zinc-800 text-zinc-500">
                    {item.kind === "VIDEO" ? <Film size={15} /> : <ImageIcon size={15} />}
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-zinc-300">
                    {item.kind === "IDLE_SCREEN" ? "Next session card" : ad?.name ?? "Ad"}
                  </p>
                  <p className="text-[10px] text-zinc-600">
                    {item.kind === "IDLE_SCREEN" ? "Idle screen" : item.kind === "VIDEO" ? "Video, plays to its end" : "Image"}
                  </p>
                </div>

                {fixed ? (
                  <span className="w-20 text-right text-xs tabular-nums text-zinc-400">{item.durationSeconds} s</span>
                ) : (
                  <div className="relative w-24">
                    <input
                      type="number"
                      min={MIN_SECONDS}
                      max={max}
                      value={item.durationSeconds}
                      onChange={(event) => {
                        const value = Math.round(Number(event.target.value));
                        update(index, { durationSeconds: Math.min(max, Math.max(MIN_SECONDS, Number.isFinite(value) ? value : MIN_SECONDS)) });
                      }}
                      className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-1.5 pl-2 pr-6 text-xs text-white outline-none focus:border-lime-400"
                    />
                    <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-zinc-600">s</span>
                  </div>
                )}

                <div className="flex shrink-0 items-center">
                  <button type="button" title="Move up" disabled={index === 0} onClick={() => move(index, -1)} className="rounded p-1.5 text-zinc-500 hover:text-white disabled:opacity-20">
                    <ChevronUp size={15} />
                  </button>
                  <button type="button" title="Move down" disabled={index === items.length - 1} onClick={() => move(index, 1)} className="rounded p-1.5 text-zinc-500 hover:text-white disabled:opacity-20">
                    <ChevronDown size={15} />
                  </button>
                  <button
                    type="button"
                    title={item.durationSeconds > remaining ? "Not enough free time" : "Duplicate"}
                    disabled={item.durationSeconds > remaining}
                    onClick={() => onChange([...items.slice(0, index + 1), { ...item, key: newKey() }, ...items.slice(index + 1)])}
                    className="rounded p-1.5 text-zinc-500 hover:text-white disabled:opacity-20"
                  >
                    <Copy size={14} />
                  </button>
                  <button type="button" title="Remove" onClick={() => onChange(items.filter((_, i) => i !== index))} className="rounded p-1.5 text-zinc-500 hover:text-red-400">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
        <label className="min-w-[200px] flex-1 text-xs text-zinc-400">
          Add an ad
          <select
            value={pick}
            onChange={(event) => setPick(event.target.value)}
            className="mt-1 w-full rounded-md border border-zinc-800 bg-zinc-900 px-2 py-2 text-xs text-white outline-none focus:border-lime-400"
          >
            <option value="">Choose from the library</option>
            {ads.map((ad) => (
              <option key={ad.id} value={ad.id}>
                {ad.name} ({ad.kind === "VIDEO" ? "video " + (ad.durationSeconds ?? 0) + " s" : "image"})
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={addAd}
          disabled={!chosen || chosenSeconds > remaining}
          title={chosen && chosenSeconds > remaining ? "Does not fit in the free time" : undefined}
          className="inline-flex items-center gap-1.5 rounded-md bg-lime-400 px-3 py-2 text-xs font-semibold text-black hover:bg-lime-300 disabled:opacity-40"
        >
          <Plus size={14} /> Add
        </button>

        <div className="ml-auto flex items-end gap-2">
          <label className="text-xs text-zinc-400">
            Idle screen length
            <div className="relative mt-1 w-24">
              <input
                type="number"
                min={MIN_SECONDS}
                max={120}
                value={idleScreenSeconds}
                onChange={(event) => {
                  const value = Math.round(Number(event.target.value));
                  onIdleScreenSecondsChange(Math.min(120, Math.max(MIN_SECONDS, Number.isFinite(value) ? value : 10)));
                }}
                className="w-full rounded-md border border-zinc-800 bg-zinc-900 py-2 pl-2 pr-6 text-xs text-white outline-none focus:border-lime-400"
              />
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-zinc-600">s</span>
            </div>
          </label>

          <button
            type="button"
            onClick={addIdleScreen}
            disabled={idleScreenSeconds > remaining}
            className="rounded-md border border-zinc-700 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-lime-400/40 hover:text-lime-300 disabled:opacity-40"
          >
            Add idle screen
          </button>
        </div>
      </div>

      <p className="text-[11px] text-zinc-600">
        The list repeats until the next session starts. Videos play to their own end; images and idle screens can be
        any length (minimum {MIN_SECONDS} s).
      </p>
    </div>
  );
}