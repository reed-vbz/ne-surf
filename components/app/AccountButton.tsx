"use client";
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { useAccount } from "@/lib/stars";
import Glyph from "@/components/ui/Glyph";
import { currentWay, subscribe } from "./installState";
import "./app.css";

export default function AccountButton() {
  const install = useSyncExternalStore(subscribe, currentWay, () => null);
  const { user } = useAccount();
  if (install) return null;
  return (
    <Link
      className="nesurf-dock-toggle nesurf-glass nesurf-account-pill"
      style={{ position: "static" }}
      href="/?account=1"
      prefetch={false}
    >
      <Glyph name="account" size={14} /> {user ? "My feed" : "Sign in"}
    </Link>
  );
}
