// src/workout/historyFormat.ts
// Formatting helpers for the history screens (all dates in Asia/Kolkata).
import type { HistorySession } from '../api/workouts';

const TZ = 'Asia/Kolkata';

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });

export const fmtDayLong = (dateKey: string) =>
  new Date(`${dateKey}T12:00:00+05:30`).toLocaleDateString('en-IN', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
  });

export const fmtDuration = (sec: number) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
};

export const zoneSecs = (s: HistorySession) => [s.z1Sec, s.z2Sec, s.z3Sec, s.z4Sec, s.z5Sec];