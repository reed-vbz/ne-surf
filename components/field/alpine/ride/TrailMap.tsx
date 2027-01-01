"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { elevationText } from "../../series";
import type { Unit } from "@/lib/units";
import { relief } from "../locator.mjs";
import { mapFrame, trailAt } from "./atlas";
import type { Line } from "./course";
import type { Player } from "./play";
import type { Locker } from "./locker";
import { Symbol as Glyph } from "./symbols";
import ui from "./ride.module.css";

type Props = { game: Player; unit: Unit; locker: Locker; close: () => void };
type Frame = ReturnType<typeof mapFrame>;

function TrailChart({
  game,
  selected,
  seen,
  choose,
  close,
}: {
  game: Player;
  close: boolean;
  selected: Line;
  seen: Set<string>;
  choose: (line: Line) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<Frame | null>(null);
  const reliefCache = useRef<{
    image: HTMLCanvasElement;
    scope: Line | null;
    width: number;
    height: number;
  } | null>(null);
  const scope = close ? selected : null;
  useLayoutEffect(() => {
    const el = canvas.current!,
      ctx = el.getContext("2d");
    if (!ctx) return;
    function draw(c: CanvasRenderingContext2D) {
      const { width: w, height: h } = el.getBoundingClientRect();
      if (w < 1 || h < 1) return;
      const d = Math.min(devicePixelRatio, 2.5, Math.sqrt(2000000 / (w * h)));
      const width = Math.round(w * d),
        height = Math.round(h * d);
      if (el.width !== width) el.width = width;
      if (el.height !== height) el.height = height;
      const projection = mapFrame(scope ? [scope] : game.lines, w, h);
      frame.current = projection;
      const { px, py } = projection;
      c.setTransform(d, 0, 0, d, 0, 0);
      // Use the existing north-up terrain relief, preserving one small
      // cached tile as the user picks other runs. No second GL surface.
      const size = Math.max(w, h);
      let tile = reliefCache.current;
      if (!tile || tile.width !== width || tile.height !== height || tile.scope !== scope) {
        const image = document.createElement("canvas");
        const ink = image.getContext("2d");
        if (!ink) return;
        const pixels = relief(ink, game.model, projection);
        image.width = pixels.width;
        image.height = pixels.height;
        ink.putImageData(pixels, 0, 0);
        tile = reliefCache.current = { image, width, height, scope };
      }
      c.drawImage(tile.image, (w - size) * 0.5, (h - size) * 0.5, size, size);
      c.fillStyle = "rgba(6,16,27,.24)";
      c.fillRect(0, 0, w, h);
      c.lineCap = "round";
      c.lineJoin = "round";
      c.beginPath();
      for (const [, path] of game.model.lifts) {
        for (let i = 0; i < path.length; i += 2) {
          const x = px(path[i]),
            y = py(path[i + 1]);
          if (i) c.lineTo(x, y);
          else c.moveTo(x, y);
        }
      }
      c.strokeStyle = "#73a2bd";
      c.lineWidth = 1;
      c.setLineDash([4, 5]);
      c.stroke();
      c.setLineDash([]);
      function trace(line: Line) {
        c.moveTo(px(line.start[0]), py(line.start[1]));
        for (const [x, y] of line.path) c.lineTo(px(x), py(y));
      }
      for (const done of [false, true]) {
        c.beginPath();
        for (const line of game.lines) if (seen.has(line.key) === done) trace(line);
        c.strokeStyle = done ? "#94dcff" : "#c6dfef9e";
        c.lineWidth = done ? 2.5 : 1.35;
        c.stroke();
      }
      c.beginPath();
      trace(selected);
      c.strokeStyle = "#0b1524";
      c.lineWidth = 7;
      c.stroke();
      c.strokeStyle = "#ff995d";
      c.lineWidth = 3.5;
      c.stroke();
      for (const [x, y] of [selected.start, selected.end]) {
        const start = x === selected.start[0] && y === selected.start[1];
        c.beginPath();
        if (start) c.arc(px(x), py(y), 5.5, 0, 2 * Math.PI);
        else c.rect(px(x) - 4, py(y) - 4, 8, 8);
        c.strokeStyle = "#08131c";
        c.lineWidth = 3;
        c.stroke();
        c.fillStyle = start ? "#fff" : "#ff985d";
        c.fill();
      }
    }
    draw(ctx);
    const observer = new ResizeObserver(() => draw(ctx));
    observer.observe(el);
    return () => observer.disconnect();
  }, [game, scope, selected, seen]);

  return (
    <div className={ui.chart}>
      <canvas
        ref={canvas}
        aria-label="Trail network. Choose a line on the map or from the list."
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const map = frame.current;
          if (!map) return;
          const [x, y] = map.ground(e.clientX - rect.left, e.clientY - rect.top);
          const match = trailAt(game.lines, x, y, 17 / map.scale, selected);
          if (match) choose(match);
        }}
      />
      <span aria-hidden="true">↑ N</span>
    </div>
  );
}

