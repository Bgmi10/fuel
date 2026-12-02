// src/workout/sampleStore.ts
// Local buffer: every sample is written to SQLite first, then uploaded in batches.
// If the app is killed or the network drops, nothing already captured is lost.

import * as SQLite from 'expo-sqlite';
import { uploadSamples } from '../api/workouts';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function db() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const d = await SQLite.openDatabaseAsync('fuel_workouts.db');
      await d.execAsync(`
        CREATE TABLE IF NOT EXISTS samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          ts INTEGER NOT NULL,
          bpm INTEGER NOT NULL,
          sent INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_samples_session ON samples(session_id, sent);
      `);
      return d;
    })();
  }
  return dbPromise;
}

export async function addSample(sessionId: string, ts: number, bpm: number) {
  const d = await db();
  await d.runAsync('INSERT INTO samples (session_id, ts, bpm) VALUES (?, ?, ?)', sessionId, ts, bpm);
}

/** Uploads unsent samples in chunks. Safe to call repeatedly; failures leave rows unsent. */
export async function flushSamples(sessionId: string): Promise<boolean> {
  const d = await db();
  try {
    while (true) {
      const rows = await d.getAllAsync<{ id: number; ts: number; bpm: number }>(
        'SELECT id, ts, bpm FROM samples WHERE session_id = ? AND sent = 0 ORDER BY ts LIMIT 500',
        sessionId
      );
      if (rows.length === 0) return true;
      await uploadSamples(sessionId, rows.map((r) => ({ ts: r.ts, bpm: r.bpm })));
      const ids = rows.map((r) => r.id).join(',');
      await d.execAsync(`UPDATE samples SET sent = 1 WHERE id IN (${ids})`);
    }
  } catch {
    return false;
  }
}

/** Sessions that still have unsent samples (e.g. app was killed). Use on app start to resume uploads. */
export async function sessionsWithUnsent(): Promise<string[]> {
  const d = await db();
  const rows = await d.getAllAsync<{ session_id: string }>(
    'SELECT DISTINCT session_id FROM samples WHERE sent = 0'
  );
  return rows.map((r) => r.session_id);
}