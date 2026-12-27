import type { NextRequest } from "next/server";
import { isOperation } from "@/lib/crew/contracts";
import { headers, memberRequest } from "../_shared/member";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ operation: string }> }) {
  const { operation } = await context.params;
  if (!isOperation(operation)) return Response.json({ error: "Crew request unavailable." }, { status: 404, headers });
  return memberRequest(request, operation);
}
