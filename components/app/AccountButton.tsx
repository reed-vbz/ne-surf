"use client";
/**
 * Sign up: a placeholder for the free Nor’east account (Reed, 2026-10-17: a free account he can look at on his phone before
 * anything is built). Accounts don't exist yet: the sheet shows what signing up will look like and its buttons only say so;
 * nothing is sent or kept. Preview builds only (NEXT_PUBLIC_ACCOUNTS=preview at build time, and `next dev`); a production
 * build leaves it out. It takes the Install button's place in the bottom row once that is gone (installed, "Not now", or no
 * install offered), so the row never grows past three on a phone.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Glyph from "@/components/ui/Glyph";
import LogoMark from "@/components/brand/LogoMark";
import { currentWay, subscribe } from "./installState";
import "./app.css";

/** compiled in: on in preview builds and in `next dev`, off in production */
export const ACCOUNTS_PREVIEW = process.env.NEXT_PUBLIC_ACCOUNTS === "preview" || process.env.NODE_ENV === "development";

// the providers' own marks, drawn as their sign-in guidelines give them (not the app's glyph family, components/ui/Glyph.tsx)
const AppleMark = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);
const GoogleMark = () => (
  <svg width="17" height="17" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
    <path fill="#FF3D00" d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
    <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
    <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
  </svg>
);

export function AccountSheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tried, setTried] = useState(false);
  // the same native modal <dialog> as the Install steps (top layer, Escape, focus kept inside)
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  const close = () => ref.current?.close();
  return (
    <dialog ref={ref} className="nesurf-install nesurf-account" aria-labelledby="nesurf-account-title" onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="nesurf-install-card nesurf-glass">
        <div className="nesurf-install-head">
          <span className="nesurf-brand-mark" aria-hidden="true"><LogoMark size={30} /></span>
          <div>
            <span className="nesurf-account-soon">Coming soon</span>
            <h2 id="nesurf-account-title">Your free Nor’east account</h2>
            <p>Free, like the rest of Nor’east.</p>
          </div>
          <button type="button" className="nesurf-install-x hit44" aria-label="Close" onClick={close}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        <ul className="nesurf-account-perks">
          <li><span aria-hidden="true"><Glyph name="star" size={15} /></span><span><b>Your favorites everywhere</b>The spots and mountains you star, on your phone and your computer.</span></li>
          <li><span aria-hidden="true"><Glyph name="bell" size={15} /></span><span><b>A heads-up when it&rsquo;s on</b>Good surf at your break, new snow at your mountain.</span></li>
        </ul>
        <div className="nesurf-account-ways">
          <button type="button" className="nesurf-account-apple" onClick={() => setTried(true)}><AppleMark />Continue with Apple</button>
          <button type="button" className="nesurf-account-google" onClick={() => setTried(true)}><GoogleMark />Continue with Google</button>
          <button type="button" className="nesurf-account-email" onClick={() => setTried(true)}><Glyph name="mail" size={17} />Continue with email</button>
        </div>
        {tried && <p className="nesurf-install-note" role="status">Sign-up isn&rsquo;t open yet. Nothing was sent.</p>}
        <div className="nesurf-install-foot">
          <button type="button" className="nesurf-install-quiet" onClick={close}>Not now</button>
        </div>
      </div>
    </dialog>
  );
}

export default function AccountButton() {
  const install = useSyncExternalStore(subscribe, currentWay, () => null);
  const [open, setOpen] = useState(false);
  if (!ACCOUNTS_PREVIEW || install) return null;
  return (
    <>
      <button type="button" className="nesurf-dock-toggle nesurf-glass nesurf-account-pill" aria-label="Sign up free" aria-haspopup="dialog" style={{ position: "static" }}
        onClick={() => setOpen(true)}>
        <Glyph name="account" size={13} />
        <span>Sign up<span className="nesurf-account-free"> free</span></span>
      </button>
      {open && <AccountSheet onClose={() => setOpen(false)} />}
    </>
  );
}
