"use client";
/**
 * The little camera mark next to a break's name wherever the name appears (top card, forecast drawer, starred chips, spot
 * list, spot page): amber, with the count when there is more than one camera. A button when it can open the webcam viewer
 * (the overview map), a link when it has to go there first (the spot page), else a plain mark.
 */
import Link from "next/link";
import "./cam-mark.css";

export const CAM_GLYPH = "M3.5 7h10a2 2 0 0 1 2 2v1.3l4.3-2.7a.6.6 0 0 1 .9.5v7.8a.6.6 0 0 1-.9.5l-4.3-2.7V15a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z";

export default function CamMark({ count, name, onClick, href, className = "", size = 12 }: {
  count: number; name: string; onClick?: () => void; href?: string; className?: string; size?: number;
}) {
  if (count <= 0) return null;
  const what = `${count === 1 ? "1 webcam" : `${count} webcams`} at ${name}`;
  const inner = <><svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d={CAM_GLYPH} /></svg>{count > 1 && <b>{count}</b>}</>;
  const cls = `nesurf-cammark${className ? ` ${className}` : ""}`;
  if (onClick) return <button type="button" className={cls} aria-label={`${what}: open`} title={`${what} · open`} onClick={onClick}>{inner}</button>;
  if (href) return <Link href={href} prefetch={false} className={cls} aria-label={`${what}: open on the map`} title={`${what} · open on the map`}>{inner}</Link>;
  return <span className={cls} role="img" aria-label={what} title={what}>{inner}</span>;
}
