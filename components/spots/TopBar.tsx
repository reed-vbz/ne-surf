"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import LogoMark from "@/components/brand/LogoMark";
import { toggleStar, useStars } from "@/lib/stars";
import { setUnit, useUnit } from "@/lib/units";
import CamMark from "@/components/screen/CamMark";
import "./spot-page.css";
import "./toolbar.css";

type Props = { spotId?: string; mountainId?: string; place?: string; cams?: number };
export default function TopBar({ spotId, mountainId, place, cams = 0 }: Props) {
  const id = mountainId || spotId;
  const mapHref = mountainId
    ? `/?snow=1&m=${encodeURIComponent(mountainId)}`
    : spotId
      ? `/?spot=${encodeURIComponent(spotId)}`
      : "/?map=1";
  const more = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (more.current?.open && !more.current.contains(event.target as Node)) more.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, []);
  function closeMenu() {
    if (!more.current) return;
    more.current.open = false;
    more.current.querySelector("summary")?.focus();
  }
  const stars = useStars();
  const unit = useUnit();
  const [toast, setToast] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = (msg: string) => {
    setToast(msg);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 2200);
  };
  const share = async () => {
    const url = window.location.href,
      title = place ? `${place} ${mountainId ? "snow" : "surf"} forecast — Nor’easter` : document.title;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      say("Link copied");
    } catch (e) {
      if ((e as { name?: string })?.name !== "AbortError") say("Could not share");
    }
  };
  const starred = !!id && stars.includes(id);

  return (
    <nav className="report-nav" aria-label="Forecast navigation">
      <Link href={mapHref} aria-label={mountainId ? "Back to the snow map" : "Back to the map"}>
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m9 4-6 6 6 6M3 10h14" />
        </svg>
        Map
      </Link>
      <span className="rn-divider" />
      <Link href="/" prefetch={false} aria-label="Back to my feed">
        <LogoMark size={21} />
        Feed
      </Link>
      {id && (
        <>
          <div className="rn-space" />
          {cams > 0 && (
            <CamMark
              size={19}
              count={cams}
              name={place?.split(" (")[0] ?? "this location"}
              href={`${mapHref}&cams=1`}
            />
          )}
          <button
            type="button"
            aria-pressed={starred}
            aria-label={
              mountainId
                ? starred
                  ? "Remove mountain from my feed"
                  : "Save mountain to my feed"
                : starred
                  ? "Remove from starred breaks"
                  : "Star this break"
            }
            onClick={() => toggleStar(id)}
          >
            <svg
              width="21"
              height="21"
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill={starred ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            >
              <path d="M12 2.8 L14.9 8.9 L21.5 9.7 L16.7 14.3 L18 21 L12 17.7 L6 21 L7.3 14.3 L2.5 9.7 L9.1 8.9 Z" />
            </svg>
          </button>
          <details
            ref={more}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeMenu();
            }}
          >
            <summary aria-label="More forecast options">
              <svg width="21" height="21" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <circle cx="4" cy="10" r="1.6" />
                <circle cx="10" cy="10" r="1.6" />
                <circle cx="16" cy="10" r="1.6" />
              </svg>
            </summary>
            <div className="rn-panel">
              <button
                type="button"
                onClick={() => {
                  closeMenu();
                  void share();
                }}
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 3v12M8 7l4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
                </svg>
                Share this forecast
              </button>
              {spotId && (
                <div role="group" aria-label="Height unit">
                  Height{" "}
                  {(["ft", "m"] as const).map((u) => (
                    <button type="button" key={u} aria-pressed={unit === u} onClick={() => setUnit(u)}>
                      {u}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </details>
        </>
      )}
      <div
        className="sp-toast nesurf-glass"
        role="status"
        aria-live="polite"
        data-show={toast ? "" : undefined}
      >
        {toast}
      </div>
    </nav>
  );
}
