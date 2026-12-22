"use client";

import { Eye, EyeOff, Film, ImageIcon, Loader2, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { api, errorMessage } from "@/src/components/tv/api";
import { CROP_HEIGHT, CROP_WIDTH, ImageCropper } from "@/src/components/tv/image-cropper";

type AdKind = "IMAGE" | "VIDEO";
type AdFormat = "FULLSCREEN" | "L_SHAPE";

interface Ad {
  id: string;
  name: string;
  kind: AdKind;
  format: AdFormat;
  mediaUrl: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  isActive: boolean;
}

/** What the admin chooses to upload. */
type UploadType = "L_SHAPE_IMAGE" | "IMAGE" | "VIDEO";

const TYPES: { id: UploadType; title: string; hint: string }[] = [
  { id: "L_SHAPE_IMAGE", title: "L-shape image", hint: "Shown around the workout video during rest" },
  { id: "IMAGE", title: "Full-screen image", hint: "Idle screen ad, 16:9" },
  { id: "VIDEO", title: "Full-screen video", hint: "Idle screen ad, plays to its own end" },
];

const FILTERS = [
  { id: "ALL", label: "All" },
  { id: "L_SHAPE", label: "L-shape" },
  { id: "FULLSCREEN", label: "Full screen" },
] as const;

const MAX_VIDEO_MB = 150;
const MAX_IMAGE_MB = 15;

const inputClass =
  "w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-white outline-none placeholder:text-zinc-700 focus:border-lime-400";

// ------------------------------------------------------------------
// Browser helpers
// ------------------------------------------------------------------

async function uploadToS3(file: Blob, fileName: string): Promise<string> {
  const form = new FormData();
  form.append("file", file, fileName);

  const response = await fetch("/api/upload", { method: "POST", body: form });
  const payload = await response.json();

  if (!response.ok || !payload.success) {
    throw new Error(payload.message ?? "Upload failed.");
  }

  return payload.url as string;
}

/** Reads a video's length and grabs a thumbnail frame, all in the browser. */
function readVideo(file: File): Promise<{ seconds: number; thumb: Blob | null }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.src = url;

    const finish = (thumb: Blob | null) => {
      URL.revokeObjectURL(url);
      resolve({ seconds: Math.max(1, Math.round(video.duration)), thumb });
    };

    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This video could not be read. Use an MP4."));
    };

    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration)) {
        video.onerror?.(new Event("error"));
        return;
      }
      video.currentTime = Math.min(1, video.duration / 2);
    };

    video.onseeked = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext("2d");

      if (!context) {
        finish(null);
        return;
      }

      context.drawImage(video, 0, 0, 640, 360);
      canvas.toBlob((blob) => finish(blob), "image/jpeg", 0.8);
    };
  });
}

// ------------------------------------------------------------------
// Page
// ------------------------------------------------------------------

