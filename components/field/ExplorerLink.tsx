"use client";
import Link from "next/link";
import { fieldUrl, type Level, type Span } from "@/lib/fieldClock";
import Icon from "../feed/Icon";
import "./entry.css";

type Selection = {
  id: string;
  surf: boolean;
  at: number;
  anchor?: number;
  level?: Level;
  span?: Span;
  revision?: string;
  onOpen?: () => void;
};

/** Use the same place and selection as the chart. No GL or terrain
 * data is needed until the viewer actually enters the map. */
export default function ExplorerLink({ id, surf, at, anchor, level, span = "day", revision, onOpen }: Selection) {
  if (!Number.isFinite(at) || at <= 0) return null;
  const href = fieldUrl(id, surf, "terrain", at, span, level, anchor, revision);
  return (
    <Link prefetch={false} className="relief-open" href={href} onClick={onOpen}>
      <Icon name={surf ? "Surf" : "peak"} />
      {surf
        ? "Explore seafloor in 3D"
        : id === "big-snow-american-dream-nj"
          ? "Explore surrounding terrain"
          : "Explore mountain in 3D"}
      <Icon name="expand" />
    </Link>
  );
}
