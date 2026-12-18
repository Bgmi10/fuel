// app/(app)/heart-rate/index.tsx
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Bluetooth, Heart, History, Keyboard, Play, ScanLine, Square, Unplug, X } from 'lucide-react-native';
import tw from 'twrnc';
import { useAuth } from '../../../src/contexts/AuthContext';
import { mmss } from '../../../src/workout/zones';
import { useWorkout } from '../../../src/workout/WorkoutSessionProvider';
import BandIdScanner from './BandIdScanner';

const ZONE_COLORS = ['#4b5563', '#3b82a6', '#4d8a35', '#b8a02a', '#b03a3a'];

function Tile({
  label,
  value,
  dotColor,
}: {
  label: string;
  value: string | number;
  dotColor?: string;
}) {
  return (
    <View
      style={tw`flex-1 bg-neutral-900 border border-neutral-800 rounded-xl py-4 px-2 items-center`}
    >
      <View style={tw`flex-row items-center`}>
        {dotColor && (
          <View
            style={[
              { width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor },
              tw`mr-2`,
            ]}
          />
        )}
        <Text style={tw`text-neutral-400 text-sm`}>{label}</Text>
      </View>
      <Text style={tw`text-white text-3xl font-bold mt-2`}>{value}</Text>
    </View>
  );
}

