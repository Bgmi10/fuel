// src/workout/useWorkoutSession.ts
// One hook that owns: band connection, live BPM, session timer/zones/avg/max/calories,
// local buffering, batched upload, and auto-reconnect.
// Durations come from sample TIMESTAMPS (not setInterval), so they stay correct even if
// JS is throttled while the screen is locked.
//
// IMPORTANT: this hook must be used ONLY inside WorkoutSessionProvider (mounted once,
// above all screens). If a screen calls it directly, leaving the screen kills the session.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BandClient, createBandClient } from '../ble/bandClient';
import { Profile, Zone, kcalPerMin, maxHrFor, zoneOf } from './zones';
import { addSample, flushSamples } from './sampleStore';
import { finishSession, startSession, SessionSummary } from '../api/workouts';

export type Status = 'idle' | 'connecting' | 'connected' | 'running' | 'reconnecting' | 'error';

export type Stats = {
  activeSec: number;
  zoneSec: [number, number, number, number, number];
  avgHr: number;
  maxHr: number;
  calories: number;
};

const EMPTY: Stats = { activeSec: 0, zoneSec: [0, 0, 0, 0, 0], avgHr: 0, maxHr: 0, calories: 0 };
const GAP_SEC = 8;      // a gap bigger than this is a dropout: not counted as active time
const STALE_MS = 5000;  // show n/a when no sample arrives foßr this long
const FLUSH_MS = 5000;  // upload buffered samples every 5s
const MAX_RECONNECTS = 5;

const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

const bandCodeOf = (raw: string) => raw.trim().toUpperCase().replace(/^CL837-?/, '');

