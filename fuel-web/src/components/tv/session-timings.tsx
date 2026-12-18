"use client";

import type { Session } from "@/src/lib/tv/sessions";

export function loadSavedSessions(_branchId: string): Session[] {
  return [];
}

export function saveSessions(_branchId: string, _sessions: Session[]) {}

export function SessionTimings(_props: { value?: Session[]; overallMs?: number | null; onChange?: (next: Session[]) => void }) {
  return (
    <p className="text-[11px] leading-relaxed text-zinc-500">
      Sessions are automatic. Give each broadcast its Auto-start time below. It runs once for the overall timer
      length, then the TV shows the heart rate summary until the next session starts.
    </p>
  );
}
