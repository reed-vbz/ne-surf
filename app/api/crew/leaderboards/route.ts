import type { NextRequest } from "next/server";
import { memberRequest } from "../_shared/member";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return memberRequest(request, "leaderboards");
}