export function useWorkoutSession(profile: Profile, useMock = false) {
  // Create the client exactly once (lazy init, so the factory isn't called on every render).
  const clientRef = useRef<BandClient | null>(null);
  if (!clientRef.current) clientRef.current = createBandClient(useMock);
  const client = clientRef.current;

  const maxHr = useMemo(() => maxHrFor(profile), [profile]);

  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);
  const [bpm, setBpm] = useState<number | null>(null);
  const [zone, setZone] = useState<Zone | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats>(EMPTY);
  const [bandId, setBandId] = useState('');

  // refs hold live values so callbacks never see stale state
  const statusRef = useRef<Status>('idle');
  const bandIdRef = useRef('');
  const profileRef = useRef(profile);
  const maxHrRef = useRef(maxHr);
  profileRef.current = profile;
  maxHrRef.current = maxHr;

  const sessionRef = useRef<{ id: string; startedAt: number } | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const lastSampleAtRef = useRef(0);
  const acc = useRef({
    activeSec: 0,
    zoneSec: [0, 0, 0, 0, 0] as Stats['zoneSec'],
    sum: 0,
    n: 0,
    max: 0,
    kcal: 0,
  });
  const flushTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const setStatusBoth = (s: Status) => {
    statusRef.current = s;
    setStatus(s);
  };

  const clearFlushTimer = () => {
    if (flushTimer.current) {
      clearInterval(flushTimer.current);
      flushTimer.current = null;
    }
  };

  const snapshot = (): Stats => ({
    activeSec: acc.current.activeSec,
    zoneSec: [...acc.current.zoneSec] as Stats['zoneSec'],
    avgHr: acc.current.n ? Math.round(acc.current.sum / acc.current.n) : 0,
    maxHr: acc.current.max,
    calories: Math.round(acc.current.kcal),
  });

  // ---- incoming heart-rate samples ----
  // Depends ONLY on [client]. Profile / maxHr are read through refs, so a profile refresh
  // can never trigger the cleanup below and drop the band mid-workout.
  useEffect(() => {
    const offBpm = client.onBpm((value, ts) => {
      lastSampleAtRef.current = Date.now();
      const z = zoneOf(value, maxHrRef.current);
      setBpm(value);
      setZone(z);

      if (statusRef.current !== 'running' || !sessionRef.current) return;

      const prev = lastTsRef.current;
      lastTsRef.current = ts;
      const dt = prev === null ? 0 : (ts - prev) / 1000;
      const a = acc.current;

      if (dt > 0 && dt <= GAP_SEC) {
        a.activeSec += dt;
        a.zoneSec[z - 1] += dt;
        a.kcal += (kcalPerMin(value, profileRef.current) * dt) / 60;
      }
      a.sum += value;
      a.n += 1;
      a.max = Math.max(a.max, value);

      addSample(sessionRef.current.id, ts, value).catch(() => {});
      setStats(snapshot());
    });

    const offBatt = client.onBattery(setBattery);

    const currentStatus = () => statusRef.current as Status; // widened, avoids TS narrowing

    const offDc = client.onDisconnect(async () => {
      if (statusRef.current !== 'running' && statusRef.current !== 'connected') return;
      const wasRunning = statusRef.current === 'running';
      setStatusBoth('reconnecting');
      setBpm(null);
      setZone(null);

      for (let i = 0; i < MAX_RECONNECTS; i++) {
        // user disconnected / logged out while we were retrying: stop
        if (currentStatus() !== 'reconnecting') return;
        try {
          await client.connect(bandIdRef.current);
          if (currentStatus() !== 'reconnecting') {
            // user disconnected while connect() was in flight: release the band again
            await client.disconnect().catch(() => {});
            return;
          }
          lastTsRef.current = null; // do not count the offline gap as active time
          setStatusBoth(wasRunning ? 'running' : 'connected');
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
        }
      }

      if (currentStatus() === 'reconnecting') {
        setError('Lost connection to the band.');
        setStatusBoth('error');
      }
    });

    // show n/a when the band stops sending (e.g. taken off the wrist)
    const staleTimer = setInterval(() => {
      if (Date.now() - lastSampleAtRef.current > STALE_MS) {
        setBpm(null);
        setZone(null);
      }
    }, 1000);

    return () => {
      offBpm();
      offBatt();
      offDc();
      clearInterval(staleTimer);
      clearFlushTimer();
      client.disconnect().catch(() => {});
    };
  }, [client]);

  // ---- actions ----
  const connect = useCallback(
    async (id: string) => {
      setError(null);
      setStatusBoth('connecting');
      bandIdRef.current = id;
      setBandId(id);
      try {
        await client.connect(id);
        setStatusBoth('connected');
      } catch (e: any) {
        setError(e?.message ?? 'Could not connect to the band.');
        setStatusBoth('error');
      }
    },
    [client]
  );

  const start = useCallback(async () => {
    if (statusRef.current !== 'connected') return;
    const id = uuid();
    const startedAt = Date.now();

    try {
      await startSession({
        sessionId: id,
        bandCode: bandCodeOf(bandIdRef.current),
        startedAt,
        maxHrUsed: maxHrRef.current,
      });
    } catch (e: any) {
      if (e?.response?.status === 409) {
        setError('This band is being used by another member.');
        return; // do not start
      }
      if (e?.response?.status === 401) {
        setError('Please log in again.');
        return;
      }
      // network error: keep going offline; samples stay buffered in SQLite
    }

    // the band may have dropped while we awaited the server
    if (statusRef.current !== 'connected') return;

    sessionRef.current = { id, startedAt };
    acc.current = { activeSec: 0, zoneSec: [0, 0, 0, 0, 0], sum: 0, n: 0, max: 0, kcal: 0 };
    lastTsRef.current = null;
    setStats(EMPTY);
    setError(null);
    setStatusBoth('running');

    clearFlushTimer(); // never leave two timers running
    flushTimer.current = setInterval(() => {
      flushSamples(id).catch(() => {});
    }, FLUSH_MS);
  }, []);

  const stop = useCallback(async (): Promise<SessionSummary | null> => {
    const s = sessionRef.current;
    if (!s || statusRef.current !== 'running') return null;
    clearFlushTimer();
    setStatusBoth('connected');

    const st = snapshot();
    const summary: SessionSummary = {
      sessionId: s.id,
      bandCode: bandCodeOf(bandIdRef.current),
      startedAt: s.startedAt,
      endedAt: Date.now(),
      activeSeconds: Math.round(st.activeSec),
      avgHr: st.avgHr,
      maxHr: st.maxHr,
      calories: st.calories,
      zoneSeconds: st.zoneSec.map(Math.round) as SessionSummary['zoneSeconds'],
    };
    sessionRef.current = null;

    await flushSamples(s.id).catch(() => {});
    try {
      await finishSession(summary);
    } catch {
      /* TODO: retry later when back online */
    }
    return summary;
  }, []);

  const disconnect = useCallback(async () => {
    if (statusRef.current === 'running') await stop();
    setStatusBoth('idle'); // set first so a pending reconnect loop aborts
    await client.disconnect();
    setBpm(null);
    setZone(null);
    setBattery(null);
  }, [client, stop]);

  return { status, error, bpm, zone, battery, stats, bandId, connect, start, stop, disconnect };
}