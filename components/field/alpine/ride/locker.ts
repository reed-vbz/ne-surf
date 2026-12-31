import { useCallback, useEffect, useRef, useState } from "react";
import { rideProfile, RiderError } from "@/lib/platform/ride";
import { recheckMember } from "@/lib/stars";
import { improves, type Outfit, type PersonalBest, type RiderProfile } from "@/lib/crew/rider";
import type { Player } from "./play";

const record = (p: RiderProfile, b: PersonalBest) =>
  p.bests.find((x) => x.sport === b.sport && x.course === b.course && x.mode === b.mode);

// Mounted once per verified account binding. Late replies cannot put a
// rider, draft or record on a different member's screen.
export function useLocker(binding: string | undefined, game: Player | null) {
  const [book, setBook] = useState<RiderProfile | null>(null);
  const [message, say] = useState(binding ? "Loading rider" : "Guest ride");
  const [retry, offer] = useState(false);
  const [newBest, award] = useState(false);
  const profile = useRef<RiderProfile | null>(null);
  const changed = useRef(false);
  const pending = useRef<PersonalBest[]>([]);
  const dirty = useRef<Outfit | null>(null);
  const working = useRef(false);
  const active = useRef(false);
  const autosave = useRef<number>(0);
  const flush = useCallback(async () => {
    if (!binding || !game || working.current || !active.current) return;
    working.current = true;
    offer(false);
    let wrote = false;
    try {
      const mountain = game.id;
      if (!profile.current) {
        const data = await rideProfile(binding, { action: "load", mountain });
        // A very fast change + exit can beat the initial profile read. Finish
        // already committed work only with the original session and member
        // guards. Never update the abandoned renderer or another account.
        if (!active.current && !dirty.current && !pending.current.length) return;
        profile.current = data;
        if (active.current) {
          setBook(data);
          if (!changed.current && !dirty.current && game.run.phase === "ready" && data.outfit)
            game.equip(data.outfit);
        }
      }
      while (pending.current.length || dirty.current) {
        if (active.current) say("Saving…");
        const current: RiderProfile = profile.current!;
        const result = pending.current[0];
        const outfit = dirty.current;
        const data = await rideProfile(
          binding,
          result
            ? { action: "finish", mountain, result }
            : { action: "equip", mountain, revision: current.revision, outfit: outfit! },
          current.member,
        );
        if (result) {
          pending.current.shift();
          const saved = record(data, result);
          if (active.current && game.result === result)
            award(
              improves(result, record(current, result)) &&
                saved?.timeMs === result.timeMs &&
                saved.points === result.points,
            );
        } else if (dirty.current === outfit) dirty.current = null;
        profile.current = data;
        if (active.current) setBook(data);
        wrote = true;
      }
      if (active.current)
        say(
          wrote
            ? "Saved to profile"
            : profile.current.trails === 1
              ? "1 trail ridden"
              : profile.current.trails + " trails ridden",
        );
    } catch (e) {
      if (!active.current) return;
      if (e instanceof RiderError && (e.status === 401 || e.status === 412)) {
        // Both guards are checked by the API. Drop local work if the
        // browser cookie or profile has changed since the run started.
        pending.current = [];
        dirty.current = null;
        recheckMember(binding);
        return;
      }
      if (e instanceof RiderError && e.status === 409) {
        dirty.current = null;
        changed.current = false;
        const owner = profile.current?.member;
        try {
          const fresh = await rideProfile(binding, { action: "load", mountain: game.id }, owner);
          if (!active.current) return;
          profile.current = fresh;
          setBook(fresh);
          if (!changed.current && game.run.phase === "ready" && fresh.outfit) game.equip(fresh.outfit);
          say("Rider changed on another device");
          if (pending.current.length) offer(true);
          return;
        } catch {
          if (!active.current) return;
          say("Outfit changed. Reopen Ride.");
          return;
        }
      }
      if (e instanceof RiderError && e.status === 404) {
        say("Set up profile");
        return;
      }
      offer(true);
      say("Unsynced · Retry");
    } finally {
      working.current = false;
    }
  }, [game, binding]);
  useEffect(() => {
    if (!game) return;
    active.current = true;
    void Promise.resolve().then(flush);
    window.addEventListener("online", flush);
    return () => {
      active.current = false;
      window.clearTimeout(autosave.current);
      window.removeEventListener("online", flush);
    };
  }, [flush, game]);
  const commit = () => {
    window.clearTimeout(autosave.current);
    if (!binding || !game || !changed.current) return;
    dirty.current = game.outfit;
    changed.current = false;
    void flush();
  };
  const equip = (o: Outfit) => {
    game?.equip(o);
    if (!binding) return;
    changed.current = true;
    window.clearTimeout(autosave.current);
    autosave.current = window.setTimeout(commit, 525);
  };
  const finish = useCallback(
    (result: PersonalBest) => {
      award(false);
      if (!binding) return;
      pending.current.push(result);
      void flush();
    },
    [binding, flush],
  );
  return { book, message, newBest, retry, flush, equip, commit, finish };
}
export type Locker = ReturnType<typeof useLocker>;
