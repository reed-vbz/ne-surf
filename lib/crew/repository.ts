import "server-only";
import { commands, type Input, type Operation, type Output } from "./contracts";
import { CrewError, type CrewDatabase } from "./database";
import { exportSections, type ExportPage } from "./models";
import type { VerifiedSubject } from "./identity";

export interface Repository<Ops extends Operation> {
  execute<K extends Ops>(operation: K, input: Input<K>): Promise<Output<K>>;
}
export type Profiles = Repository<"profile" | "save-profile">;
export type Friendships = Repository<"friends" | "request-friend" | "accept-friend" | "remove-friend" | "block" | "unblock">;
export type Reports = Repository<"report" | "reports">;
export type Activities = Repository<"activity" | "save-activity" | "finalize-activity" | "save-chunk" | "invite-participant" |
  "accept-participant" | "remove-participant" | "leaderboard">;
export type Pins = Repository<"pin" | "save-pin">;
export type Routes = Repository<"route" | "save-route">;

export interface CrewRepository extends Repository<Operation> {
  dispatch(operation: Operation, body: unknown): Promise<Output<Operation>>;
  enroll(): Promise<{ member_id: string }>;
  exportData(): AsyncGenerator<ExportPage>;
  deleteData(confirmation: Input<"delete">): Promise<void>;
}

/** One request-scoped repository per verified Blob subject. Context is
 * never stored on a shared connection, singleton, or user-supplied UUID. */
export function crewRepository(db: CrewDatabase, subject: VerifiedSubject): CrewRepository {
  async function execute<K extends Operation>(operation: K, input: unknown): Promise<Output<K>> {
    const [validate, response] = commands[operation];
    const checked = validate.safeParse(input);
    if (!checked.success) throw new CrewError(400);
    const action = operation === "export" &&
      "section" in checked.data && ["ride_profiles", "ride_bests"].includes(checked.data.section)
      ? "ride-export" : operation;
    const result = response.safeParse(await db.request(subject, action, checked.data));
    if (!result.success) throw new CrewError(503);
    return result.data as Output<K>;
  }
  return {
    execute,
    dispatch: execute,
    enroll: () => execute("enroll", {}),
    async *exportData() {
      for (const section of exportSections) {
        let after: string | undefined;
        do {
          const page = await execute("export", { section, after });
          if (page.section !== section || (page.next && after && page.next <= after)) throw new CrewError(503);
          yield page;
          after = page.next ?? undefined;
        } while (after);
      }
    },
    async deleteData(confirmation) {
      await execute("delete", confirmation);
    },
  };
}
