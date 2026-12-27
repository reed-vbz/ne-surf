import { useEffect, useId, useRef, useState } from "react";
import Icon from "../feed/Icon";
import type { Trails } from "./trails";

type Props = { choices: Trails["choices"]; run: string; choose: (name: string) => void };

export default function TrailPicker({ choices, run, choose }: Props) {
  const [open, toggle] = useState(false);
  const [query, search] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  function close() {
    toggle(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) toggle(false);
    }
    document.addEventListener("pointerdown", outside, true);
    function keyboard(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.key === "Tab") {
        const root = panel.current;
        requestAnimationFrame(() => {
          if (root === panel.current && !root?.contains(document.activeElement)) toggle(false);
        });
      }
    }
    document.addEventListener("keydown", keyboard);
    if (window.matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keyboard);
    };
  }, [open]);

  const text = query.trim().toLowerCase();
  const results = text
    ? choices.filter(t => (t.name + " " + t.grade).toLowerCase().includes(text))
    : [{ name: "", grade: "" }, ...choices];

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="trail-trigger"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={"Highlight ski trail, " + (run || "All trails")}
        onClick={() => { search(""); toggle(!open); }}
      >
        <span>{run || "All trails"}</span><Icon name="down" />
      </button>
      {open && (
        <div
          className="trail-picker"
          ref={panel}
          id={id}
          role="group"
          aria-label="Ski trails"
          onKeyDown={e => {
            if (e.key === "Enter" && e.target === field.current && results.length) {
              e.preventDefault();
              choose(results[0].name);
              close();
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("input,button"));
            const i = items.indexOf(e.target as HTMLElement);
            items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
          }}
        >
          <label className="trail-search">
            <Icon name="find" />
            <input ref={field} type="search" aria-label="Find a trail" placeholder="Find a trail"
              value={query} onChange={e => search(e.target.value)} autoComplete="off" />
          </label>
          <div className="trail-options">
            {results.length === 0 && <div role="status">No matching trails</div>}
            {results.map(({ name, grade }) => (
              <button key={name} type="button" aria-current={run === name}
                onClick={() => { choose(name); close(); }}>
                {name ? <i aria-hidden="true" data-grade={grade} /> : <Icon name="layers" />}
                <span>{name || "All trails"}</span>
                <small>{name ? grade || "Unrated" : choices.length + " named"}</small>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
