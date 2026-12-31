"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useCrew } from "@/components/features/crew/context";
import { RequestError } from "@/lib/crew/client";
import { addPosition, asRecording, newSession, sessionLimit, summarize, type SkiSession, type SnowSport } from "@/lib/crew/skiSession";
import { ski, type SkiDrafts } from "@/lib/platform/ski";

function readout(log: SkiSession, paused: boolean) {
  const tail = log.samples.slice(-120);
  return {
    sport: log.sport, count: log.samples.length, elapsed: log.elapsedMs, tail,
    sections: log.sections, sealed: log.sealed,
    stop: paused ? sessionLimit(log, Date.now()) : "",
    summary: paused ? summarize(log, Date.now()) : null,
  };
}

type Phase = "opening" | "unavailable" | "idle" | "watching" | "paused" | "sending" | "saved";
export function useRecorder(onSaved: () => void) {
  const { profile, crewClient } = useCrew();
  const id = profile.member_id;
  const [phase, setPhase] = useState<Phase>("opening");
  const [sport, setSport] = useState<SnowSport>(profile.sports.find(s => s !== "surf") ?? "ski");
  const [attempt, setAttempt] = useState(0);
  const [info, setInfo] = useState("");
  const [warning, setWarning] = useState("");
  const [awake, setAwake] = useState(false);
  const [panel, setPanel] = useState<ReturnType<typeof readout>>();
  const [busy, setBusy] = useState(false);
  const drafts = useRef<SkiDrafts | null>(null);
  const log = useRef<SkiSession | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let opened = false;
    async function prepare() {
      try {
        const { key } = await crewClient.draftKey(id, signal);
        if (signal.aborted) return;
        const store = await ski.openDrafts(id, key);
        if (signal.aborted) { store.close(); return; }
        drafts.current = store;
        opened = true;
        if (store.draft) {
          const session = store.draft;
          log.current = session;
          setPanel(readout(session, true));
          setPhase("paused");
          setSport(session.sport);
          setInfo(session.sealed ? "The save is unconfirmed. Retry to check it without counting twice."
            : "Recovered your paused recording on this device.");
        } else {
          setInfo("");
          setPhase("idle");
        }
      } catch (error) {
        if (signal.aborted) return;
        setPhase("unavailable");
        setInfo(error instanceof RequestError ? error.message :
          error instanceof Error && /another tab/.test(error.message) ? error.message :
          "Can’t open private recording storage. Check your connection and browser storage, or import a GPX file.");
      }
    }
    void prepare();
    return () => {
      controller.abort();
      stop.current?.();
      stop.current = null;
      if (opened) {
        drafts.current?.close();
        drafts.current = null;
      }
    };
  }, [crewClient, id, attempt]);

  const pause = useCallback((message = "Paused. Resume or save this outing.") => {
    stop.current?.();
    stop.current = null;
    setAwake(false);
    const session = log.current;
    if (!session) return;
    if (session.samples.length) {
      setPanel(readout(session, true));
      setPhase("paused");
    } else {
      setPanel(undefined);
      setPhase("idle");
      log.current = null;
    }
    setInfo(message);
  }, []);

  function start() {
    const store = drafts.current;
    if (!store || stop.current || sending.current || log.current?.sealed) return;
    const session = log.current ?? newSession(sport);
    const limit = sessionLimit(session, Date.now());
    if (limit) { setInfo(limit); return; }
    log.current = session;
    let split = true;
    setInfo("Waiting for a precise GPS position and elevation…");
    setPanel(readout(session, false));
    setPhase("watching");
    try {
      stop.current = ski.watch({
        screen: setAwake,
        pause,
        weak(message) { split = true; setInfo(message); },
        sample(position) {
          const outcome = addPosition(session, position, split, Date.now());
          if (outcome === "limit") { pause("Recording limit reached. Save this outing."); return; }
          if (outcome === "stale") return;
          if (outcome !== "accepted") {
            split = true;
            setInfo(outcome === "height" ? "Waiting for GPS elevation. No vertical is estimated from missing altitude."
              : "Low GPS accuracy. Waiting for a stronger signal.");
            return;
          }
          split = false;
          setInfo("GPS accuracy ±" + Math.ceil(position.coords.accuracy) + " m");
          setPanel(readout(session, false));
          void store.checkpoint(session).then(() => {
            if (drafts.current === store && session === log.current) setWarning("");
          }).catch(() => {
            if (drafts.current !== store || session !== log.current || sending.current) return;
            // A disk error can arrive just after the user presses Pause.
            // Keep the in-memory points and warn even when the GPS is stopped.
            if (stop.current) pause("Local save interrupted.");
            setWarning("Keep this page open. The last points are still in memory. Check free storage and retry.");
          });
        },
      });
    } catch (e) {
      pause(e instanceof Error ? e.message : "Couldn’t start GPS.");
    }
  }

  async function finish(discard = false) {
    const store = drafts.current;
    const session = log.current;
    if (!store || !session || sending.current) return;
    if (stop.current) pause();
    if (!session.samples.length) return;
    if (!discard && !summarize(session, Date.now())) {
      setInfo("No qualifying run yet. Resume for a continuous climb or descent with at least 10 m of vertical and 20 m of travel.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setWarning("");
    let accepted = false;
    try {
      if (!discard) {
        setPhase("sending");
        setInfo("Checking the GPS track and saving your score…");
        const alreadySealed = session.sealed;
        session.sealed = true;
        setPanel(readout(session, true));
        try {
          await store.checkpoint(session);
        } catch {
          // No request was sent. Keep an already sealed retry sealed, but
          // allow a new session to resume once device storage is available.
          session.sealed = alreadySealed;
          setPanel(readout(session, true));
          setWarning("Free up device storage and retry before leaving this page.");
          throw Error("Checkpoint unavailable.");
        }
        if (store !== drafts.current) return;
        const receipt = await crewClient.import(asRecording(session), id);
        if (!receipt?.id) throw new RequestError(503);
        accepted = true;
      }
      await store.clear();
      if (store !== drafts.current) return;
      log.current = null;
      setPhase(accepted ? "saved" : "idle");
      if (!accepted) setPanel(undefined);
      setInfo(accepted ? "Saved to your private history." : "Local recording discarded.");
      if (accepted) onSaved();
    } catch (e) {
      if (store !== drafts.current) return;
      setPhase("paused");
      if (accepted) {
        onSaved();
        setInfo("Saved to your profile. Retry to clear the local copy. The score will count once.");
      } else if (discard) setInfo("Couldn’t clear the local copy. Retry on this device.");
      else if (e instanceof RequestError) {
        setInfo(e.status === 409 ? "This overlaps another recording. Check your history before discarding the local copy."
          : e.status === 400 ? "This track didn’t pass validation. Check its times and elevation."
          : e.message + " Retry this save here. Repeated uploads count once.");
      } else setInfo("Device storage unavailable. Keep this page open and retry.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { phase, sport, setSport, info, warning, awake, panel, busy, pause, start, finish,
    retry() { setPhase("opening"); setInfo(""); setAttempt(n => n + 1); },
    reset() { setPhase("idle"); setPanel(undefined); setInfo(""); } };
}
