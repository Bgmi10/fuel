// src/components/BandIdScanner.tsx
import { useEffect, useRef, useState } from 'react';
import { Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import TextRecognition from '@react-native-ml-kit/text-recognition';
import { Flashlight, FlashlightOff, X } from 'lucide-react-native';

const ACCENT = '#a3e635';

// The band has its ID engraved on the back as "ID:0991537" (7 digits, can start with 0).
// Engraved text makes OCR swap look-alike characters, so letters in the number part
// are mapped back to digits. The result is always a string, so leading zeros stay.
const LOOKALIKE: Record<string, string> = {
  O: '0', o: '0', Q: '0', D: '0', I: '1', i: '1', l: '1', '|': '1',
  Z: '2', z: '2', S: '5', s: '5', G: '6', B: '8',
};
const fixDigits = (t: string) =>
  t.split('').map((c) => LOOKALIKE[c] ?? c).join('');

export function findBandId(raw: string): string | null {
  const text = (raw ?? '').replace(/\r/g, '');

  // 1) the whole text is just a bare number (e.g. a barcode that carries the ID)
  const bare = text.trim().match(/^(\d{6,10})$/);
  if (bare) return bare[1];

  // 2) anchored on the "ID:" label (also tolerates "lD", "1D", missing colon)
  const m = text.match(
    /(?:^|[^0-9A-Za-z])[I1l|][D0O]\s*[:;.,!]?\s*([0-9OoQDIil|ZzSsGB]{6,10})(?![0-9A-Za-z])/m
  );
  if (m) {
    const id = fixDigits(m[1]);
    if (/^\d{6,10}$/.test(id)) return id;
  }

  return null;
}

function Corner({ pos }: { pos: 'tl' | 'tr' | 'bl' | 'br' }) {
  const s = 28;
  const w = 4;
  const base = { position: 'absolute' as const, width: s, height: s, borderColor: ACCENT };
  const map = {
    tl: { top: 0, left: 0, borderTopWidth: w, borderLeftWidth: w, borderTopLeftRadius: 16 },
    tr: { top: 0, right: 0, borderTopWidth: w, borderRightWidth: w, borderTopRightRadius: 16 },
    bl: { bottom: 0, left: 0, borderBottomWidth: w, borderLeftWidth: w, borderBottomLeftRadius: 16 },
    br: { bottom: 0, right: 0, borderBottomWidth: w, borderRightWidth: w, borderBottomRightRadius: 16 },
  } as const;
  return <View style={[base, map[pos]]} />;
}

function ScannerBody({
  onClose,
  onDetected,
}: {
  onClose: () => void;
  onDetected: (id: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(0);
  const [candidate, setCandidate] = useState<string | null>(null);
  const cameraRef = useRef<CameraView>(null);
  const done = useRef(false);

  const granted = !!permission?.granted;

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) requestPermission();
  }, [permission?.granted]);

  // Read the number: grab a frame, run on-device OCR, repeat until one number is found.
  useEffect(() => {
    if (!granted || !ready) return;
    let cancelled = false;
    const votes = new Map<string, number>();

    (async () => {
      while (!cancelled && !done.current) {
        try {
          const photo = await cameraRef.current?.takePictureAsync({
            quality: 0.9,
            skipProcessing: true,
            shutterSound: false,
          });
          if (photo?.uri && !cancelled && !done.current) {
            const result = await TextRecognition.recognize(photo.uri);
            const id = findBandId(result.text);
            if (id && !cancelled && !done.current) {
              // accept only when two frames agree, so a single misread never gets through
              const n = (votes.get(id) ?? 0) + 1;
              votes.set(id, n);
              setCandidate(id);
              if (n >= 2) {
                done.current = true;
                onDetected(id);
                return;
              }
            }
          }
        } catch {
          // frame failed, try again
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [granted, ready]);

  return (
    <View style={styles.root}>
      {granted && (
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          enableTorch={torch}
          zoom={zoom}
          onCameraReady={() => setReady(true)}
          // bonus: if a band ever carries a barcode / QR, that works too
          barcodeScannerSettings={{ barcodeTypes: ['code128', 'code39', 'ean13', 'qr'] }}
          onBarcodeScanned={({ data }) => {
            if (done.current) return;
            const id = findBandId(data);
            if (!id) return;
            done.current = true;
            onDetected(id);
          }}
        />
      )}

      {/* top bar: two equal 44px side items keep the title truly centered */}
      <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={onClose} style={styles.roundBtn} hitSlop={8}>
          <X color="white" size={20} />
        </Pressable>
        <Text style={styles.title}>Scan band ID</Text>
        <Pressable
          onPress={() => setTorch((t) => !t)}
          disabled={!granted}
          style={styles.roundBtn}
          hitSlop={8}
        >
          {torch ? <Flashlight color={ACCENT} size={20} /> : <FlashlightOff color="white" size={20} />}
        </Pressable>
      </View>

      {/* viewfinder */}
      <View style={styles.center}>
        {granted ? (
          <>
            <View style={styles.frame}>
              <Corner pos="tl" />
              <Corner pos="tr" />
              <Corner pos="bl" />
              <Corner pos="br" />
            </View>
            <View style={styles.pill}>
              {candidate ? (
                <>
                  <Text style={styles.pillText}>Reading {candidate}… confirming</Text>
                  <Text style={styles.pillSub}>Hold steady for a moment</Text>
                </>
              ) : (
                <>
                  <Text style={styles.pillText}>Put “ID:” and the number on the back inside the frame</Text>
                  <Text style={styles.pillSub}>Hold 10–15 cm away, tilt slightly if there is glare</Text>
                </>
              )}
            </View>
          </>
        ) : (
          <View style={styles.pill}>
            <Text style={styles.pillText}>Camera access is needed to read the band number.</Text>
            <Pressable
              onPress={() => (permission?.canAskAgain ? requestPermission() : Linking.openSettings())}
              style={styles.allowBtn}
            >
              <Text style={styles.allowText}>{permission?.canAskAgain ? 'Allow camera' : 'Open settings'}</Text>
            </Pressable>
          </View>
        )}
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 16 }]}>
        {granted && (
          <Pressable onPress={() => setZoom((z) => (z === 0 ? 0.2 : 0))} style={styles.zoomChip} hitSlop={8}>
            <Text style={styles.zoomText}>Zoom {zoom === 0 ? '1×' : '2×'}</Text>
          </Pressable>
        )}
        <Pressable onPress={onClose} hitSlop={10}>
          <Text style={styles.link}>Enter ID manually instead</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function BandIdScanner({
  visible,
  onClose,
  onDetected,
}: {
  visible: boolean;
  onClose: () => void;
  onDetected: (id: string) => void;
}) {
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {/* Modal is its own window on Android, so it needs its own safe-area provider */}
      <SafeAreaProvider>
        <ScannerBody onClose={onClose} onDetected={onDetected} />
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  roundBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: '#fff', fontSize: 17, fontWeight: '700' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  frame: { width: '100%', height: 120 },
  pill: {
    marginTop: 24,
    alignSelf: 'stretch',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  pillText: { color: '#fff', textAlign: 'center', fontSize: 15 },
  pillSub: { color: '#d4d4d4', textAlign: 'center', fontSize: 12, marginTop: 4 },
  allowBtn: { marginTop: 12, backgroundColor: ACCENT, borderRadius: 999, paddingHorizontal: 24, paddingVertical: 12 },
  allowText: { color: '#000', fontWeight: '700' },
  bottom: { alignItems: 'center', paddingTop: 8 },
  zoomChip: {
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginBottom: 14,
  },
  zoomText: { color: '#fff', fontWeight: '600' },
  link: { color: ACCENT, fontSize: 15, fontWeight: '600' },
});