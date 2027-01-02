"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceDetector } from "@mediapipe/tasks-vision";
import { assessFraming, classify, visibleRegion, type Box, type Outcome } from "@/src/lib/face/framing";

const HOLD_MS = 900; // face must be steady this long
const LEAVE_MS = 800; // frame must be empty this long before the next scan
const MAX_RETRIES = 3;
const TIMEOUT_MS = 15_000;
const SHOW_MS: Record<Outcome, number> = { granted: 3500, warning: 4500, denied: 6000, retry: 2500, error: 4000, auth: 0 };

type Result = {
  outcome: Outcome;
  message: string;
  member?: { name: string; phone: string; profileImage: string | null };
  session?: { name: string; startsAt: string; remainingSessions: number | null };
};

const LOOK: Record<Outcome, { title: string; bg: string; icon: string }> = {
  granted: { title: "Access Granted", bg: "bg-green-600", icon: "✓" },
  warning: { title: "Already Checked In", bg: "bg-amber-600", icon: "!" },
  denied: { title: "Access Denied", bg: "bg-red-600", icon: "✕" },
  retry: { title: "Let's try again", bg: "bg-neutral-800", icon: "↻" },
  error: { title: "Scanner Problem", bg: "bg-red-900", icon: "!" },
  auth: { title: "Staff login needed", bg: "bg-neutral-900", icon: "!" },
};

function cameraMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Camera permission is blocked. Allow it in the browser settings.";
  if (name === "NotFoundError") return "No camera found on this device.";
  if (name === "NotReadableError") return "The camera is being used by another app.";
  return "Camera unavailable. Open this page over HTTPS or localhost.";
}

