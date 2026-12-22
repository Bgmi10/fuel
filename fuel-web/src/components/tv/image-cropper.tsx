"use client";

/**
 * Fixed 16:9 cropper (no dependencies). Drag to move, slider to zoom.
 * Output is exactly 1920x1080, the size the TV draws full screen.
 * With `guide`, a dashed box shows where the workout video will sit (top-right) so the
 * artwork can leave that area empty.
 */
import { useEffect, useRef, useState } from "react";

export const CROP_WIDTH = 1920;
export const CROP_HEIGHT = 1080;

interface Props {
  file: File;
  guide?: boolean;
  onCancel: () => void;
  onDone: (blob: Blob) => void;
}

export function ImageCropper({ file, guide = false, onCancel, onDone }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [src, setSrc] = useState("");
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [windowPercent, setWindowPercent] = useState(75);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      setImg(image);
      setSrc(url);
    };
    image.src = url;

    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const element = boxRef.current;

    if (!element) {
      return;
    }

    const observer = new ResizeObserver(([entry]) =>
      setBox({ w: entry.contentRect.width, h: entry.contentRect.height })
    );
    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  const iw = img?.naturalWidth ?? 1;
  const ih = img?.naturalHeight ?? 1;
  const base = box.w ? Math.max(box.w / iw, box.h / ih) : 1; // "cover" scale
  const scale = base * zoom;

  /** Keep the picture covering the whole box. */
  function clamp(p: { x: number; y: number }, s: number) {
    return {
      x: Math.min(0, Math.max(box.w - iw * s, p.x)),
      y: Math.min(0, Math.max(box.h - ih * s, p.y)),
    };
  }

  // Centre the picture when it loads or the box is resized.
  useEffect(() => {
    if (!img || !box.w) {
      return;
    }

    const s = Math.max(box.w / iw, box.h / ih) * zoom;
    setPos(clamp({ x: (box.w - iw * s) / 2, y: (box.h - ih * s) / 2 }, s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [img, box.w, box.h]);

  function changeZoom(next: number) {
    const centerX = (box.w / 2 - pos.x) / scale;
    const centerY = (box.h / 2 - pos.y) / scale;
    const nextScale = base * next;

    setPos(clamp({ x: box.w / 2 - centerX * nextScale, y: box.h / 2 - centerY * nextScale }, nextScale));
    setZoom(next);
  }

  function confirm() {
    if (!img) {
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = CROP_WIDTH;
    canvas.height = CROP_HEIGHT;

    const context = canvas.getContext("2d");

    if (!context) {
      return;
    }

    context.drawImage(img, -pos.x / scale, -pos.y / scale, box.w / scale, box.h / scale, 0, 0, CROP_WIDTH, CROP_HEIGHT);
    canvas.toBlob((blob) => blob && onDone(blob), "image/jpeg", 0.92);
  }

  return (
    <div className="space-y-3">
      <div
        ref={boxRef}
        className="relative aspect-video w-full cursor-grab touch-none overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 active:cursor-grabbing"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, px: pos.x, py: pos.y };
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          setPos(
            clamp(
              {
                x: drag.current.px + event.clientX - drag.current.x,
                y: drag.current.py + event.clientY - drag.current.y,
              },
              scale
            )
          );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        {src && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            draggable={false}
            className="pointer-events-none absolute left-0 top-0 select-none"
            style={{
              width: iw * scale,
              height: ih * scale,
              maxWidth: "none",
              transform: "translate(" + pos.x + "px, " + pos.y + "px)",
            }}
          />
        )}

        {guide && (
          <div
            className="pointer-events-none absolute right-0 top-0 flex items-center justify-center border-2 border-dashed border-lime-400 bg-lime-400/10"
            style={{ width: windowPercent + "%", height: windowPercent + "%" }}
          >
            <span className="rounded bg-black/70 px-2 py-1 text-[11px] font-semibold text-lime-300">
              Workout video shows here
            </span>
          </div>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-zinc-400">
          Zoom
          <input
            type="range"
            min={1}
            max={4}
            step={0.01}
            value={zoom}
            onChange={(event) => changeZoom(Number(event.target.value))}
            className="mt-1 w-full accent-lime-400"
          />
        </label>

        {guide && (
          <label className="text-xs text-zinc-400">
            Video window size ({windowPercent}%)
            <input
              type="range"
              min={50}
              max={90}
              step={1}
              value={windowPercent}
              onChange={(event) => setWindowPercent(Number(event.target.value))}
              className="mt-1 w-full accent-lime-400"
            />
          </label>
        )}
      </div>

      <p className="text-[11px] text-zinc-600">
        Drag to position. Saved at {CROP_WIDTH} x {CROP_HEIGHT}.
        {guide && " Keep the dashed area empty; the video shrinks into it. The size is set again on each broadcast."}
      </p>

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-zinc-800 px-4 py-2 text-sm text-zinc-400 hover:text-white"
        >
          Back
        </button>
        <button
          type="button"
          onClick={confirm}
          disabled={!img}
          className="rounded-lg bg-lime-400 px-4 py-2 text-sm font-semibold text-black hover:bg-lime-300 disabled:opacity-50"
        >
          Use this crop
        </button>
      </div>
    </div>
  );
}