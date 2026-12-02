// app/(app)/heart-rate/index.tsx
import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Bluetooth, Heart, X } from 'lucide-react-native';
import tw from 'twrnc';
import { useAuth } from '../../../src/contexts/AuthContext';
import { useWorkoutSession } from '../../../src/workout/useWorkoutSession';
import { Profile, mmss } from '../../../src/workout/zones';

const USE_MOCK = process.env.EXPO_PUBLIC_MOCK_BAND === '1';
const ZONE_COLORS = ['#4b5563', '#3b82a6', '#4d8a35', '#b8a02a', '#b03a3a'];

function Tile({ label, value }: { label: string; value: string | number }) {
  return (
    <View style={tw`flex-1 bg-neutral-800 rounded-xl py-3 items-center`}>
      <Text style={tw`text-neutral-400 text-sm`}>{label}</Text>
      <Text style={tw`text-white text-5xl font-medium mt-1`}>{value}</Text>
    </View>
  );
}

export default function HeartRateScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const member: any = user;
  const [bandId, setBandId] = useState('');

  const hasBodyData = Number(member?.age) > 0 && Number(member?.weight) > 0;

  // useMemo is required: the hook disconnects the band whenever this object changes identity.
  const profile = useMemo<Profile>(
    () => ({
      age: Number(member?.age) > 0 ? Number(member.age) : 30,
      weightKg: Number(member?.weight) > 0 ? Number(member.weight) : 70,
      sex: String(member?.gender ?? '').toLowerCase().startsWith('f') ? 'female' : 'male',
    }),
    [member?.age, member?.weight, member?.gender]
  );

  const w = useWorkoutSession(profile, USE_MOCK);
  const { stats } = w;

  const connected = w.status === 'connected' || w.status === 'running' || w.status === 'reconnecting';
  const busy = w.status === 'connecting' || w.status === 'reconnecting';

  const leave = () => {
    if (w.status === 'running') {
      Alert.alert('End workout?', 'Your workout will be saved and the band released.', [
        { text: 'Keep going', style: 'cancel' },
        {
          text: 'End workout',
          style: 'destructive',
          onPress: async () => {
            await w.stop();
            router.back();
          },
        },
      ]);
    } else {
      router.back();
    }
  };

  return (
    <SafeAreaView style={tw`flex-1 bg-black`}>
      {/* header */}
      <View style={tw`flex-row items-center justify-between px-3 pt-1`}>
        <Pressable onPress={leave} style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}>
          <X color="white" size={20} />
        </Pressable>
        <View style={tw`items-center`}>
          <Text style={tw`text-white font-semibold`}>Heart rate</Text>
          {w.battery !== null && <Text style={tw`text-neutral-400 text-xs`}>Band battery {w.battery}%</Text>}
        </View>
        <View style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}>
          <Bluetooth color={connected ? '#38bdf8' : '#9ca3af'} size={20} />
        </View>
      </View>

      <View style={tw`flex-1 px-2 pt-3 gap-2`}>
        {/* live BPM + zone bar */}
        <View style={tw`bg-neutral-800 rounded-xl pt-3 pb-3 px-3 items-center`}>
          <View style={tw`flex-row items-center gap-1`}>
            <Heart color="#ef4444" fill="#ef4444" size={16} />
            <Text style={tw`text-neutral-300 text-sm`}>BPM</Text>
          </View>
          <Text style={tw`text-white text-7xl font-medium`}>{w.bpm ?? 'n/a'}</Text>
          <View style={tw`flex-row gap-1 w-full mt-2`}>
            {ZONE_COLORS.map((c, i) => (
              <View
                key={c}
                style={[tw`flex-1 h-1.5 rounded-sm`, { backgroundColor: c, opacity: w.zone === i + 1 ? 1 : 0.35 }]}
              />
            ))}
          </View>
        </View>

        <View style={tw`bg-neutral-800 rounded-xl py-3 items-center`}>
          <Text style={tw`text-neutral-400 text-sm`}>Active duration</Text>
          <Text style={tw`text-white text-7xl font-medium`}>{mmss(stats.activeSec)}</Text>
        </View>

        <View style={tw`flex-row gap-2`}>
          <Tile label="Time in zone 1" value={mmss(stats.zoneSec[0])} />
          <Tile label="Time in zone 2" value={mmss(stats.zoneSec[1])} />
        </View>
        <View style={tw`flex-row gap-2`}>
          <Tile label="Time in zone 3" value={mmss(stats.zoneSec[2])} />
          <Tile label="Time in zone 4" value={mmss(stats.zoneSec[3])} />
        </View>
        <View style={tw`flex-row gap-2`}>
          <Tile label="Time in zone 5" value={mmss(stats.zoneSec[4])} />
          <Tile label="Calories" value={stats.calories} />
        </View>
        <View style={tw`flex-row gap-2`}>
          <Tile label="Avg heart rate" value={stats.avgHr} />
          <Tile label="Max heart rate" value={stats.maxHr} />
        </View>
      </View>

      {/* bottom controls */}
      <View style={tw`px-4 pb-4 pt-2 items-center gap-2`}>
        {!hasBodyData && (
          <Text style={tw`text-amber-400 text-center text-xs`}>
            Add your age and weight in your profile for accurate zones and calories.
          </Text>
        )}
        {w.error && <Text style={tw`text-red-400 text-center`}>{w.error}</Text>}
        {w.status === 'reconnecting' && <Text style={tw`text-amber-400`}>Reconnecting to band…</Text>}

        {!connected ? (
          <View style={tw`w-full flex-row gap-2 items-center`}>
            <TextInput
              value={bandId}
              onChangeText={setBandId}
              placeholder="Band ID (on the back)"
              placeholderTextColor="#6b7280"
              autoCapitalize="characters"
              autoCorrect={false}
              style={tw`flex-1 bg-neutral-800 text-white rounded-xl px-4 py-3`}
            />
            <Pressable
              disabled={busy || !bandId.trim()}
              onPress={() => w.connect(bandId)}
              style={tw`bg-sky-300 rounded-full px-6 py-3 ${busy || !bandId.trim() ? 'opacity-50' : ''}`}
            >
              {busy ? <ActivityIndicator color="black" /> : <Text style={tw`text-black font-semibold`}>Connect</Text>}
            </Pressable>
          </View>
        ) : (
          <View style={tw`flex-row items-center gap-4`}>
            <Pressable onPress={w.disconnect} style={tw`bg-neutral-800 rounded-full px-5 py-4`}>
              <Text style={tw`text-white`}>Disconnect</Text>
            </Pressable>
            {w.status === 'running' ? (
              <Pressable onPress={() => w.stop()} style={tw`bg-red-500 rounded-full px-10 py-5`}>
                <Text style={tw`text-white text-lg font-semibold`}>Stop</Text>
              </Pressable>
            ) : (
              <Pressable disabled={busy} onPress={w.start} style={tw`bg-sky-300 rounded-full px-10 py-5`}>
                <Text style={tw`text-black text-lg font-semibold`}>Start</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}