"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/app/contexts/MemberAuthContext";

type Step = "loading" | "loadError" | "intro" | "enrolled" | "starting" | "camera" | "preview" | "submitting" | "success" | "deletionPending";

const primary =
  "w-full h-14 rounded-2xl bg-lime-400 text-black font-bold hover:bg-lime-300 transition disabled:opacity-50 disabled:cursor-not-allowed";
const secondary = "w-full h-14 rounded-2xl border border-white/10 hover:bg-white/5 transition";

function cameraMessage(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera permission was denied. Allow camera access in your browser settings, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this device.";
  if (name === "NotReadableError") return "Your camera is in use by another app. Close it and try again.";
  return "We couldn't start the camera. Please try again.";
}

export default function FaceEnrollmentPage() {
  const { user, loading, checkSession } = useAuth();
  const router = useRouter();

  const [step, setStep] = useState<Step>("loading");
  const [consent, setConsent] = useState(false);
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestRef = useRef(0);

  const stopCamera = useCallback(() => {
    requestRef.current++; // cancels a getUserMedia call that is still waiting
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setReady(false);
  }, []);

  useEffect(() => stopCamera, [stopCamera]);

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  const loadStatus = useCallback(async () => {
    setStep("loading");
    setError("");
    try {
      const res = await fetch("/api/member/face", { cache: "no-store" });
      if (res.status === 401) return router.replace("/member/login");
      const body = await res.json();
      if (!body.success) throw new Error(body.message);
      const status = body.data.status;
      setStep(status === "ACTIVE" ? "enrolled" : status === "DELETION_PENDING" ? "deletionPending" : "intro");
    } catch {
      setError("We couldn't load your face registration status.");
      setStep("loadError");
    }
  }, [router]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  // Attach the stream once the <video> element exists
  useEffect(() => {
    if (step === "camera" && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [step]);

  const startCamera = async () => {
    setError("");
    setPhoto(null);
    const back: Step = replace ? "enrolled" : "intro";
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser doesn't support camera access. Open this page in the latest Chrome or Safari over HTTPS.");
      return setStep(back);
    }
    stopCamera();
    const request = requestRef.current;
    setStep("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (request !== requestRef.current) return stream.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      setStep("camera");
    } catch (e) {
      if (request !== requestRef.current) return;
      setError(cameraMessage(e));
      setStep(back);
    }
  };

  const cancel = () => {
    stopCamera();
    setPhoto(null);
    setError("");
    setStep(replace ? "enrolled" : "intro");
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return setError("Capture failed. Please try again.");
        stopCamera();
        setError("");
        setPhoto({ blob, url: URL.createObjectURL(blob) });
        setStep("preview");
      },
      "image/jpeg",
      0.92,
    );
  };

  const submit = async () => {
    if (!photo) return;
    setStep("submitting");
    setError("");
    try {
      const form = new FormData();
      form.append("image", photo.blob, "face.jpg");
      form.append("consent", String(consent));
      form.append("replace", String(replace));
      const res = await fetch("/api/member/face", { method: "POST", body: form });
      if (res.status === 401) return router.replace("/member/login");
      const body = await res.json();
      if (body.success) {
        setPhoto(null);
        return setStep("success");
      }
      if (body.code === "ALREADY_ENROLLED") return setStep("enrolled");
      setError(body.message);
      setStep("preview");
    } catch {
      setError("Network problem. Check your connection and try again.");
      setStep("preview");
    }
  };

  const remove = async () => {
    if (!window.confirm("Delete your registered face data?")) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/member/face", { method: "DELETE" });
      const body = await res.json();
      if (!body.success) return setError(body.message);
      setReplace(false);
      setConsent(false);
      setStep(body.data.status === "DELETION_PENDING" ? "deletionPending" : "intro");
    } catch {
      setError("Network problem. Your request may not have gone through.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    stopCamera();
    setBusy(true);
    await checkSession(); // refresh onBoardCompleted before the dashboard reads it
    router.replace("/member/dashboard");
  };

  if (loading || !user) {
    return <div className="min-h-screen bg-slate-950 flex items-center justify-center text-white">Loading...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white px-4 py-6">
      <div className="fixed inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[700px] h-[700px] bg-lime-400/10 blur-[180px]" />
      </div>
      <img src="/logo.png" alt="Fuel Gym" className="lg:w-28 w-20" />

      <div className="relative z-10 max-w-md mx-auto">
        <div className="mb-6 text-center">
          <h1 className="text-2xl md:text-3xl font-black">
            Register <span className="text-lime-400">Your Face</span>
          </h1>
        </div>

        <div className="bg-white/[0.03] border border-white/10 backdrop-blur-xl rounded-[2rem] p-5 md:p-7 space-y-4">
          {error && (
            <p role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
              {error}
            </p>
          )}

          {step === "loading" && <p className="text-center text-neutral-400">Checking your registration...</p>}

          {step === "loadError" && (
            <>
              <button className={primary} onClick={loadStatus}>Try again</button>
              <button className={secondary} onClick={finish} disabled={busy}>Skip for now</button>
            </>
          )}

          {step === "intro" && (
            <>
              <ul className="list-disc pl-5 space-y-2 text-sm text-neutral-300">
                <li>Fuel Gym takes a photo of your face to identify you at the gym entrance.</li>
                <li>Amazon Web Services (Rekognition) processes your facial features for this.</li>
                <li>The photo is kept in private, encrypted storage. The facial data is kept in our AWS face collection in India.</li>
                <li>You can delete it at any time from this page.</li>
                <li>This is optional. If you skip it, check in at the front desk.</li>
              </ul>
              <label className="flex items-start gap-3 cursor-pointer rounded-2xl border border-lime-400/20 bg-lime-400/5 p-4">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5 accent-lime-400" />
                <span className="text-sm text-neutral-300">
                  I consent to Fuel Gym collecting, storing and processing my face data as described above.
                </span>
              </label>
              <button className={primary} disabled={!consent} onClick={startCamera}>Open camera</button>
              <button className={secondary} onClick={finish} disabled={busy}>Skip for now</button>
            </>
          )}

          {step === "enrolled" && (
            <>
              <p className="text-center text-lime-400 font-semibold">✓ Your face is registered</p>
              <label className="flex items-start gap-3 cursor-pointer text-sm text-neutral-300">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 h-5 w-5 accent-lime-400" />
                <span>To update it, I consent to Fuel Gym and AWS processing a new photo for gym entry.</span>
              </label>
              <button className={primary} onClick={finish} disabled={busy}>Go to dashboard</button>
              <button
                className={secondary}
                disabled={!consent || busy}
                onClick={() => {
                  setReplace(true);
                  setError("");
                  setStep("preview");
                }}
              >
                Update my face
              </button>
              <button className="w-full text-sm text-red-400 hover:text-red-300" onClick={remove} disabled={busy}>
                Delete my face data
              </button>
            </>
          )}

          {(step === "starting" || step === "camera") && (
            <>
              <div className="relative aspect-[3/4] overflow-hidden rounded-3xl bg-black">
                <video ref={videoRef} autoPlay playsInline muted onLoadedData={() => setReady(true)} className="h-full w-full object-cover -scale-x-100" />
                <div className="pointer-events-none absolute left-1/2 top-1/2 h-[70%] w-[68%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-2 border-lime-400 shadow-[0_0_0_999px_rgba(0,0,0,0.5)]" />
              </div>
              <p className="text-center text-sm text-neutral-400">
                {step === "starting" ? "Allow camera access when asked." : "Fit your face in the oval and look straight ahead."}
              </p>
              <button className={primary} onClick={capture} disabled={!ready}>Capture</button>
              <button className={secondary} onClick={cancel}>Cancel</button>
            </>
          )}

          {(step === "preview" || step === "submitting") && (
            <>
              {photo ? (
                <div className="aspect-[3/4] overflow-hidden rounded-3xl bg-black">
                  <img src={photo.url} alt="Your captured photo" className="h-full w-full object-cover -scale-x-100" />
                </div>
              ) : (
                <p className="text-sm text-neutral-300">Your current face stays active until the new photo is accepted.</p>
              )}
              {photo && (
                <button className={primary} onClick={submit} disabled={step === "submitting"}>
                  {step === "submitting" ? "Registering..." : "Use this photo"}
                </button>
              )}
              <button className={photo ? secondary : primary} onClick={startCamera} disabled={step === "submitting"}>
                {photo ? "Retake" : "Open camera"}
              </button>
              <button className={secondary} onClick={cancel} disabled={step === "submitting"}>Cancel</button>
            </>
          )}

          {step === "success" && (
            <>
              <p className="text-center text-lime-400 font-semibold">✓ Face registered successfully</p>
              <button className={primary} onClick={finish} disabled={busy}>Go to dashboard</button>
            </>
          )}

          {step === "deletionPending" && (
            <>
              <p className="text-sm text-neutral-300">Your deletion request is saved but not finished yet.</p>
              <button className={primary} onClick={remove} disabled={busy}>Retry deletion</button>
              <button className={secondary} onClick={finish} disabled={busy}>Go to dashboard</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