export default function TrailMap({ game, locker, unit, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [selected, highlight] = useState(game.run.course.line);
  const [text, search] = useState("");
  const [fresh, freshOnly] = useState(false);
  const [zoom, focusMap] = useState(false);
  const seen = useMemo(() => new Set(locker.book?.bests.map((b) => b.course)), [locker.book]);
  const lines = useMemo(() => [game.top, ...game.lines.filter((l) => l !== game.top)], [game]);
  const words = text.toLowerCase().split(/\s+/);
  const matches = lines.filter(
    (l) =>
      (!fresh || !seen.has(l.key)) &&
      words.every((w) =>
        (l.label + " " + l.grade + (l === game.top ? " summit" : "")).toLowerCase().includes(w),
      ),
  );
  const focus = useRef(true);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  useLayoutEffect(() => {
    const view = list.current!;
    if (focus.current) {
      focus.current = false;
      const row = view.querySelector<HTMLElement>("[aria-pressed=true]");
      row?.scrollIntoView({ block: "nearest" });
    } else if (view.dataset.filter !== text + fresh) view.scrollTop = 0;
    view.dataset.filter = text + fresh;
  }, [text, fresh, selected]);
  function onMap(line: Line) {
    search("");
    freshOnly(false);
    focus.current = true;
    highlight(line);
    if (selected === line)
      list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
  }
  return (
    <dialog
      className={ui.atlas}
      aria-label="Trail map"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <header>
        <div>
          <span className={ui.eyebrow} title={game.name}>{game.label}</span>
          <h2>Trail map</h2>
        </div>
        <button
          className={ui.icon}
          style={{ marginLeft: "auto" }}
          aria-label={zoom ? "Fit mountain" : "Fit selected trail"}
          aria-pressed={zoom}
          onClick={() => focusMap(!zoom)}
        >
          <Glyph name={zoom ? "summit" : "view"} />
        </button>
        <button className={ui.icon} aria-label="Close trail map" onClick={close}>
          <Glyph name="close" />
        </button>
      </header>
      <div className={ui.atlasBody}>
        <TrailChart game={game} seen={seen} close={zoom} selected={selected} choose={onMap} />
        <div className={ui.roster}>
          <div>
            <input
              value={text}
              aria-label="Search trails"
              type="search"
              placeholder="Trail or difficulty"
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => search(e.target.value)}
            />
            {locker.book && (
              <button className={ui.pill} aria-pressed={fresh} onClick={() => freshOnly(!fresh)}>
                Unridden
              </button>
            )}
          </div>
          <small className={ui.mapKey}>
            <span>
              {matches.length} {matches.length === 1 ? "line" : "lines"}
              {locker.book ? " · " + seen.size + " ridden" : ""}
            </span>{" "}
            <span>
              ● Start &nbsp; <i>■</i> Finish
            </span>
          </small>
          <div className={ui.choices} ref={list}>
            {matches.map((l) => (
              <button key={l.key} aria-pressed={selected === l} onClick={() => highlight(l)}>
                {seen.has(l.key) ? (
                  <Glyph name="tick" />
                ) : (
                  <Glyph name={l === game.top ? "summit" : "route"} />
                )}
                <span>
                  {l.label}
                  <small>
                    {l.grade || "Mapped trail"}
                    {l === game.top ? " · Summit start" : ""}
                  </small>
                </span>
                <b>{elevationText(l.length, unit)}</b>
              </button>
            ))}
            {!matches.length && (
              <button
                onClick={() => {
                  search("");
                  freshOnly(false);
                }}
              >
                No matches · Show all
              </button>
            )}
          </div>
        </div>
      </div>
      <footer>
        <div aria-live="polite">
          <strong>{selected.label}</strong>
          <small>
            {elevationText(selected.length, unit)} long · {elevationText(selected.drop, unit)} drop
          </small>
        </div>
        <button
          className={ui.secondary + " " + ui.mapFly}
          aria-label="Fly over selected trail"
          onClick={() => {
            game.pick(selected);
            close();
            game.fly();
          }}
        >
          <Glyph name="flight" />
          <span>Fly over</span>
        </button>
        <button
          className={ui.primary}
          onClick={() => {
            game.pick(selected);
            close();
          }}
        >
          Use trail <Glyph name="forward" />
        </button>
      </footer>
    </dialog>
  );
}