export default function AdsPage() {
  const [ads, setAds] = useState<Ad[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("ALL");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);

  const load = useCallback(async () => {
    try {
      setAds(await api<Ad[]>("/api/ads"));
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => ads.filter((ad) => filter === "ALL" || ad.format === filter), [ads, filter]);

  async function toggle(ad: Ad) {
    try {
      setBusyId(ad.id);
      await api("/api/ads/" + ad.id, { method: "PATCH", body: JSON.stringify({ isActive: !ad.isActive }) });
      await load();
    } catch (actionError) {
      setError(errorMessage(actionError));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(ad: Ad) {
    if (!window.confirm("Delete this ad from the library? Broadcasts that already use it keep playing it.")) {
      return;
    }

    try {
      setBusyId(ad.id);
      await api("/api/ads/" + ad.id, { method: "DELETE" });
      await load();
    } catch (actionError) {
      setError(errorMessage(actionError));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-6 text-white sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Ads library</h1>
            <p className="mt-1 text-sm text-zinc-500">
              Images and videos for the TV idle screen, and L-shape images for rest time.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setUploading(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-lime-400 px-4 py-2.5 text-sm font-semibold text-black hover:bg-lime-300"
          >
            <Plus size={17} />
            Add ad
          </button>
        </div>

        {error && (
          <div className="mb-4 flex items-start justify-between gap-4 rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
            <span>{error}</span>
            <button type="button" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}

        <div className="mb-4 flex gap-2">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={
                "rounded-full border px-3 py-1.5 text-xs font-medium " +
                (filter === item.id
                  ? "border-lime-400/40 bg-lime-400/10 text-lime-400"
                  : "border-zinc-800 text-zinc-400 hover:text-white")
              }
            >
              {item.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="flex min-h-[300px] items-center justify-center">
            <Loader2 className="animate-spin text-lime-400" size={26} />
          </div>
        ) : shown.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 py-16 text-center text-sm text-zinc-600">
            No ads yet. Use Add ad to upload one.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((ad) => (
              <div
                key={ad.id}
                className={"overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/60 " + (ad.isActive ? "" : "opacity-50")}
              >
                <div className="relative aspect-video bg-black">
                  {ad.thumbnailUrl || ad.kind === "IMAGE" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={ad.thumbnailUrl ?? ad.mediaUrl} alt="" className="h-full w-full object-contain" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-zinc-700">
                      <Film size={28} />
                    </div>
                  )}
                  <span className="absolute left-2 top-2 rounded bg-black/70 px-2 py-0.5 text-[10px] font-semibold uppercase text-lime-300">
                    {ad.format === "L_SHAPE" ? "L-shape" : ad.kind === "VIDEO" ? "Video" : "Image"}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{ad.name}</p>
                    <p className="mt-0.5 text-[11px] text-zinc-500">
                      {ad.kind === "VIDEO" ? ad.durationSeconds + " s" : "Default " + (ad.durationSeconds ?? 10) + " s"}
                      {ad.isActive ? "" : " · Hidden"}
                    </p>
                  </div>

                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      title={ad.isActive ? "Hide from pickers" : "Show in pickers"}
                      disabled={busyId === ad.id}
                      onClick={() => void toggle(ad)}
                      className="rounded-md p-2 text-zinc-500 hover:bg-zinc-800 hover:text-white"
                    >
                      {ad.isActive ? <Eye size={15} /> : <EyeOff size={15} />}
                    </button>
                    <button
                      type="button"
                      title="Delete"
                      disabled={busyId === ad.id}
                      onClick={() => void remove(ad)}
                      className="rounded-md p-2 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {uploading && (
        <UploadModal
          onClose={() => setUploading(false)}
          onSaved={async () => {
            setUploading(false);
            await load();
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// Upload: pick type and file, crop images, name, save
// ------------------------------------------------------------------

function UploadModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const [type, setType] = useState<UploadType>("L_SHAPE_IMAGE");
  const [file, setFile] = useState<File | null>(null);
  const [cropped, setCropped] = useState<Blob | null>(null);
  const [croppedUrl, setCroppedUrl] = useState("");
  const [video, setVideo] = useState<{ seconds: number; thumb: Blob | null } | null>(null);
  const [name, setName] = useState("");
  const [seconds, setSeconds] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isVideo = type === "VIDEO";

  useEffect(() => {
    if (!cropped) {
      setCroppedUrl("");
      return;
    }

    const url = URL.createObjectURL(cropped);
    setCroppedUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [cropped]);

  async function choose(chosen: File | null) {
    setError("");
    setCropped(null);
    setVideo(null);
    setFile(null);

    if (!chosen) {
      return;
    }

    const limit = (isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB) * 1024 * 1024;

    if (chosen.size > limit) {
      setError("That file is too large. The limit is " + (isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB) + " MB.");
      return;
    }

    setName((current) => current || chosen.name.replace(/\.[^.]+$/, ""));

    if (isVideo) {
      try {
        setVideo(await readVideo(chosen));
        setFile(chosen);
      } catch (readError) {
        setError(errorMessage(readError));
      }
      return;
    }

    setFile(chosen);
  }

  async function save() {
    if (!name.trim()) {
      setError("Give the ad a name.");
      return;
    }

    try {
      setBusy(true);
      setError("");

      if (isVideo) {
        if (!file || !video) return;

        const mediaUrl = await uploadToS3(file, file.name);
        const thumbnailUrl = video.thumb ? await uploadToS3(video.thumb, "thumb.jpg") : null;

        await api("/api/ads", {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            kind: "VIDEO",
            format: "FULLSCREEN",
            mediaUrl,
            thumbnailUrl,
            durationSeconds: video.seconds,
          }),
        });
      } else {
        if (!cropped) return;

        const count = Number(seconds);

        if (!Number.isInteger(count) || count < 1) {
          setError("Seconds on screen must be a whole number of at least 1.");
          return;
        }

        const mediaUrl = await uploadToS3(cropped, "ad.jpg");

        await api("/api/ads", {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            kind: "IMAGE",
            format: type === "L_SHAPE_IMAGE" ? "L_SHAPE" : "FULLSCREEN",
            mediaUrl,
            thumbnailUrl: mediaUrl,
            width: CROP_WIDTH,
            height: CROP_HEIGHT,
            durationSeconds: count,
          }),
        });
      }

      await onSaved();
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setBusy(false);
    }
  }

  const cropFile = !isVideo && !cropped ? file : null;
  const ready = isVideo ? !!video : !!cropped;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm">
      <div className="my-8 w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-6 py-4">
          <h2 className="text-lg font-semibold">Add ad</h2>
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg p-2 text-zinc-500 hover:text-white">
            <X size={19} />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {error && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>
          )}

          <div className="grid gap-2 sm:grid-cols-3">
            {TYPES.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                onClick={() => {
                  setType(item.id);
                  setFile(null);
                  setCropped(null);
                  setVideo(null);
                  setError("");
                }}
                className={
                  "rounded-lg border p-3 text-left " +
                  (type === item.id
                    ? "border-lime-400/40 bg-lime-400/10 text-lime-400"
                    : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700")
                }
              >
                {item.id === "VIDEO" ? <Film size={16} className="mb-2" /> : <ImageIcon size={16} className="mb-2" />}
                <span className="block text-xs font-semibold">{item.title}</span>
                <span className="mt-1 block text-[10px] text-zinc-600">{item.hint}</span>
              </button>
            ))}
          </div>

          {!file && (
            <label className="flex cursor-pointer flex-col items-center rounded-xl border border-dashed border-zinc-700 py-10 text-sm text-zinc-400 hover:border-lime-400/40">
              Choose {isVideo ? "an MP4 video" : "an image"}
              <input
                type="file"
                accept={isVideo ? "video/mp4,video/*" : "image/*"}
                className="hidden"
                onChange={(event) => void choose(event.target.files?.[0] ?? null)}
              />
            </label>
          )}

          {cropFile && (
            <ImageCropper
              file={cropFile}
              guide={type === "L_SHAPE_IMAGE"}
              onCancel={() => setFile(null)}
              onDone={(blob) => setCropped(blob)}
            />
          )}

          {ready && (
            <div className="space-y-4">
              {croppedUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={croppedUrl} alt="" className="aspect-video w-full rounded-lg border border-zinc-800 object-contain" />
              )}
              {video && <p className="text-xs text-zinc-400">Video length: {video.seconds} seconds (set automatically).</p>}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-400">Name</label>
                  <input value={name} onChange={(event) => setName(event.target.value)} className={inputClass} />
                </div>

                {!isVideo && (
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-400">Default seconds on screen</label>
                    <input
                      type="number"
                      min={1}
                      value={seconds}
                      onChange={(event) => setSeconds(event.target.value)}
                      className={inputClass}
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setFile(null);
                    setCropped(null);
                    setVideo(null);
                  }}
                  disabled={busy}
                  className="rounded-lg border border-zinc-800 px-4 py-2 text-sm text-zinc-400 hover:text-white"
                >
                  Choose another
                </button>
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={busy}
                  className="inline-flex items-center gap-2 rounded-lg bg-lime-400 px-5 py-2 text-sm font-semibold text-black hover:bg-lime-300 disabled:opacity-50"
                >
                  {busy && <Loader2 size={15} className="animate-spin" />}
                  {busy ? "Uploading..." : "Save ad"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}