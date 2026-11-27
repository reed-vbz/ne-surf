/**
 * GET /api/buoys[?bbox=w,s,e,n] — live wave observations from NDBC realtime2, CDIP THREDDS and NERACOOS ERDDAP, merged per
 * station (lib/liveBuoys). Dynamic (reads the query string); the CDN keeps each answer 5 min and may serve it 10 min more
 * while refreshing, so clients should age observations from generated_at, not from when they received the response.
 */

import type { NextRequest } from "next/server";
import { getLiveBuoys } from "@/lib/liveBuoys/fetch";

const CACHE = "s-maxage=300, stale-while-revalidate=600";

export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("bbox");
  let bbox: [number, number, number, number] | null = null;
  if (raw !== null) {
    const v = raw.split(",").map((s) => (s.trim() === "" ? NaN : Number(s)));
    const [w, s, e, n] = v;
    if (v.length !== 4 || !v.every(Number.isFinite) || w >= e || s >= n || s < -90 || n > 90 || w < -180 || e > 180)
      return Response.json({ error: "bbox must be w,s,e,n in degrees with w < e and s < n" }, { status: 400 });
    bbox = [w, s, e, n];
  }
  const data = await getLiveBuoys();
  const stations = bbox ? data.stations.filter((st) => st.lon >= bbox[0] && st.lat >= bbox[1] && st.lon <= bbox[2] && st.lat <= bbox[3]) : data.stations;
  return Response.json({ ...data, stations }, { headers: { "Cache-Control": CACHE } });
}
