// src/api/workouts.ts
// Talks to the Next.js API (/api/workouts/...), which authenticates with getMemberSession().
//
// AUTH: sends the stored login token as a Bearer header AND sends cookies (withCredentials),
// so it works whichever one getMemberSession() reads. If your AuthContext already exports an
// axios instance, delete the `api` block below and import yours instead.

import axios from 'axios';
import * as SecureStore from 'expo-secure-store';
import { BASE_URL } from '../constants/config';

const TOKEN_KEY = 'token'; // <- must match the key your login code saves in SecureStore

const api = axios.create({ baseURL: BASE_URL, timeout: 15000, withCredentials: true });

api.interceptors.request.use(async (cfg) => {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
});

export type ZoneSeconds = [number, number, number, number, number];

export type SessionSummary = {
  sessionId: string;
  bandCode: string;
  startedAt: number;
  endedAt: number;
  activeSeconds: number;
  avgHr: number;
  maxHr: number;
  calories: number;
  zoneSeconds: ZoneSeconds;
};

export type HistorySession = {
  id: string;
  bandCode: string;
  dateKey: string;
  startedAt: string;
  endedAt: string | null;
  activeSeconds: number;
  avgHr: number;
  maxHr: number;
  maxHrUsed: number | null; // ADDED: needed for the zone bands on the graph
  calories: number;
  z1Sec: number;
  z2Sec: number;
  z3Sec: number;
  z4Sec: number;
  z5Sec: number;
};

export type SessionDetail = HistorySession & { samples: { ts: string; bpm: number }[] };

/** Throws on failure. A 409 means the band is being used by someone else. */
export const startSession = (s: {
  sessionId: string;
  bandCode: string;
  startedAt: number;
  maxHrUsed?: number;
}) => api.post('/api/workouts/sessions', s);

export const uploadSamples = (sessionId: string, samples: { ts: number; bpm: number }[]) =>
  api.post(`/api/workouts/sessions/${sessionId}/samples`, { samples });

export const finishSession = (s: SessionSummary) =>
  api.post(`/api/workouts/sessions/${s.sessionId}/finish`, s);

/** History list. dateKey = one day ("YYYY-MM-DD"), before = ISO startedAt cursor for the next page. */
export const getSessions = (
  params: { dateKey?: string | null; before?: string | null; take?: number } = {}
): Promise<HistorySession[]> =>
  api
    .get('/api/workouts/sessions', {
      params: {
        ...(params.dateKey ? { dateKey: params.dateKey } : {}),
        ...(params.before ? { before: params.before } : {}),
        take: params.take ?? 30,
      },
    })
    .then((r) => r.data);

/** Days ("YYYY-MM-DD") that have at least one finished session. */
export const getSessionDateKeys = (): Promise<string[]> =>
  api.get('/api/workouts/sessions', { params: { dateKeys: 1 } }).then((r) => r.data);

export const getSession = (id: string): Promise<SessionDetail> =>
  api.get(`/api/workouts/sessions/${id}`).then((r) => r.data);