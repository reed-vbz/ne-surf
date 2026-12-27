// Local operator tooling only. Never import this module from app code.
import { spawnSync } from "node:child_process";
import { crewProject } from "../lib/crew/project.mjs";

const account = "noreaster-crew";
export function itemName(kind) {
  if (!["gateway", "publishable", "issuer"].includes(kind)) throw new Error("Unknown Crew credential");
  return "app.noreaster.crew.supabase." + kind + "." + crewProject;
}
export function readItem(kind) {
  const result = spawnSync("/usr/bin/security", ["find-generic-password",
    "-a", account, "-s", itemName(kind), "-w"], { encoding: "utf8", timeout: 15000 });
  if (result.status !== 0 || !result.stdout.trim()) throw new Error("Crew Keychain entry unavailable: " + kind);
  return result.stdout.trim();
}
