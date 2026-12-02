// src/workout/zones.ts
export type Sex = 'male' | 'female';
export type Profile = { age: number; weightKg: number; sex: Sex; maxHrOverride?: number };
export type Zone = 1 | 2 | 3 | 4 | 5;

export const maxHrFor = (p: Profile) => p.maxHrOverride ?? 220 - p.age;

/** % of max HR: <60 Z1, 60-70 Z2, 70-80 Z3, 80-90 Z4, 90+ Z5 (tweak to match your gym's definition) */
export function zoneOf(bpm: number, maxHr: number): Zone {
  const p = bpm / maxHr;
  return p < 0.6 ? 1 : p < 0.7 ? 2 : p < 0.8 ? 3 : p < 0.9 ? 4 : 5;
}

/** Keytel et al. (2005). Returns kcal per minute. Valid for roughly 90-190 bpm. */
export function kcalPerMin(bpm: number, p: Profile): number {
  const kj =
    p.sex === 'male'
      ? -55.0969 + 0.6309 * bpm + 0.1988 * p.weightKg + 0.2017 * p.age
      : -20.4022 + 0.4472 * bpm - 0.1263 * p.weightKg + 0.074 * p.age;
  return Math.max(0, kj / 4.184);
}

export const mmss = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};