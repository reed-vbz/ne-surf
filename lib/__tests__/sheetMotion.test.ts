import { expect, it } from "vitest";
import { followSheet, settleSheet } from "../../components/ui/sheetMotion";

it("distinguishes a short flick from a slow correction", () => {
  expect(settleSheet(28, 40)).toBe(true);
  expect(settleSheet(28, 160)).toBe(false);
  expect(settleSheet(16, 8)).toBe(false);
  expect(settleSheet(-95, 80)).toBe(false);
  expect(settleSheet(42, 600)).toBe(true);
});
it("follows the hand without pulling past the dock or above the full sheet", () => {
  expect(followSheet(-60, 320)).toBe(0);
  expect(followSheet(84, 320)).toBe(84);
  expect(followSheet(400, 320)).toBe(320);
  expect(followSheet(40, -5)).toBe(0);
});