export default function FaceScannerPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const detectorRef = useRef<FaceDetector | null>(null);
  const busyRef = useRef(false);
  const armedRef = useRef(true); // false = waiting for the person to leave
  const holdRef = useRef<{ since: number; x: number; y: number } | null>(null);
  const emptySinceRef = useRef(0);
  const retriesRef = useRef(0);
  const soundsRef = useRef<{ ok: HTMLAudioElement; bad: HTMLAudioElement } | null>(null);

  const [detector, setDetector] = useState<"loading" | "ready" | "failed">("loading");
  const [cameraKey, setCameraKey] = useState(0);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [cameraError, setCameraError] = useState("");
  const [ready, setReady] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [hint, setHint] = useState("Look at the camera");
  const [progress, setProgress] = useState(0);
  const [soundOn, setSoundOn] = useState(false);

  // 1. On-device face detector (no AWS cost)
  useEffect(() => {
    let closed = false;
    (async () => {
      try {
        const { FaceDetector, FilesetResolver } = await import("@mediapipe/tasks-vision");
        const files = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
        const instance = await FaceDetector.createFromOptions(files, {
          baseOptions: { modelAssetPath: "/mediapipe/blaze_face_short_range.tflite" },
          runningMode: "VIDEO",
        });
        if (closed) return instance.close();
        detectorRef.current = instance;
        setDetector("ready");
      } catch (error) {
        console.error(error);
        if (!closed) setDetector("failed");
      }
    })();
    return () => {
      closed = true;
      detectorRef.current?.close();
      detectorRef.current = null;
    };
  }, []);

  // 2. Camera
  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    setReady(false);
    setCameraError("");
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (closed) return stream.getTracks().forEach((t) => t.stop());
        stream.getVideoTracks()[0].onended = () => setCameraError("The camera disconnected.");
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch (error) {
        if (!closed) setCameraError(cameraMessage(error));
      }
    })();
    return () => {
      closed = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [facing, cameraKey]);

  // Keep the door tablet awake
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    const request = async () => {
      if (document.visibilityState === "visible") lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    };
    request();
    document.addEventListener("visibilitychange", request);
    return () => {
      document.removeEventListener("visibilitychange", request);
      lock?.release().catch(() => {});
    };
  }, []);

  // Browsers only play sound after one tap
  const enableSound = () => {
    if (soundsRef.current) return;
    soundsRef.current = { ok: new Audio("/success.mp3"), bad: new Audio("/buzz.mp3") };
    soundsRef.current.ok.load();
    soundsRef.current.bad.load();
    setSoundOn(true);
  };

  /** Crops to exactly what is on screen. */
  const region = () => {
    const v = videoRef.current;
    if (!v?.videoWidth) return null;
    return { video: v, ...visibleRegion(v.videoWidth, v.videoHeight, v.clientWidth, v.clientHeight) };
  };

  // 3. Send one photo to the server
  const verify = useCallback(async () => {
    const r = region();
    if (!r || busyRef.current) return;
    busyRef.current = true;
    armedRef.current = false;
    holdRef.current = null;
    setProgress(0);
    setVerifying(true);

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    let next: Result;
    try {
      const scale = Math.min(1, 1280 / Math.max(r.width, r.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(r.width * scale);
      canvas.height = Math.round(r.height * scale);
      canvas.getContext("2d")?.drawImage(r.video, r.x, r.y, r.width, r.height, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
      if (!blob) throw new Error("capture");
      const form = new FormData();
      form.append("image", blob, "scan.jpg");
      const res = await fetch("/api/admin/face-scan", { method: "POST", body: form, signal: abort.signal });
      const body = await res.json();
      next = { ...body, outcome: classify(res.status, body) };
    } catch {
      next = {
        outcome: "error",
        message: !navigator.onLine
          ? "No internet connection."
          : abort.signal.aborted
            ? "The server took too long."
            : "Unable to reach the server.",
      };
    } finally {
      clearTimeout(timer);
    }

    retriesRef.current = next.outcome === "retry" || next.outcome === "error" ? retriesRef.current + 1 : 0;
    setResult(next);
    setVerifying(false);
    const sounds = soundsRef.current;
    if (sounds && next.outcome !== "retry") {
      const sound = next.outcome === "granted" ? sounds.ok : sounds.bad;
      sound.currentTime = 0;
      sound.play().catch(() => {});
    }
  }, []);

  const dismiss = useCallback(() => {
    if (!result || result.outcome === "auth") return;
    // Photo or system problems retry by themselves, a few times only
    if ((result.outcome === "retry" || result.outcome === "error") && retriesRef.current < MAX_RETRIES) {
      armedRef.current = true;
    }
    emptySinceRef.current = 0;
    busyRef.current = false;
    setResult(null);
  }, [result]);

  // Show the result, then bring the camera back
  useEffect(() => {
    if (!result || !SHOW_MS[result.outcome]) return;
    const timer = setTimeout(dismiss, SHOW_MS[result.outcome]);
    return () => clearTimeout(timer);
  }, [result, dismiss]);

  const rearm = () => {
    armedRef.current = true;
    retriesRef.current = 0;
  };

  // 4. Watch the camera and scan automatically
  useEffect(() => {
    if (detector !== "ready" || !ready || cameraError) return;
    const id = setInterval(() => {
      const r = region();
      if (!r || busyRef.current || document.hidden || !detectorRef.current) return;

      const now = performance.now();
      const boxes: Box[] = detectorRef.current.detectForVideo(r.video, now).detections.flatMap((d) => {
        const b = d.boundingBox;
        if (!b) return [];
        return [{ x: (b.originX - r.x) / r.width, y: (b.originY - r.y) / r.height, width: b.width / r.width, height: b.height / r.height }];
      });
      const framing = assessFraming(boxes);

      if (!armedRef.current) {
        if (framing.present) emptySinceRef.current = 0;
        else if (!emptySinceRef.current) emptySinceRef.current = now;
        else if (now - emptySinceRef.current > LEAVE_MS) rearm();
        setHint("Step out of the frame for the next scan");
        setProgress(0);
        return;
      }

      setHint(framing.hint);
      if (!framing.ok) {
        if (!framing.present) retriesRef.current = 0;
        holdRef.current = null;
        setProgress(0);
        return;
      }

      const face = boxes.reduce((a, b) => (b.width > a.width ? b : a));
      const held = holdRef.current;
      if (!held || Math.hypot(face.x - held.x, face.y - held.y) > 0.05) {
        holdRef.current = { since: now, x: face.x, y: face.y };
        setProgress(0);
        return;
      }
      const done = Math.min(1, (now - held.since) / HOLD_MS);
      setProgress(done);
      if (done >= 1) verify();
    }, 120);
    return () => clearInterval(id);
  }, [detector, ready, cameraError, verify]);

  const step = result ? 3 : verifying ? 2 : progress > 0 ? 1 : 0;
  const message = verifying
    ? "Verifying..."
    : detector === "loading"
      ? "Starting scanner..."
      : detector === "failed"
        ? "Auto-detect unavailable. Tap Scan now."
        : hint;
  const look = result && LOOK[result.outcome];

  return (
    <main onPointerDown={enableSound} className="fixed inset-0 flex flex-col bg-neutral-950 text-white">
      <header className="flex items-center justify-between px-4 py-3">
        <img src="/logo.png" alt="Fuel Gym" className="w-24" />
        <div className="flex items-center gap-4 text-sm text-neutral-400">
          {!soundOn && <span>Tap for sound</span>}
          <a href="/dashboard" className="hover:text-lime-400">Exit</a>
        </div>
      </header>

      <ol className="mx-auto flex w-full max-w-lg gap-2 px-4 pb-3 text-xs">
        {["Position", "Hold still", "Verify", "Result"].map((label, i) => (
          <li key={label} className={`flex-1 border-t-4 pt-1 ${i <= step ? "border-lime-400 text-white" : "border-neutral-800 text-neutral-500"}`}>
            {label}
          </li>
        ))}
      </ol>

      <div className="relative mx-auto min-h-0 w-full max-w-lg flex-1 overflow-hidden bg-black sm:rounded-3xl">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedData={() => setReady(true)}
          className={`h-full w-full object-cover ${facing === "user" ? "-scale-x-100" : ""}`}
        />
        <div
          className={`pointer-events-none absolute left-1/2 top-[47%] h-[62%] w-[70%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-4 shadow-[0_0_0_999px_rgba(0,0,0,0.45)] ${
            progress > 0 || verifying ? "border-lime-400" : "border-white/50"
          } ${verifying ? "animate-pulse" : ""}`}
        />

        <div aria-live="polite" className="absolute inset-x-4 bottom-4 rounded-2xl bg-black/75 p-4 text-center">
          <p className="text-lg font-bold">{message}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded bg-white/15">
            <div className="h-full bg-lime-400" style={{ width: `${(verifying ? 1 : progress) * 100}%` }} />
          </div>
        </div>

        {cameraError && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-neutral-950 p-8 text-center">
            <p className="text-xl font-bold">{cameraError}</p>
            <button onClick={() => setCameraKey((k) => k + 1)} className="h-14 w-full rounded-2xl bg-lime-400 font-bold text-black">
              Try again
            </button>
          </div>
        )}

        {result && look && (
          <div role="alert" className={`absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-y-auto p-6 text-center ${look.bg}`}>
            <div className="text-7xl font-black">{look.icon}</div>
            <h2 className="text-3xl font-black">{look.title}</h2>
            {result.member && (
              <>
                {result.member.profileImage && (
                  <img src={result.member.profileImage} alt="" className="h-32 w-32 rounded-full border-4 border-white object-cover" />
                )}
                <p className="text-2xl font-bold">{result.member.name}</p>
                <p className="opacity-80">{result.member.phone}</p>
              </>
            )}
            {result.session && (
              <p>
                {result.session.name}, {result.session.startsAt}
                {result.session.remainingSessions !== null && ` · ${result.session.remainingSessions} sessions left`}
              </p>
            )}
            <p className="text-xl">{result.message}</p>
            {result.outcome === "auth" ? (
              <a href="/dashboard" className="mt-3 rounded-2xl bg-lime-400 px-8 py-4 font-bold text-black">Go to login</a>
            ) : (
              <button onClick={dismiss} className="mt-3 rounded-2xl border-2 border-white px-8 py-3 font-bold">Continue</button>
            )}
          </div>
        )}
      </div>

      <div className="mx-auto flex w-full max-w-lg gap-3 p-4">
        <button
          onClick={() => {
            rearm();
            verify();
          }}
          disabled={!ready || verifying || !!result}
          className="h-12 flex-1 rounded-2xl bg-lime-400 font-bold text-black disabled:opacity-40"
        >
          Scan now
        </button>
        <button
          onClick={() => setFacing((f) => (f === "user" ? "environment" : "user"))}
          disabled={verifying}
          className="h-12 rounded-2xl border border-white/15 px-5 text-sm"
        >
          Flip camera
        </button>
      </div>
    </main>
  );
}
