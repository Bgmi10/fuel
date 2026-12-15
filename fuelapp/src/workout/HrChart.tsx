// src/workout/HrChart.tsx
// Strava-style HR graph: zone-coloured bands, gradient area under the line,
// touch/drag to scrub (shows bpm + elapsed time).
import { useMemo, useState } from 'react';
import { LayoutChangeEvent, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Stop, Path, Rect, Line, Circle, Text as SvgText } from 'react-native-svg';
import tw from 'twrnc';

type HrSample = { ts: string; bpm: number };

export const ZONE_COLORS = ['#4b5563', '#3b82a6', '#4d8a35', '#b8a02a', '#b03a3a'];
// Assumes the standard 50/60/70/80/90 % of max HR zone edges. Align with src/workout/zones.ts if yours differ.
const ZONE_EDGES = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];

const H = 220;
const PAD = { l: 34, r: 8, t: 10, b: 22 };
const MAX_POINTS = 160;

const clock = (sec: number) => {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};

export default function HrChart({
  samples,
  startedAt,
  maxHrUsed,
}: {
  samples: HrSample[];
  startedAt: string;
  maxHrUsed: number | null;
}) {
  const [w, setW] = useState(0);
  const [touchX, setTouchX] = useState<number | null>(null);

  const pts = useMemo(() => {
    const t0 = new Date(startedAt).getTime();
    const all = samples.map((s) => ({ t: (new Date(s.ts).getTime() - t0) / 1000, bpm: s.bpm }));
    if (all.length <= MAX_POINTS) return all;
    const step = all.length / MAX_POINTS;
    return Array.from({ length: MAX_POINTS }, (_, i) => all[Math.floor(i * step)]);
  }, [samples, startedAt]);

  if (pts.length < 2) {
    return (
      <View style={tw`h-40 items-center justify-center`}>
        <Text style={tw`text-neutral-500`}>Not enough data for a graph</Text>
      </View>
    );
  }

  const tMax = pts[pts.length - 1].t || 1;
  const bpms = pts.map((p) => p.bpm);
  let yMin = Math.min(...bpms) - 10;
  let yMax = Math.max(...bpms) + 10;
  if (maxHrUsed) yMax = Math.max(yMax, Math.min(maxHrUsed, yMax + 20));
  yMin = Math.max(30, yMin);

  const cw = Math.max(w - PAD.l - PAD.r, 1);
  const ch = H - PAD.t - PAD.b;
  const x = (t: number) => PAD.l + (t / tMax) * cw;
  const y = (b: number) => PAD.t + (1 - (b - yMin) / (yMax - yMin)) * ch;

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.bpm).toFixed(1)}`).join(' ');
  const area = `${line} L${x(tMax).toFixed(1)},${PAD.t + ch} L${PAD.l},${PAD.t + ch} Z`;

  // zone bands clipped to visible range
  const bands = maxHrUsed
    ? ZONE_COLORS.map((c, i) => {
        const lo = ZONE_EDGES[i] * maxHrUsed;
        const hi = ZONE_EDGES[i + 1] * maxHrUsed;
        const top = Math.max(y(Math.min(hi, yMax)), PAD.t);
        const bot = Math.min(y(Math.max(lo, yMin)), PAD.t + ch);
        return hi < yMin || lo > yMax ? null : { c, top, h: bot - top, key: c + i };
      }).filter(Boolean) as { c: string; top: number; h: number; key: string }[]
    : [];

  const gridVals = [0, 1, 2, 3].map((i) => Math.round(yMin + ((yMax - yMin) * i) / 3));
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * tMax);

  // scrub
  let sel: { t: number; bpm: number } | null = null;
  if (touchX !== null) {
    const t = Math.min(Math.max(((touchX - PAD.l) / cw) * tMax, 0), tMax);
    sel = pts.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  }
  const onTouch = (e: any) => setTouchX(e.nativeEvent.locationX);

  return (
    <View onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
      <View style={tw`h-6 flex-row items-center justify-between px-2`}>
        {sel ? (
          <Text style={tw`text-white font-semibold`}>
            {sel.bpm} <Text style={tw`text-neutral-400 font-normal text-xs`}>bpm at {clock(sel.t)}</Text>
          </Text>
        ) : (
          <Text style={tw`text-neutral-500 text-xs`}>Touch the graph to inspect</Text>
        )}
      </View>

      <View
        onTouchStart={onTouch}
        onTouchMove={onTouch}
        onTouchEnd={() => setTouchX(null)}
        onTouchCancel={() => setTouchX(null)}
      >
        {w > 0 && (
          <Svg width={w} height={H}>
            <Defs>
              <LinearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor="#ffffff" stopOpacity="0.28" />
                <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
              </LinearGradient>
            </Defs>

            {bands.map((b) => (
              <Rect key={b.key} x={PAD.l} y={b.top} width={cw} height={b.h} fill={b.c} opacity={0.22} />
            ))}

            {gridVals.map((v) => (
              <Line key={v} x1={PAD.l} x2={PAD.l + cw} y1={y(v)} y2={y(v)} stroke="#374151" strokeWidth={0.5} strokeDasharray="3,4" />
            ))}
            {gridVals.map((v) => (
              <SvgText key={`l${v}`} x={PAD.l - 6} y={y(v) + 4} fill="#9ca3af" fontSize={10} textAnchor="end">
                {v}
              </SvgText>
            ))}
            {xTicks.map((t) => (
              <SvgText key={`x${t}`} x={x(t)} y={H - 6} fill="#9ca3af" fontSize={10} textAnchor={t === 0 ? 'start' : t === tMax ? 'end' : 'middle'}>
                {clock(t)}
              </SvgText>
            ))}

            <Path d={area} fill="url(#fill)" />
            <Path d={line} stroke="#f87171" strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />

            {sel && (
              <View>
                <Line x1={x(sel.t)} x2={x(sel.t)} y1={PAD.t} y2={PAD.t + ch} stroke="#e5e7eb" strokeWidth={1} />
                <Circle cx={x(sel.t)} cy={y(sel.bpm)} r={5} fill="#f87171" stroke="white" strokeWidth={2} />
              </View>
            )}
          </Svg>
        )}
      </View>
    </View>
  );
}