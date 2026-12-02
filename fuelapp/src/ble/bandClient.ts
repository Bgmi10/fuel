// src/ble/bandClient.ts
// Talks to the CL837 band over standard BLE (Heart Rate 0x180D + Battery 0x180F).
// The UI never imports react-native-ble-plx directly; it uses this interface,
// so we can swap in MockBandClient for web / emulator / no-hardware testing.

import { PermissionsAndroid, Platform } from 'react-native';
import { Buffer } from 'buffer';
import type { BleManager, Device, Subscription } from 'react-native-ble-plx';

const HR_SERVICE = '0000180d-0000-1000-8000-00805f9b34fb';
const HR_CHAR = '00002a37-0000-1000-8000-00805f9b34fb';
const BATT_SERVICE = '0000180f-0000-1000-8000-00805f9b34fb';
const BATT_CHAR = '00002a19-0000-1000-8000-00805f9b34fb';
const NAME_PREFIX = 'CL837-';

export type BpmListener = (bpm: number, ts: number) => void;

export interface BandClient {
  connect(bandId: string): Promise<void>;
  disconnect(): Promise<void>;
  onBpm(cb: BpmListener): () => void;
  onBattery(cb: (pct: number) => void): () => void;
  onDisconnect(cb: () => void): () => void;
}

/** "0991530", "cl837-0991530" and " CL837-0991530 " all become "CL837-0991530" */
export function bandNameFromId(raw: string): string {
  const id = raw.trim().toUpperCase().replace(/^CL837-?/, '');
  return NAME_PREFIX + id;
}

async function ensureAndroidPermissions(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const P = PermissionsAndroid.PERMISSIONS;
  const wanted =
    Number(Platform.Version) >= 31
      ? [P.BLUETOOTH_SCAN, P.BLUETOOTH_CONNECT]
      : [P.ACCESS_FINE_LOCATION];
  const res = await PermissionsAndroid.requestMultiple(wanted);
  if (!Object.values(res).every((v) => v === 'granted')) {
    throw new Error('Bluetooth permission was denied. Allow it in Settings.');
  }
}

/** Heart Rate Measurement: bit0 of the flags byte says 8-bit (0) or 16-bit (1) value. */
function parseHeartRate(base64: string): number | null {
  const b = Buffer.from(base64, 'base64');
  if (b.length < 2) return null;
  const bpm = b[0] & 0x01 ? (b.length >= 3 ? b.readUInt16LE(1) : null) : b[1];
  return bpm && bpm > 0 && bpm < 250 ? bpm : null; // 0 = no skin contact
}

export class RealBandClient implements BandClient {
  private ble: BleManager | null = null;
  private device: Device | null = null;
  private hrSub: Subscription | null = null;
  private dcSub: Subscription | null = null;
  private bpmCbs = new Set<BpmListener>();
  private battCbs = new Set<(pct: number) => void>();
  private dcCbs = new Set<() => void>();
  private manualDisconnect = false;

  private manager(): BleManager {
    if (!this.ble) {
      // lazy require so the web bundle never touches the native module
      const { BleManager: BM } = require('react-native-ble-plx');
      this.ble = new BM();
    }
    return this.ble!;
  }

  async connect(rawId: string): Promise<void> {
    await ensureAndroidPermissions();
    const ble = this.manager();

    const state = await ble.state();
    if (state !== 'PoweredOn') throw new Error('Turn on Bluetooth and try again.');

    await this.cleanup();
    this.manualDisconnect = false;

    const target = bandNameFromId(rawId);
    const found = await this.scanFor(target, 15000);

    const d = await found.connect({ autoConnect: false, timeout: 10000 });
    await d.discoverAllServicesAndCharacteristics();
    this.device = d;

    this.dcSub = d.onDisconnected(() => {
      this.hrSub?.remove();
      this.hrSub = null;
      this.device = null;
      if (!this.manualDisconnect) this.dcCbs.forEach((cb) => cb());
    });

    this.hrSub = d.monitorCharacteristicForService(HR_SERVICE, HR_CHAR, (err, c) => {
      if (err || !c?.value) return;
      const bpm = parseHeartRate(c.value);
      if (bpm !== null) {
        const ts = Date.now();
        this.bpmCbs.forEach((cb) => cb(bpm, ts));
      }
    });

    // Battery is optional; never fail the connection over it.
    try {
      const c = await d.readCharacteristicForService(BATT_SERVICE, BATT_CHAR);
      if (c.value) {
        const pct = Buffer.from(c.value, 'base64')[0];
        this.battCbs.forEach((cb) => cb(pct));
      }
    } catch {}
  }

  private scanFor(targetName: string, timeoutMs: number): Promise<Device> {
    const ble = this.manager();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ble.stopDeviceScan();
        reject(new Error('Band not found. Wake it up, check the ID and move closer.'));
      }, timeoutMs);

      ble.startDeviceScan(null, { allowDuplicates: false }, (err, dev) => {
        if (err) {
          clearTimeout(timer);
          ble.stopDeviceScan();
          return reject(err);
        }
        const name = (dev?.localName ?? dev?.name ?? '').toUpperCase();
        if (dev && name === targetName) {
          clearTimeout(timer);
          ble.stopDeviceScan();
          resolve(dev);
        }
      });
    });
  }

  private async cleanup() {
    this.hrSub?.remove();
    this.dcSub?.remove();
    this.hrSub = this.dcSub = null;
    if (this.device) await this.device.cancelConnection().catch(() => {});
    this.device = null;
  }

  async disconnect() {
    this.manualDisconnect = true;
    await this.cleanup();
  }

  onBpm(cb: BpmListener) { this.bpmCbs.add(cb); return () => { this.bpmCbs.delete(cb); }; }
  onBattery(cb: (p: number) => void) { this.battCbs.add(cb); return () => { this.battCbs.delete(cb); }; }
  onDisconnect(cb: () => void) { this.dcCbs.add(cb); return () => { this.dcCbs.delete(cb); }; }
}

/** Fake band: a slow heart-rate wave. Use on web, emulators, or when the band is unavailable. */
export class MockBandClient implements BandClient {
  private timer: ReturnType<typeof setInterval> | null = null;
  private bpmCbs = new Set<BpmListener>();
  private battCbs = new Set<(pct: number) => void>();
  private dcCbs = new Set<() => void>();

  async connect() {
    if (this.timer) clearInterval(this.timer);
    let t = 0;
    this.battCbs.forEach((cb) => cb(87));
    this.timer = setInterval(() => {
      t++;
      const bpm = Math.round(125 + 55 * Math.sin(t / 25) + (Math.random() * 6 - 3));
      this.bpmCbs.forEach((cb) => cb(bpm, Date.now()));
    }, 1000);
  }
  async disconnect() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  onBpm(cb: BpmListener) { this.bpmCbs.add(cb); return () => { this.bpmCbs.delete(cb); }; }
  onBattery(cb: (p: number) => void) { this.battCbs.add(cb); return () => { this.battCbs.delete(cb); }; }
  onDisconnect(cb: () => void) { this.dcCbs.add(cb); return () => { this.dcCbs.delete(cb); }; }
}

export function createBandClient(useMock = false): BandClient {
  return useMock || Platform.OS === 'web' ? new MockBandClient() : new RealBandClient();
}