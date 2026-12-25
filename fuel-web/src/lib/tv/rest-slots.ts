// src/lib/tv/rest-slots.ts

/** set = 0 means the rest after the whole cycle. */
export type RestAd = { cycle: number; set: number; adId: string };

export type RestSlot = { cycle: number; set: number; seconds: number; label: string };

type RestTimers = {
  sets: number | null;
  cycles: number | null;
  restSeconds: number | null;
  restBetweenCycleSeconds: number | null;
};

/** Every rest in one session, in playing order. */
export function restSlots(t: RestTimers): RestSlot[] {
  const sets = t.sets || 1;
  const cycles = t.cycles || 1;
  const slots: RestSlot[] = [];

  for (let cycle = 1; cycle <= cycles; cycle++) {
    if (t.restSeconds) {
      for (let set = 1; set < sets; set++) {
        slots.push({ cycle, set, seconds: t.restSeconds, label: `Rest after set ${set}` });
      }
    }
    if (t.restBetweenCycleSeconds && cycle < cycles) {
      slots.push({ cycle, set: 0, seconds: t.restBetweenCycleSeconds, label: `Rest after cycle ${cycle}` });
    }
  }

  return slots;
}

export const sameRest = (a: { cycle: number; set: number }, b: { cycle: number; set: number }) =>
  a.cycle === b.cycle && a.set === b.set;

/** Drops choices for rests that no longer exist after sets or cycles change. */
export function activeRestAds(value: RestAd[], timers: RestTimers): RestAd[] {
  const slots = restSlots(timers);
  return value.filter((item) => slots.some((slot) => sameRest(slot, item)));
}