"use client";

import { Plus, Trash2 } from "lucide-react";

import type { Session } from "@/src/lib/tv/sessions";

const key = (branchId: string) => "tv-sessions:" + branchId;

export function loadSavedSessions(branchId: string): Session[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(branchId)) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export function saveSessions(branchId: string, sessions: Session[]) {
  try {
    if (sessions.length) localStorage.setItem(key(branchId), JSON.stringify(sessions));
  } catch {
    /* storage blocked: nothing to remember */
  }
}

const input =
  "rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white outline-none focus:border-lime-400";

export function SessionTimings({ value, onChange }: { value: Session[]; onChange: (next: Session[]) => void }) {
  const set = (index: number, changes: Partial<Session>) =>
    onChange(value.map((s, i) => (i === index ? { ...s, ...changes } : s)));

  return (
    <div className="space-y-2">
      {value.map((session, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <span className="w-20 text-xs text-zinc-400">Session {index + 1}</span>
          {(["start", "stop"] as const).map((field) => (
            <label key={field} className="flex items-center gap-2 text-xs text-zinc-500">
              {field === "start" ? "Start" : "Stop"}
              <input
                type="time"
                style={{ colorScheme: "dark" }}
                value={session[field]}
                onChange={(e) => set(index, { [field]: e.target.value })}
                className={input}
              />
            </label>
          ))}
          <button
            type="button"
            aria-label={"Remove session " + (index + 1)}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
            className="rounded-md p-2 text-zinc-500 hover:text-red-400"
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...value, { start: "", stop: "" }])}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-300 hover:border-lime-400/40"
      >
        <Plus size={14} /> Add session
      </button>
      <p className="text-[11px] text-zinc-600">
        Times are IST. The workout restarts at each start time and loops until that stop time.
      </p>
    </div>
  );
}
