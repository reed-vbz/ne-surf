import { describe, expect, it } from "vitest";
import { invitationCode } from "../invitation";

describe("invite-only profile entry", () => {
  const code = "10." + "_".repeat(43);
  it("accepts a copied invitation, fragment or code, including the last friend", () => {
    expect(invitationCode(" https://ne-surf.vercel.app/#join=" + code + " ")).toBe(code);
    expect(invitationCode("#join=" + code)).toBe(code);
    expect(invitationCode(code)).toBe(code);
  });
  it("normalizes typed short codes without changing signed invitations", () => {
    expect(invitationCode("  abcde-fghjk  ")).toBe("ABCDEFGHJK");
    expect(invitationCode("abcde fghjk")).toBe("ABCDEFGHJK");
    expect(invitationCode("https://ne-surf.vercel.app/#join=abcdefghjk")).toBe("ABCDEFGHJK");
    expect(invitationCode("ABCDEF")).toBeNull();
    expect(invitationCode("https://example.org/#join=ABCDEFGHJK")).toBeNull();
  });
  it("rejects unrelated links, incomplete codes and extra slots", () => {
    expect(invitationCode("https://example.org/#join=" + code)).toBeNull();
    expect(invitationCode(code.slice(1, -1))).toBeNull();
    expect(invitationCode(code.replace("10.", "11."))).toBeNull();
  });
});
