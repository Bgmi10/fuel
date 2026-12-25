// src/components/tv/rest-ads.tsx
import type { AdOption } from "@/src/components/tv/idle-timeline";
import { restSlots, sameRest, type RestAd } from "@/src/lib/tv/rest-slots";

type Props = {
  timers: {
    sets: string;
    cycles: string;
    restSeconds: string;
    restBetweenCycleSeconds: string;
  };
  ads: AdOption[];
  value: RestAd[];
  onChange: (value: RestAd[]) => void;
  scale: number;
  onScaleChange: (scale: number) => void;
};

const selectClass =
  "w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white outline-none focus:border-lime-400";

export function RestAds({ timers, ads, value, onChange, scale, onScaleChange }: Props) {
  const slots = restSlots({
    sets: Number(timers.sets) || 1,
    cycles: Number(timers.cycles) || 1,
    restSeconds: Number(timers.restSeconds) || 0,
    restBetweenCycleSeconds: Number(timers.restBetweenCycleSeconds) || 0,
  });

  if (slots.length === 0) {
    return (
      <p className="text-xs text-amber-400">
        No rest phases yet. Set Rest with at least 2 sets, or Rest Between Cycle with at least 2 cycles.
      </p>
    );
  }

  const cycles = [...new Set(slots.map((slot) => slot.cycle))];
  const chosen = slots.filter((slot) => value.some((item) => sameRest(item, slot))).length;

  const choose = (cycle: number, set: number, adId: string) => {
    const others = value.filter((item) => !sameRest(item, { cycle, set }));
    onChange(adId ? [...others, { cycle, set, adId }] : others);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-400">
          L-shape ads: {chosen} of {slots.length} rests have one
        </p>
        <div className="flex items-center gap-3">
          <select
            value=""
            aria-label="Use one ad for all rests"
            onChange={(event) =>
              onChange(slots.map(({ cycle, set }) => ({ cycle, set, adId: event.target.value })))
            }
            className={`${selectClass} !w-44`}
          >
            <option value="" disabled>Use one ad for all</option>
            {ads.map((ad) => (
              <option key={ad.id} value={ad.id}>{ad.name}</option>
            ))}
          </select>
          <button type="button" onClick={() => onChange([])} className="text-xs text-zinc-500 hover:text-white">
            Clear all
          </button>
        </div>
      </div>

      <div className="max-h-80 space-y-4 overflow-y-auto pr-1">
        {cycles.map((cycle) => (
          <div key={cycle} className="space-y-2">
            <h4 className="text-xs font-semibold text-zinc-300">Cycle {cycle}</h4>
            {slots
              .filter((slot) => slot.cycle === cycle)
              .map((slot) => {
                const adId = value.find((item) => sameRest(item, slot))?.adId ?? "";
                const ad = ads.find((item) => item.id === adId);

                return (
                  <div key={slot.set} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_64px] items-center gap-2">
                    <span className="text-xs text-zinc-500">
                      {slot.label} ({slot.seconds}s)
                    </span>
                    <select
                      value={adId}
                      aria-label={`Ad for cycle ${cycle}, ${slot.label}`}
                      onChange={(event) => choose(slot.cycle, slot.set, event.target.value)}
                      className={selectClass}
                    >
                      <option value="">No ad</option>
                      {ads.map((item) => (
                        <option key={item.id} value={item.id}>{item.name}</option>
                      ))}
                    </select>
                    <div className="aspect-video overflow-hidden rounded border border-zinc-800 bg-black">
                      {ad && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={ad.mediaUrl} alt="" className="h-full w-full object-contain" />
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        ))}
      </div>

      <label className="block text-xs text-zinc-400">
        Workout video size during ads ({scale}%)
        <input
          type="range"
          min={50}
          max={90}
          value={scale}
          onChange={(event) => onScaleChange(Number(event.target.value))}
          className="mt-1 w-full accent-lime-400"
        />
      </label>
    </div>
  );
}