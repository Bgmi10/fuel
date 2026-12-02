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

export const getSessions = (): Promise<HistorySession[]> =>
  api.get('/api/workouts/sessions').then((r) => r.data);

export const getSession = (id: string): Promise<SessionDetail> =>
  api.get(`/api/workouts/sessions/${id}`).then((r) => r.data);