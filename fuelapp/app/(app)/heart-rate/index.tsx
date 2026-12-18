// app/(app)/heart-rate/index.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Bluetooth, Flashlight, FlashlightOff, Heart, Keyboard, ScanLine, X } from 'lucide-react-native';
import tw from 'twrnc';
import { useAuth } from '../../../src/contexts/AuthContext';
import { useWorkoutSession } from '../../../src/workout/useWorkoutSession';
import { Profile, mmss } from '../../../src/workout/zones';

const USE_MOCK = process.env.EXPO_PUBLIC_MOCK_BAND === '1';
const ZONE_COLORS = ['#4b5563', '#3b82a6', '#4d8a35', '#b8a02a', '#b03a3a'];

// Band ID printed on the back is a 10-digit number. Prefer a 10-digit run if the
// barcode carries extra characters, otherwise keep the cleaned alphanumeric value.
function extractBandId(raw: string) {
  const text = (raw ?? '').trim();
  const tenDigits = text.match(/\d{10}/);
  if (tenDigits) return tenDigits[0];
  return text.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

function Tile({ label, value }: { label: string; value: string | number }) {
  return (
    <View style={tw`flex-1 bg-neutral-800 rounded-xl py-3 items-center`}>
      <Text style={tw`text-neutral-400 text-sm`}>{label}</Text>
      <Text style={tw`text-white text-5xl font-medium mt-1`}>{value}</Text>
    </View>
  );
}

function Corner({ pos }: { pos: 'tl' | 'tr' | 'bl' | 'br' }) {
  const base = 'absolute w-8 h-8 border-sky-300';
  const map = {
    tl: 'top-0 left-0 border-t-4 border-l-4 rounded-tl-2xl',
    tr: 'top-0 right-0 border-t-4 border-r-4 rounded-tr-2xl',
    bl: 'bottom-0 left-0 border-b-4 border-l-4 rounded-bl-2xl',
    br: 'bottom-0 right-0 border-b-4 border-r-4 rounded-br-2xl',
  } as const;
  return <View style={tw`${base} ${map[pos]}`} />;
}

function BandScanner({
  visible,
  onClose,
  onScanned,
}: {
  visible: boolean;
  onClose: () => void;
  onScanned: (id: string) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    if (!visible) return;
    locked.current = false;
    setTorch(false);
    if (permission && !permission.granted && permission.canAskAgain) {
      requestPermission();
    }
  }, [visible, permission?.granted]);

  const granted = !!permission?.granted;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={tw`flex-1 bg-black`}>
        {granted && visible && (
          <CameraView
            style={tw`absolute inset-0`}
            facing="back"
            enableTorch={torch}
            barcodeScannerSettings={{
              barcodeTypes: ['code128', 'code39', 'code93', 'ean13', 'ean8', 'upc_a', 'upc_e', 'itf14', 'qr', 'datamatrix'],
            }}
            onBarcodeScanned={({ data }) => {
              if (locked.current) return;
              const id = extractBandId(data);
              if (id.length < 6) return;
              locked.current = true;
              onScanned(id);
            }}
          />
        )}

        <SafeAreaView style={tw`flex-1`}>
          {/* top bar */}
          <View style={tw`flex-row items-center justify-between px-3 pt-1`}>
            <Pressable onPress={onClose} style={tw`w-11 h-11 rounded-full bg-black/60 items-center justify-center`}>
              <X color="white" size={20} />
            </Pressable>
            <Text style={tw`text-white font-semibold`}>Scan band barcode</Text>
            <Pressable
              onPress={() => setTorch((t) => !t)}
              disabled={!granted}
              style={tw`w-11 h-11 rounded-full bg-black/60 items-center justify-center`}
            >
              {torch ? <Flashlight color="#38bdf8" size={20} /> : <FlashlightOff color="white" size={20} />}
            </Pressable>
          </View>

          {/* viewfinder */}
          <View style={tw`flex-1 items-center justify-center px-6`}>
            {granted ? (
              <View>
                <View style={tw`w-full h-40`}>
                  <Corner pos="tl" />
                  <Corner pos="tr" />
                  <Corner pos="bl" />
                  <Corner pos="br" />
                  <View style={tw`absolute left-3 right-3 top-1/2 h-0.5 bg-red-500/80`} />
                </View>
                <Text style={tw`text-white text-center mt-6`}>
                  Point the camera at the barcode on the back of your band
                </Text>
                <Text style={tw`text-neutral-300 text-center text-xs mt-1`}>
                  It fills in automatically when detected
                </Text>
              </View>
            ) : (
              <View style={tw`items-center gap-3`}>
                <Text style={tw`text-white text-center`}>Camera access is needed to scan the barcode.</Text>
                <Pressable
                  onPress={() => (permission?.canAskAgain ? requestPermission() : Linking.openSettings())}
                  style={tw`bg-sky-300 rounded-full px-6 py-3`}
                >
                  <Text style={tw`text-black font-semibold`}>
                    {permission?.canAskAgain ? 'Allow camera' : 'Open settings'}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>

          <View style={tw`px-4 pb-4 items-center`}>
            <Pressable onPress={onClose}>
              <Text style={tw`text-sky-300`}>Enter ID manually instead</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
}

export default function HeartRateScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const member: any = user;
  const [bandId, setBandId] = useState('');
  const [inputMode, setInputMode] = useState<'choose' | 'manual'>('choose');
  const [scanning, setScanning] = useState(false);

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

  const handleScanned = (id: string) => {
    setBandId(id);
    setInputMode('manual'); // show the filled input + Connect button
    setScanning(false);
  };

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
          inputMode === 'choose' ? (
            <View style={tw`w-full gap-2`}>
              <Text style={tw`text-neutral-400 text-center text-xs`}>Connect your band</Text>
              <View style={tw`flex-row gap-2`}>
                <Pressable
                  onPress={() => setScanning(true)}
                  style={tw`flex-1 bg-sky-300 rounded-2xl py-4 items-center gap-1`}
                >
                  <ScanLine color="black" size={24} />
                  <Text style={tw`text-black font-semibold`}>Scan barcode</Text>
                </Pressable>
                <Pressable
                  onPress={() => setInputMode('manual')}
                  style={tw`flex-1 bg-neutral-800 rounded-2xl py-4 items-center gap-1`}
                >
                  <Keyboard color="white" size={24} />
                  <Text style={tw`text-white font-semibold`}>Enter manually</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={tw`w-full gap-2`}>
              <View style={tw`w-full flex-row gap-2 items-center`}>
                <View style={tw`flex-1 flex-row items-center bg-neutral-800 rounded-xl`}>
                  <TextInput
                    value={bandId}
                    onChangeText={setBandId}
                    placeholder="Band ID (on the back)"
                    placeholderTextColor="#6b7280"
                    autoCapitalize="characters"
                    autoCorrect={false}
                    style={tw`flex-1 text-white px-4 py-3`}
                  />
                  <Pressable onPress={() => setScanning(true)} hitSlop={8} style={tw`px-3`}>
                    <ScanLine color="#38bdf8" size={22} />
                  </Pressable>
                </View>
                <Pressable
                  disabled={busy || !bandId.trim()}
                  onPress={() => w.connect(bandId)}
                  style={tw`bg-sky-300 rounded-full px-6 py-3 ${busy || !bandId.trim() ? 'opacity-50' : ''}`}
                >
                  {busy ? <ActivityIndicator color="black" /> : <Text style={tw`text-black font-semibold`}>Connect</Text>}
                </Pressable>
              </View>
              <Pressable onPress={() => setScanning(true)}>
                <Text style={tw`text-sky-300 text-center text-xs`}>Scan barcode instead</Text>
              </Pressable>
            </View>
          )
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

      <BandScanner
        visible={scanning}
        onClose={() => {
          setScanning(false);
          if (inputMode === 'choose') setInputMode('manual');
        }}
        onScanned={handleScanned}
      />
    </SafeAreaView>
  );
}