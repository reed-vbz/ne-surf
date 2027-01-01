"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { elevationText } from "../../series";
import type { Unit } from "@/lib/units";
import { relief } from "../locator.mjs";
import { liftAt, mapFrame, trailAt } from "./atlas";
import type { Line, Start } from "./course";
import type { Player } from "./play";
import type { Locker } from "./locker";
import { Symbol as Glyph } from "./symbols";
import ui from "./ride.module.css";

type Props = { game: Player; unit: Unit; locker: Locker; startAt: "trails" | "lifts"; close: () => void };
type Frame = ReturnType<typeof mapFrame>;

function revealSelection(list: HTMLElement) {
  const row = list.querySelector<HTMLElement>("[aria-pressed=true]");
  if (!row) return;
  const view = list.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  // Scroll only the options. Safari can otherwise pan the whole document
  // and leave controls behind its top toolbar after dismissing the keyboard.
  if (item.top < view.top) list.scrollTop += item.top - view.top;
  else if (item.bottom > view.bottom) list.scrollTop += item.bottom - view.bottom;
}

function TrailChart({
  game,
  selected,
  seen,
  choose,
  close,
}: {
  game: Player;
  close: boolean;
  selected: Start;
  seen: Set<string>;
  choose: (line: Start) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<Frame | null>(null);
  const reliefCache = useRef<{
    image: HTMLCanvasElement;
    frame: Frame;
    width: number;
    height: number;
  } | null>(null);
  const course = game.preview(selected);
  const route = course.line;
  const scope = close ? route : null;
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
      const projection = scope
        ? mapFrame([scope], w, h, [selected.start])
        : mapFrame(
            course.descent?.simulated ? [...game.lines, route] : game.lines,
            w,
            h,
            game.lifts.flatMap((l) => [l.start, l.bottom]),
          );
      frame.current = projection;
      const { px, py } = projection;
      c.setTransform(d, 0, 0, d, 0, 0);
      // Use the existing north-up terrain relief, preserving one small
      // cached tile as the user picks other runs. No second GL surface.
      const size = Math.max(w, h);
      let tile = reliefCache.current;
      if (
        !tile ||
        tile.width !== width ||
        tile.height !== height ||
        tile.frame.x !== projection.x ||
        tile.frame.y !== projection.y ||
        tile.frame.span !== projection.span
      ) {
        const image = document.createElement("canvas");
        const ink = image.getContext("2d");
        if (!ink) return;
        const pixels = relief(ink, game.model, projection);
        image.width = pixels.width;
        image.height = pixels.height;
        ink.putImageData(pixels, 0, 0);
        tile = reliefCache.current = { image, width, height, frame: projection };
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
      trace(route);
      c.strokeStyle = "#0b1524";
      c.lineWidth = 7;
      c.stroke();
      c.strokeStyle = "#ff995d";
      c.lineWidth = 3.5;
      c.stroke();
      if (course.descent?.simulated) {
        const { legs } = course.descent;
        c.beginPath();
        for (const [i, leg] of legs.entries()) {
          if (leg.line) continue;
          const a = course.sample(leg.at),
            b = course.sample(legs[i + 1]?.at ?? route.length);
          c.moveTo(px(a.x), py(a.y));
          c.lineTo(px(b.x), py(b.y));
        }
        c.strokeStyle = "#101b24";
        c.lineWidth = 4;
        c.setLineDash([3, 6]);
        c.stroke();
        c.setLineDash([]);
      }
      if ("kind" in selected) {
        for (const lift of game.lifts) {
          const x = px(lift.start[0]),
            y = py(lift.start[1]);
          if (lift === selected) continue;
          c.beginPath();
          c.arc(x, y, 5, 0, Math.PI * 2);
          c.fillStyle = "#0a1923";
          c.fill();
          c.strokeStyle = "#b7e6ff";
          c.lineWidth = 2;
          c.stroke();
        }
        c.beginPath();
        c.arc(px(selected.start[0]), py(selected.start[1]), 10, 0, Math.PI * 2);
        c.fillStyle = "#ff985d";
        c.fill();
      }
      for (const [x, y] of [selected.start, route.end]) {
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
  }, [game, scope, selected, seen, course, route]);

  return (
    <div className={ui.chart}>
      <canvas
        ref={canvas}
        aria-label={
          "kind" in selected
            ? "Choose a lift top on the map or from the list."
            : "Trail network. Choose a line on the map or from the list."
        }
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const map = frame.current;
          if (!map) return;
          const [x, y] = map.ground(e.clientX - rect.left, e.clientY - rect.top);
          const match =
            "kind" in selected
              ? liftAt(game.lifts, x, y, 23 / map.scale, selected)
              : trailAt(game.lines, x, y, 17 / map.scale, selected);
          if (match) choose(match);
        }}
      />
      <span aria-hidden="true">↑ N</span>
    </div>
  );
}