export default function HeartRateScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const member: any = user;

  // Shared session owned by WorkoutSessionProvider (mounted in AppLayout).
  // Leaving this screen does NOT disconnect the band.
  const w = useWorkout();
  const { stats } = w;

  const [bandId, setBandId] = useState<string>(w.bandId || '');
  const [inputMode, setInputMode] = useState<'choose' | 'manual'>(w.bandId ? 'manual' : 'choose');
  const [scanning, setScanning] = useState(false);

  // Scanned number goes straight into the input; user taps Connect.
  const handleDetected = (id: string) => {
    setBandId(id);
    setInputMode('manual');
    setScanning(false);
  };

  const hasBodyData = Number(member?.age) > 0 && Number(member?.weight) > 0;

  const connected =
    w.status === 'connected' || w.status === 'running' || w.status === 'reconnecting';
  const busy = w.status === 'connecting' || w.status === 'reconnecting';
  const connectDisabled = busy || !bandId?.trim();

  const leave = () => {
    if (w.status === 'running') {
      Alert.alert('End workout?', 'Your workout will be saved and the band released.', [
        { text: 'Keep going', style: 'cancel' },
        {
          text: 'End workout',
          style: 'destructive',
          onPress: async () => {
            await w.disconnect(); // stops the workout (saves it) and releases the band
            router.back();
          },
        },
      ]);
    } else {
      // Not running: just close the screen. The band stays connected in the provider.
      router.back();
    }
  };

  // Opening history mid-workout is safe: the session lives in the provider.
  const openHistory = () => router.push('/heart-rate/history');

  return (
    <SafeAreaView style={tw`flex-1 bg-black`}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 18, paddingBottom: 40 }}
      >
        {/* ───────── Live card (same style as ProfileHeader) ───────── */}
        <View style={tw`bg-neutral-950 border border-neutral-900 rounded-3xl p-6 mb-6`}>
          {/* top row */}
          <View style={tw`flex-row items-center justify-between`}>
            <TouchableOpacity
              onPress={leave}
              activeOpacity={0.8}
              style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}
            >
              <X color="white" size={20} />
            </TouchableOpacity>

            <View style={tw`items-center`}>
              <Text style={tw`text-white text-xl font-bold`}>Heart Rate</Text>
              {w.battery !== null && (
                <Text style={tw`text-neutral-400 text-xs mt-1`}>
                  Band battery {w.battery}%
                </Text>
              )}
            </View>

            <View
              style={tw`w-11 h-11 rounded-full bg-neutral-800 items-center justify-center`}
            >
              <Bluetooth color={connected ? '#a3e635' : '#9ca3af'} size={20} />
            </View>
          </View>

          {/* status badges */}
          <View style={tw`flex-row justify-center mt-4`}>
            <View
              style={tw`${connected ? 'bg-lime-400' : 'bg-neutral-800'} px-3 py-1 rounded-full`}
            >
              <Text
                style={tw`${connected ? 'text-black font-semibold' : 'text-neutral-300'}`}
              >
                {w.status === 'running'
                  ? 'Workout Running'
                  : w.status === 'reconnecting'
                  ? 'Reconnecting'
                  : w.status === 'connecting'
                  ? 'Connecting'
                  : connected
                  ? 'Band Connected'
                  : 'Not Connected'}
              </Text>
            </View>

            {w.zone ? (
              <View
                style={[
                  tw`ml-2 px-3 py-1 rounded-full`,
                  { backgroundColor: ZONE_COLORS[w.zone - 1] },
                ]}
              >
                <Text style={tw`text-white font-semibold`}>Zone {w.zone}</Text>
              </View>
            ) : null}
          </View>

          {/* BPM */}
          <View style={tw`items-center mt-6`}>
            <View style={tw`flex-row items-center`}>
              <Heart color="#ef4444" fill="#ef4444" size={16} />
              <Text style={tw`text-neutral-400 ml-2`}>BPM</Text>
            </View>
            <Text style={tw`text-white text-7xl font-bold mt-1`}>{w.bpm ?? 'n/a'}</Text>

            {/* zone bar */}
            <View style={tw`flex-row w-full mt-4`}>
              {ZONE_COLORS.map((c, i) => (
                <View
                  key={c}
                  style={[
                    tw`flex-1 h-2 rounded-full ${i > 0 ? 'ml-1' : ''}`,
                    { backgroundColor: c, opacity: w.zone === i + 1 ? 1 : 0.35 },
                  ]}
                />
              ))}
            </View>
          </View>

          {/* messages */}
          {!hasBodyData && (
            <View style={tw`mt-6 bg-amber-900 border border-amber-700 rounded-xl p-4`}>
              <Text style={tw`text-amber-300 text-sm`}>
                Add your age and weight in your profile for accurate zones and calories.
              </Text>
            </View>
          )}

          {!!w.error && (
            <View style={tw`mt-6 bg-red-900 border border-red-700 rounded-xl p-4`}>
              <Text style={tw`text-red-300`}>{w.error}</Text>
            </View>
          )}

          {w.status === 'reconnecting' && (
            <View style={tw`mt-6 bg-amber-900 border border-amber-700 rounded-xl p-4`}>
              <Text style={tw`text-amber-300 font-medium`}>Reconnecting to band…</Text>
            </View>
          )}

          {/* controls */}
          {!connected ? (
            <View style={tw`mt-6`}>
              <Text style={tw`text-neutral-400 mb-2`}>Band ID</Text>

              {inputMode === 'choose' ? (
                <View style={tw`flex-row`}>
                  <TouchableOpacity
                    onPress={() => setScanning(true)}
                    activeOpacity={0.9}
                    style={tw`flex-1 mr-2 bg-lime-400 rounded-2xl py-4 items-center`}
                  >
                    <ScanLine color="#000" size={24} />
                    <Text style={tw`text-black font-bold mt-2`}>Scan number</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setInputMode('manual')}
                    activeOpacity={0.8}
                    style={tw`flex-1 ml-2 bg-neutral-900 border border-neutral-800 rounded-2xl py-4 items-center`}
                  >
                    <Keyboard color="white" size={24} />
                    <Text style={tw`text-white font-bold mt-2`}>Enter manually</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View>
                  <View
                    style={tw`flex-row items-center bg-neutral-900 border border-neutral-800 rounded-xl`}
                  >
                    <TextInput
                      value={bandId}
                      onChangeText={setBandId}
                      placeholder="Band ID (on the back)"
                      placeholderTextColor="#6b7280"
                      keyboardType="number-pad"
                      autoCorrect={false}
                      style={tw`flex-1 px-4 py-3 text-white`}
                    />
                    <TouchableOpacity
                      onPress={() => setScanning(true)}
                      activeOpacity={0.7}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      style={tw`px-4 py-3`}
                    >
                      <ScanLine color="#a3e635" size={22} />
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    disabled={connectDisabled}
                    activeOpacity={0.9}
                    onPress={() => w.connect(bandId ?? '')}
                    style={tw`mt-4 bg-lime-400 h-14 rounded-2xl justify-center items-center flex-row ${
                      connectDisabled ? 'opacity-50' : ''
                    }`}
                  >
                    {busy ? (
                      <ActivityIndicator color="#000" />
                    ) : (
                      <View>
                        <Bluetooth color="#000" size={18} />
                        <Text style={tw`text-black font-bold text-lg ml-2`}>Connect</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ) : (
            <View style={tw`flex-row mt-6`}>
              <TouchableOpacity
                onPress={w.disconnect}
                activeOpacity={0.8}
                style={tw`flex-1 h-14 rounded-2xl border border-neutral-700 justify-center items-center mr-2 flex-row`}
              >
                <Unplug color="white" size={18} />
                <Text style={tw`text-white ml-2 font-semibold`}>Disconnect</Text>
              </TouchableOpacity>

              {w.status === 'running' ? (
                <TouchableOpacity
                  onPress={() => w.stop()}
                  activeOpacity={0.9}
                  style={tw`flex-1 h-14 rounded-2xl bg-red-500 justify-center items-center ml-2 flex-row`}
                >
                  <Square color="white" fill="white" size={16} />
                  <Text style={tw`text-white font-bold ml-2`}>Stop</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  disabled={busy}
                  onPress={w.start}
                  activeOpacity={0.9}
                  style={tw`flex-1 h-14 rounded-2xl bg-lime-400 justify-center items-center ml-2 flex-row ${
                    busy ? 'opacity-50' : ''
                  }`}
                >
                  <Play color="#000" fill="#000" size={16} />
                  <Text style={tw`text-black font-bold ml-2`}>Start</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </View>

        {/* ───────── Workout stats card (same style as Personal Information) ───────── */}
        <View style={tw`bg-neutral-950 border border-neutral-900 rounded-3xl p-5`}>
          {/* header with History button */}
          <View style={tw`flex-row items-center justify-between mb-6`}>
            <Text style={tw`text-white text-xl font-bold`}>Workout Stats</Text>
            <TouchableOpacity
              onPress={openHistory}
              activeOpacity={0.8}
              style={tw`flex-row items-center bg-neutral-900 border border-neutral-800 rounded-full px-4 py-2`}
            >
              <History color="#a3e635" size={16} />
              <Text style={tw`text-white font-semibold ml-2`}>History</Text>
            </TouchableOpacity>
          </View>

          {/* active duration */}
          <View
            style={tw`bg-neutral-900 border border-neutral-800 rounded-xl py-4 items-center mb-3`}
          >
            <Text style={tw`text-neutral-400 text-sm`}>Active Duration</Text>
            <Text style={tw`text-white text-5xl font-bold mt-1`}>
              {mmss(stats.activeSec)}
            </Text>
          </View>

          {/* zones */}
          <Text style={tw`text-neutral-400 mt-3 mb-2`}>Time in Zone</Text>

          <View style={tw`flex-row mb-3`}>
            <View style={tw`flex-1 mr-1.5`}>
              <Tile label="Zone 1" value={mmss(stats.zoneSec[0])} dotColor={ZONE_COLORS[0]} />
            </View>
            <View style={tw`flex-1 ml-1.5`}>
              <Tile label="Zone 2" value={mmss(stats.zoneSec[1])} dotColor={ZONE_COLORS[1]} />
            </View>
          </View>

          <View style={tw`flex-row mb-3`}>
            <View style={tw`flex-1 mr-1.5`}>
              <Tile label="Zone 3" value={mmss(stats.zoneSec[2])} dotColor={ZONE_COLORS[2]} />
            </View>
            <View style={tw`flex-1 ml-1.5`}>
              <Tile label="Zone 4" value={mmss(stats.zoneSec[3])} dotColor={ZONE_COLORS[3]} />
            </View>
          </View>

          <View style={tw`flex-row mb-5`}>
            <View style={tw`flex-1 mr-1.5`}>
              <Tile label="Zone 5" value={mmss(stats.zoneSec[4])} dotColor={ZONE_COLORS[4]} />
            </View>
            <View style={tw`flex-1 ml-1.5`}>
              <Tile label="Calories" value={stats.calories} />
            </View>
          </View>

          {/* heart rate summary */}
          <Text style={tw`text-neutral-400 mb-2`}>Heart Rate</Text>

          <View style={tw`flex-row`}>
            <View style={tw`flex-1 mr-1.5`}>
              <Tile label="Average" value={stats.avgHr} />
            </View>
            <View style={tw`flex-1 ml-1.5`}>
              <Tile label="Max" value={stats.maxHr} />
            </View>
          </View>
        </View>
      </ScrollView>

      <BandIdScanner
        visible={scanning}
        onClose={() => {
          setScanning(false);
          if (inputMode === 'choose') setInputMode('manual');
        }}
        onDetected={handleDetected}
      />
    </SafeAreaView>
  );
}