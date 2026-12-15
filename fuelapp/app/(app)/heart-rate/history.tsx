// app/(app)/heart-rate/history.tsx
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { ChevronLeft, ChevronRight, Flame, Heart, Timer } from 'lucide-react-native';
import tw from 'twrnc';
import { HistorySession, getSessionDateKeys, getSessions } from '../../../src/api/workouts';
import { fmtDayLong, fmtDuration, fmtTime, zoneSecs } from '../../../src/workout/historyFormat';
import { ZONE_COLORS } from '../../../src/workout/HrChart';

const PAGE = 30;
const TZ = 'Asia/Kolkata';
const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T12:00:00+05:30`);
  d.setDate(d.getDate() + n);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
};

function ZoneBar({ secs }: { secs: number[] }) {
  const total = secs.reduce((a, b) => a + b, 0) || 1;
  return (
    <View style={tw`flex-row h-1.5 rounded-full overflow-hidden mt-3 bg-neutral-700`}>
      {secs.map((s, i) => (s > 0 ? <View key={i} style={{ flex: s / total, backgroundColor: ZONE_COLORS[i] }} /> : null))}
    </View>
  );
}

function Stat({ icon, value, label }: { icon: React.ReactNode; value: string | number; label: string }) {
  return (
    <View style={tw`flex-1`}>
      <View style={tw`flex-row items-center gap-1`}>
        {icon}
        <Text style={tw`text-white text-lg font-semibold`}>{value}</Text>
      </View>
      <Text style={tw`text-neutral-400 text-xs mt-0.5`}>{label}</Text>
    </View>
  );
}

function SessionCard({ s, onPress }: { s: HistorySession; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={tw`bg-neutral-800 rounded-2xl p-4 mb-3`}>
      <View style={tw`flex-row items-center justify-between`}>
        <View style={tw`flex-row items-center gap-2`}>
          <View style={tw`w-9 h-9 rounded-full bg-red-500/20 items-center justify-center`}>
            <Heart color="#ef4444" fill="#ef4444" size={16} />
          </View>
          <View>
            <Text style={tw`text-white font-semibold`}>Workout · {fmtTime(s.startedAt)}</Text>
            <Text style={tw`text-neutral-500 text-xs`}>Band {s.bandCode}</Text>
          </View>
        </View>
        <ChevronRight color="#6b7280" size={18} />
      </View>

      <View style={tw`flex-row mt-4`}>
        <Stat icon={<Timer color="#9ca3af" size={14} />} value={fmtDuration(s.activeSeconds)} label="Active time" />
        <Stat icon={<Flame color="#fb923c" size={14} />} value={s.calories} label="Calories" />
        <Stat icon={null} value={s.avgHr} label="Avg bpm" />
        <Stat icon={null} value={s.maxHr} label="Max bpm" />
      </View>
      <ZoneBar secs={zoneSecs(s)} />
    </Pressable>
  );
}

export default function HeartRateHistory() {
  const router = useRouter();
  const [dateKeys, setDateKeys] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null); // null = all dates
  const [items, setItems] = useState<HistorySession[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0); // ignore stale responses when the filter changes quickly

  const load = useCallback(async (dateKey: string | null) => {
    const id = ++reqId.current;
    setError(null);
    try {
      const [rows, keys] = await Promise.all([getSessions({ dateKey, take: PAGE }), getSessionDateKeys()]);
      if (id !== reqId.current) return;
      setItems(rows);
      setMore(rows.length === PAGE && !dateKey);
      setDateKeys(keys);
    } catch (e) {
      if (id === reqId.current) setError('Could not load your workouts. Pull down to retry.');
    } finally {
      if (id === reqId.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  useEffect(() => { setLoading(true); load(selected); }, [selected, load]);

  const loadMore = async () => {
    if (loadingMore || !more || selected || !items.length) return;
    setLoadingMore(true);
    try {
      const rows = await getSessions({ before: items[items.length - 1].startedAt, take: PAGE });
      setItems((prev) => [...prev, ...rows]);
      setMore(rows.length === PAGE);
    } catch {
      /* keep current list; user can scroll again */
    } finally {
      setLoadingMore(false);
    }
  };

  // last 30 days strip, newest on the right
  const strip = useMemo(() => {
    const t = todayKey();
    return Array.from({ length: 30 }, (_, i) => addDays(t, i - 29));
  }, []);
  const hasSession = useMemo(() => new Set(dateKeys), [dateKeys]);
  const stripRef = useRef<ScrollView>(null);

  // group by day for section headers
  const rows = useMemo(() => {
    const out: ({ type: 'h'; key: string } | { type: 's'; s: HistorySession })[] = [];
    let last = '';
    for (const s of items) {
      if (s.dateKey !== last) { out.push({ type: 'h', key: s.dateKey }); last = s.dateKey; }
      out.push({ type: 's', s });
    }
    return out;
  }, [items]);

  const totals = useMemo(() => ({
    sessions: items.length,
    sec: items.reduce((a, s) => a + s.activeSeconds, 0),
    cal: items.reduce((a, s) => a + s.calories, 0),
  }), [items]);

  return (
    <SafeAreaView style={tw`flex-1 bg-black`}>
      <View style={tw`flex-row items-center px-3 pt-1 pb-2`}>
        <Pressable onPress={() => router.back()} style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}>
          <ChevronLeft color="white" size={22} />
        </Pressable>
        <Text style={tw`text-white font-semibold text-lg ml-3`}>Workout history</Text>
      </View>

      {/* date filter strip */}
      <View style={tw`pb-2`}>
        <ScrollView
          ref={stripRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={tw`px-3 gap-2`}
          onContentSizeChange={() => stripRef.current?.scrollToEnd({ animated: false })}
        >
          <Pressable
            onPress={() => setSelected(null)}
            style={tw`px-4 h-16 rounded-xl items-center justify-center ${selected === null ? 'bg-sky-300' : 'bg-neutral-800'}`}
          >
            <Text style={tw`${selected === null ? 'text-black' : 'text-white'} font-semibold`}>All</Text>
          </Pressable>
          {strip.map((k) => {
            const on = selected === k;
            const d = new Date(`${k}T12:00:00+05:30`);
            return (
              <Pressable
                key={k}
                onPress={() => setSelected(on ? null : k)}
                style={tw`w-12 h-16 rounded-xl items-center justify-center ${on ? 'bg-sky-300' : 'bg-neutral-800'}`}
              >
                <Text style={tw`${on ? 'text-black' : 'text-neutral-400'} text-[10px]`}>
                  {d.toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short' }).toUpperCase()}
                </Text>
                <Text style={tw`${on ? 'text-black' : 'text-white'} text-lg font-semibold`}>
                  {d.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric' })}
                </Text>
                <View style={tw`w-1.5 h-1.5 rounded-full ${hasSession.has(k) ? (on ? 'bg-black' : 'bg-red-400') : 'bg-transparent'}`} />
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* summary of what's loaded */}
      {!loading && items.length > 0 && (
        <View style={tw`flex-row mx-3 mb-2 bg-neutral-900 rounded-xl py-3`}>
          {[
            [totals.sessions, 'Workouts'],
            [fmtDuration(totals.sec), 'Active time'],
            [totals.cal, 'Calories'],
          ].map(([v, l]) => (
            <View key={String(l)} style={tw`flex-1 items-center`}>
              <Text style={tw`text-white text-xl font-semibold`}>{v}</Text>
              <Text style={tw`text-neutral-400 text-xs`}>{l}</Text>
            </View>
          ))}
        </View>
      )}

      {loading ? (
        <View style={tw`flex-1 items-center justify-center`}><ActivityIndicator color="white" /></View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => (r.type === 'h' ? `h-${r.key}` : r.s.id)}
          contentContainerStyle={tw`px-3 pb-8 flex-grow`}
          refreshControl={
            <RefreshControl refreshing={refreshing} tintColor="white" onRefresh={() => { setRefreshing(true); load(selected); }} />
          }
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          ListEmptyComponent={
            <View style={tw`flex-1 items-center justify-center pt-24`}>
              <Heart color="#4b5563" size={40} />
              <Text style={tw`text-neutral-400 mt-3 text-center`}>
                {error ?? (selected ? 'No workouts on this day.' : 'No workouts yet. Finish one and it will show up here.')}
              </Text>
            </View>
          }
          ListFooterComponent={loadingMore ? <ActivityIndicator color="white" style={tw`my-4`} /> : null}
          renderItem={({ item }) =>
            item.type === 'h' ? (
              <Text style={tw`text-neutral-400 text-xs font-semibold uppercase mt-3 mb-2`}>{fmtDayLong(item.key)}</Text>
            ) : (
              <SessionCard s={item.s} onPress={() => router.push(`/heart-rate/${item.s.id}`)} />
            )
          }
        />
      )}
    </SafeAreaView>
  );
}