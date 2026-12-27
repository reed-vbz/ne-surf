"use client";

import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { cropWindow, decodePhoto, encodePhoto, initialFrame, photoSide } from "@/lib/crew/photo";
import { preparePhoto } from "@/lib/platform/crew";
import Icon from "@/components/feed/Icon";
import styles from "./profile.module.css";

export interface PhotoHandle { pixels(): string | null | undefined }

export default function PhotoEditor({ photo, initials, changed, busy, setLoading, ref }: {
  photo: string | null; initials: string; changed: () => void; busy: boolean;
  setLoading: (loading: boolean) => void; ref: Ref<PhotoHandle>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; width: number } | null>(null);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [frame, setFrame] = useState(initialFrame);
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState("");
  const hasPhoto = !!source || (!!photo && !removed);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    if (source) {
      const crop = cropWindow(source.width, source.height, frame);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source, crop.left, crop.top, crop.size, crop.size, 0, 0, photoSide, photoSide);
    } else if (photo && !removed) {
      const pixels = ctx.createImageData(photoSide, photoSide);
      pixels.data.set(decodePhoto(photo));
      ctx.putImageData(pixels, 0, 0);
    } else ctx.clearRect(0, 0, photoSide, photoSide);
  }, [source, photo, frame, removed]);

  // Skip unchanged images and never encode full-resolution camera files.
  useImperativeHandle(ref, () => ({
    pixels() {
      if (removed) return null;
      if (!source) return undefined;
      const ctx = canvas.current?.getContext("2d");
      if (!ctx) throw new Error("Choose a smaller photo and try again.");
      return encodePhoto(ctx.getImageData(0, 0, photoSide, photoSide).data);
    },
  }), [source, removed]);

  async function choose(file: File) {
    setLoading(true);
    setError("");
    try {
      const next = await preparePhoto(file);
      setRemoved(false);
      setSource(next);
      setFrame(initialFrame);
      changed();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please choose another photo.");
    } finally {
      setLoading(false);
    }
  }
  function move(dx: number, dy: number, zoom?: number) {
    if (!source || busy) return;
    setFrame(f => {
      const z = zoom ?? f.zoom;
      const size = Math.min(source.width, source.height) / z;
      const clamp = (v: number, n: number) => Math.max(-n, Math.min(n, v));
      return { zoom: z, x: clamp(f.x * z / f.zoom + dx, (source.width / size - 1) / 2),
        y: clamp(f.y * z / f.zoom + dy, (source.height / size - 1) / 2) };
    });
    changed();
  }
  return (
    <div className={styles.photo}>
      <div className={styles.avatar} data-editing={source ? "" : undefined}>
        {!hasPhoto && <span aria-hidden="true">{initials}</span>}
        <canvas ref={canvas} width={photoSide} height={photoSide} hidden={!hasPhoto}
          role="img" aria-label={source ? "Photo crop. Drag or use the arrow keys to position." : "Profile photo"}
          tabIndex={source ? 0 : undefined}
          onPointerDown={e => {
            if (!source || busy || !e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, width: e.currentTarget.clientWidth };
          }}
          onPointerMove={e => {
            const p = drag.current;
            if (!p || p.id !== e.pointerId) return;
            move((e.clientX - p.x) / p.width, (e.clientY - p.y) / p.width);
            p.x = e.clientX;
            p.y = e.clientY;
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onKeyDown={e => {
            if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            move(e.key === "ArrowRight" ? .04 : e.key === "ArrowLeft" ? -.04 : 0,
              e.key === "ArrowDown" ? .04 : e.key === "ArrowUp" ? -.04 : 0);
          }} />
      </div>
      <div className={styles.photoActions}>
        <input hidden type="file" ref={input} aria-label="Upload profile photo"
          accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif"
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void choose(file);
          }} />
        <button type="button" className={styles.change} disabled={busy} onClick={() => input.current?.click()}>
          <Icon name="cam" />{hasPhoto ? "Change photo" : "Add photo"}
        </button>
        {hasPhoto && <button type="button" className="link" disabled={busy} onClick={() => {
          setRemoved(true); setSource(null); setError(""); changed();
        }}>Remove photo</button>}
        {photo && removed && <button type="button" className="link" disabled={busy} onClick={() => {
          setRemoved(false); changed();
        }}>Undo removal</button>}
      </div>
      {source && <div className={styles.crop}>
        <label>Zoom<input type="range" aria-label="Photo zoom" min={1} max={3} step={.02} value={frame.zoom}
          disabled={busy} onChange={e => move(0, 0, Number(e.target.value))} /></label>
        <span>Drag your photo to position it.</span>
      </div>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
