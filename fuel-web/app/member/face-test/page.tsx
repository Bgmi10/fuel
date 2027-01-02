"use client";

import { useEffect, useRef, useState } from "react";

type Result =
  | { kind: "ok"; matched: boolean; similarity: number | null; closerToSomeoneElse: boolean; ms: number }
  | { kind: "error"; message: string };

export default function FaceTestPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
        if (closed) return stream.getTracks().forEach((t) => t.stop());
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch {
        setResult({ kind: "error", message: "Camera unavailable. Allow access and use localhost or HTTPS." });
      }
    })();
    return () => {
      closed = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const check = async () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    setBusy(true);
    setResult(null);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d")?.drawImage(video, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.92));
      if (!blob) throw new Error("capture");

      const form = new FormData();
      form.append("image", blob, "check.jpg");
      const start = performance.now();
      const res = await fetch("/api/member/face/verify", { method: "POST", body: form });
      if (res.status === 404) return setResult({ kind: "error", message: "Testing is off. Set FACE_TEST_ENABLED=1." });
      const body = await res.json();
      setResult(
        body.success
          ? { kind: "ok", ...body.data, ms: Math.round(performance.now() - start) }
          : { kind: "error", message: body.message },
      );
    } catch {
      setResult({ kind: "error", message: "Request failed. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white px-4 py-6">
      <div className="max-w-md mx-auto space-y-4">
        <h1 className="text-2xl font-black text-center">
          Face <span className="text-lime-400">Validator Test</span>
        </h1>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedData={() => setReady(true)}
          className="aspect-[3/4] w-full rounded-3xl bg-black object-cover -scale-x-100"
        />
        <button
          onClick={check}
          disabled={!ready || busy}
          className="w-full h-14 rounded-2xl bg-lime-400 text-black font-bold disabled:opacity-50"
        >
          {busy ? "Checking..." : "Check my face"}
        </button>

        <div aria-live="polite">
          {result?.kind === "error" && (
            <p className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">{result.message}</p>
          )}
          {result?.kind === "ok" && (
            <div
              className={`rounded-2xl border p-4 ${result.matched ? "border-lime-400/40 bg-lime-400/10" : "border-red-500/30 bg-red-500/10"}`}
            >
              <p className="font-bold text-lg">{result.matched ? "✓ Validated" : "✗ Not matched"}</p>
              <p className="text-sm text-neutral-300">
                Similarity: {result.similarity === null ? "below 80%" : `${result.similarity}%`} (pass mark 95%)
              </p>
              {result.closerToSomeoneElse && <p className="text-sm text-yellow-300">Closer to a different registered face.</p>}
              <p className="text-sm text-neutral-500">Response time: {result.ms} ms</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
