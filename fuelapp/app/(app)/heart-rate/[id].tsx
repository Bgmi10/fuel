// app/(app)/heart-rate/[id].tsx — single session detail with graph
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import tw from 'twrnc';
import { SessionDetail as HistoryDetail, getSession } from '../../../src/api/workouts';
import { fmtDayLong, fmtDuration, fmtTime, zoneSecs } from '../../../src/workout/historyFormat';
import HrChart, { ZONE_COLORS } from '../../../src/workout/HrChart';
import { mmss } from '../../../src/workout/zones';

function Tile({ label, value, unit }: { label: string; value: string | number; unit?: string }) {
  return (
    <View style={tw`flex-1 bg-neutral-800 rounded-xl py-3 items-center`}>
      <Text style={tw`text-neutral-400 text-xs`}>{label}</Text>
      <Text style={tw`text-white text-3xl font-medium mt-1`}>
        {value}
        {unit ? <Text style={tw`text-neutral-400 text-sm`}> {unit}</Text> : null}
      </Text>
    </View>
  );
}

export default function SessionDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const [s, setS] = useState<HistoryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getSession(String(id))
      .then((d) => alive && setS(d))
      .catch(() => alive && setError('Could not load this workout.'));
    return () => { alive = false; };
  }, [id]);

  const zones = s ? zoneSecs(s) : [];
  const zTotal = zones.reduce((a, b) => a + b, 0) || 1;

  return (
    <SafeAreaView style={tw`flex-1 bg-black`}>
      <View style={tw`flex-row items-center px-3 pt-1 pb-2`}>
        <Pressable onPress={() => router.back()} style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}>
          <ChevronLeft color="white" size={22} />
        </Pressable>
        <View style={tw`ml-3`}>
          <Text style={tw`text-white font-semibold text-lg`}>Workout</Text>
          {s && <Text style={tw`text-neutral-400 text-xs`}>{fmtDayLong(s.dateKey)} · {fmtTime(s.startedAt)}{s.endedAt ? ` – ${fmtTime(s.endedAt)}` : ''}</Text>}
        </View>
      </View>

      {!s ? (
        <View style={tw`flex-1 items-center justify-center`}>
          {error ? <Text style={tw`text-red-400`}>{error}</Text> : <ActivityIndicator color="white" />}
        </View>
      ) : (
        <ScrollView contentContainerStyle={tw`px-3 pb-10 gap-2`}>
          {/* headline */}
          <View style={tw`bg-neutral-800 rounded-2xl p-4 items-center`}>
            <Text style={tw`text-neutral-400 text-sm`}>Active duration</Text>
            <Text style={tw`text-white text-6xl font-medium`}>{fmtDuration(s.activeSeconds)}</Text>
          </View>

          {/* graph */}
          <View style={tw`bg-neutral-800 rounded-2xl py-3`}>
            <Text style={tw`text-white font-semibold px-4 mb-1`}>Heart rate</Text>
            <HrChart samples={s.samples} startedAt={s.startedAt} maxHrUsed={s.maxHrUsed} />
          </View>

          <View style={tw`flex-row gap-2`}>
            <Tile label="Avg heart rate" value={s.avgHr} unit="bpm" />
            <Tile label="Max heart rate" value={s.maxHr} unit="bpm" />
          </View>
          <View style={tw`flex-row gap-2`}>
            <Tile label="Calories" value={s.calories} unit="kcal" />
            <Tile label="Max HR used for zones" value={s.maxHrUsed ?? '–'} unit={s.maxHrUsed ? 'bpm' : undefined} />
          </View>

          {/* zones */}
          <View style={tw`bg-neutral-800 rounded-2xl p-4`}>
            <Text style={tw`text-white font-semibold mb-3`}>Time in zones</Text>
            {zones.map((sec, i) => {
              const pct = Math.round((sec / zTotal) * 100);
              return (
                <View key={i} style={tw`flex-row items-center mb-2`}>
                  <Text style={tw`text-neutral-300 w-14 text-xs`}>Zone {i + 1}</Text>
                  <View style={tw`flex-1 h-3 rounded-full bg-neutral-700 overflow-hidden`}>
                    <View style={{ width: `${pct}%`, height: '100%', backgroundColor: ZONE_COLORS[i] }} />
                  </View>
                  <Text style={tw`text-white text-xs w-12 text-right`}>{mmss(sec)}</Text>
                  <Text style={tw`text-neutral-400 text-xs w-10 text-right`}>{pct}%</Text>
                </View>
              );
            })}
          </View>

          {/* raw session info (all DB fields) */}
          <View style={tw`bg-neutral-800 rounded-2xl p-4`}>
            <Text style={tw`text-white font-semibold mb-2`}>Session details</Text>
            {[
              ['Band', s.bandCode],
              ['Date', s.dateKey],
              ['Started', fmtTime(s.startedAt)],
              ['Ended', s.endedAt ? fmtTime(s.endedAt) : '–'],
              ['Samples recorded', s.samples.length],
            ].map(([k, v]) => (
              <View key={String(k)} style={tw`flex-row justify-between py-1.5 border-b border-neutral-700`}>
                <Text style={tw`text-neutral-400 text-sm`}>{k}</Text>
                <Text style={tw`text-white text-sm`}>{String(v)}</Text>
              </View>
            ))}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}