export default function TrailMap({ game, locker, unit, close, startAt }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const initialTrail =
    "kind" in game.launch
      ? (game.run.course.descent?.legs.find((l) => l.line)?.line ?? game.top)
      : game.launch;
  const [trail, rememberTrail] = useState(initialTrail);
  const [lift, rememberLift] = useState("kind" in game.launch ? game.launch : game.lifts[0]);
  const [lifts, showLifts] = useState(startAt === "lifts" && !!lift);
  const selected = lifts ? lift : trail;
  function highlight(line: Start) {
    if ("kind" in line) rememberLift(line);
    else rememberTrail(line);
    showLifts("kind" in line);
  }
  const course = game.preview(selected);
  const [text, search] = useState("");
  const [fresh, freshOnly] = useState(false);
  const [zoom, focusMap] = useState(false);
  const seen = useMemo(() => new Set(locker.book?.bests.map((b) => b.course)), [locker.book]);
  const lines = useMemo(() => [game.top, ...game.lines.filter((l) => l !== game.top)], [game]);
  const words = text.toLowerCase().split(/\s+/);
  const options: Start[] = lifts ? game.lifts : lines;
  const matches = options.filter(
    (l) =>
      (!fresh || !seen.has(l.key)) &&
      words.every((w) =>
        (l.label + " " + ("kind" in l ? l.kind : l.grade) + (l === game.top ? " summit" : ""))
          .toLowerCase()
          .includes(w),
      ),
  );
  const focus = useRef(true);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    const view = list.current!;
    panel.showModal();
    // The folded Duo fits only a few rows below the map. Keep the current
    // selection in view when the keyboard, hinge or toolbars resize it.
    const observer = new ResizeObserver(() => revealSelection(view));
    observer.observe(view);
    const viewport = window.visualViewport;
    const resize = () => {
      const keyboard =
        viewport && Math.abs(viewport.scale - 1) < 0.01 && window.innerHeight - viewport.height > 120;
      if (keyboard) panel.dataset.keyboard = viewport.height < 370 ? "short" : "open";
      else delete panel.dataset.keyboard;
      panel.style.setProperty("--view-top", keyboard ? viewport.offsetTop + "px" : "");
      panel.style.setProperty("--view-height", keyboard ? viewport.height + "px" : "");
    };
    resize();
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
      panel.close();
    };
  }, []);
  useLayoutEffect(() => {
    const view = list.current!;
    if (focus.current) {
      focus.current = false;
      revealSelection(view);
    } else if (view.dataset.filter !== text + fresh) view.scrollTop = 0;
    view.dataset.filter = text + fresh;
  }, [text, fresh, selected]);
  function onMap(line: Start) {
    search("");
    freshOnly(false);
    focus.current = true;
    highlight(line);
    if (selected === line && list.current) revealSelection(list.current);
  }
  return (
    <dialog
      className={ui.atlas}
      data-lifts={lifts || undefined}
      aria-label="Trail map"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <header>
        <div className={lift ? ui.mapTitle : undefined}>
          <span className={ui.eyebrow} title={game.name}>
            {game.label}
          </span>
          <h2>{lifts ? "Lift tops" : "Trail map"}</h2>
        </div>
        {lift && (
          <div className={ui.tabs + " " + ui.startTabs} role="group" aria-label="Choose a starting point">
            <button
              aria-pressed={!lifts}
              onClick={() => {
                if (lifts) onMap(trail);
              }}
            >
              <Glyph name="route" />
              Trails
            </button>
            <button
              aria-pressed={lifts}
              onClick={() => {
                if (!lifts) onMap(lift);
              }}
            >
              <Glyph name="lift" />
              Lifts
            </button>
          </div>
        )}
        <button
          className={ui.icon}
          style={{ marginLeft: "auto" }}
          aria-label={zoom ? "Fit mountain" : lifts ? "Fit selected descent" : "Fit selected trail"}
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
              aria-label={lifts ? "Search lifts" : "Search trails"}
              type="search"
              enterKeyHint="done"
              placeholder={lifts ? "Lift name or type" : "Trail or difficulty"}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (matches.length === 1) highlight(matches[0]);
                e.currentTarget.blur();
              }}
            />
            {locker.book && !lifts && (
              <button className={ui.pill} aria-pressed={fresh} onClick={() => freshOnly(!fresh)}>
                Unridden
              </button>
            )}
            <button
              className={ui.pill + " " + ui.doneSearch}
              aria-label="Dismiss keyboard"
              onClick={() => dialog.current?.querySelector("input")?.blur()}
            >
              Done
            </button>
          </div>
          <small className={ui.mapKey}>
            <span>
              {matches.length}{" "}
              {lifts ? (matches.length === 1 ? "lift" : "lifts") : matches.length === 1 ? "line" : "lines"}
              {locker.book && !lifts ? " · " + seen.size + " ridden" : ""}
            </span>{" "}
            <span>
              ● {lifts ? "Lift top" : "Start"} &nbsp; <i>■</i> {course.descent?.base ? "Base" : "Finish"}
            </span>
          </small>
          <div className={ui.choices} ref={list}>
            {matches.map((l) => (
              <button
                key={l.key}
                aria-pressed={selected === l}
                onClick={() => {
                  dialog.current?.querySelector("input")?.blur();
                  highlight(l);
                }}
              >
                {seen.has(l.key) ? (
                  <Glyph name="tick" />
                ) : (
                  <Glyph name={"kind" in l ? "lift" : l === game.top ? "summit" : "route"} />
                )}
                <span>
                  {l.label}
                  <small>
                    {"kind" in l ? l.kind + " · Top" : l.grade || "Mapped trail"}
                    {l === game.top ? " · Summit start" : ""}
                  </small>
                </span>
                <b>{elevationText("kind" in l ? l.start[2] : l.length, unit)}</b>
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
            {elevationText(course.line.length, unit)} long · {elevationText(course.line.drop, unit)} drop
            {course.descent?.simulated && " · Simulated links"}
          </small>
        </div>
        <button
          className={ui.secondary + " " + ui.mapFly}
          aria-label={lifts ? "Fly over from lift top" : "Fly over selected trail"}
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
          {lifts ? "Use lift" : "Use trail"} <Glyph name="forward" />
        </button>
      </footer>
    </dialog>
  );
}
