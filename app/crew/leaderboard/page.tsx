import Leaderboard from "@/components/features/crew/Leaderboard";
import { EVENTS, type EventKey } from "@/lib/crew/competition";

export default async function Page({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event } = await searchParams;
  const initial = typeof event === "string" && Object.hasOwn(EVENTS, event) ? (event as EventKey) : "descent";
  return <Leaderboard key={initial} initial={initial} />;
}
