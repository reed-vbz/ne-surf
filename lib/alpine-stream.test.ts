import { afterEach, expect, it, vi } from "vitest";
import { stream } from "@/components/field/alpine/stream.mjs";
import { parcel } from "@/components/field/alpine/load";

vi.mock("@/components/field/alpine/load", () => ({
  parcel: vi.fn(async ({ basin }) => {
    if (!basin) throw new Error("Regional imagery unavailable");
    return { tile: { key: "test", frame: [0.5, 0.5, 0.003], size: 1024, bytes: new Uint8Array(0) } };
  }),
  photo: vi.fn(async () => ({})),
  skyline: vi.fn(async () => {
    throw new Error("No distant sky");
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function setup(connection = {}) {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal("navigator", { connection });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(null, {
          status: url.includes("/optical/") ? 200 : 404,
        }),
    ),
  );
  const map = {
    id: "test",
    basin: true,
    near: [],
    stations: [],
    frame: [0.5, 0.5, 0.001],
    detail: { span: 5000 },
    range: { span: 28000, size: 768 },
    optical: [0, 0, 3200, 1024],
    height: () => 500,
  };
  const renderer = { attach: vi.fn(), optical: vi.fn(), woodland: vi.fn(), branches: vi.fn() };
  const tiles = stream(
    map,
    renderer,
    vi.fn(),
    vi.fn(),
    () => false,
    () => false,
    vi.fn(),
    {
      requestFrame: vi.fn(),
      capture: vi.fn(),
    },
  );
  const surveys = () => vi.mocked(parcel).mock.calls.filter(([r]) => "basin" in r && r.basin).length;
  return { renderer, tiles, surveys };
}

it("resumes the full surrounding survey after zooming in during the first paint", async () => {
  const { renderer, tiles, surveys } = setup();
  const cam = { target: [0, 0, 550], distance: 1600, tilt: 20, yaw: 0 };
  tiles.schedule(cam);
  await vi.advanceTimersByTimeAsync(400);
  expect(renderer.optical).toHaveBeenCalledTimes(1);
  expect(surveys()).toBe(0);
  await vi.advanceTimersByTimeAsync(2000);
  expect(surveys()).toBe(1);
  expect(renderer.attach).not.toHaveBeenCalled();
  tiles.frame();
  await vi.advanceTimersByTimeAsync(1);
  expect(renderer.attach).toHaveBeenCalledTimes(1);
  for (const yaw of [90, 180, 270, 360]) {
    tiles.schedule({ ...cam, yaw });
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(surveys()).toBe(1);
  expect(renderer.optical).toHaveBeenCalledTimes(1);
  tiles.dispose();
});

it("honors data saver and discards a queued survey when leaving terrain", async () => {
  const connection = { saveData: true };
  const { renderer, tiles, surveys } = setup(connection);
  await vi.advanceTimersByTimeAsync(3500);
  expect(surveys()).toBe(0);
  connection.saveData = false;
  tiles.resume();
  await vi.advanceTimersByTimeAsync(2300);
  expect(surveys()).toBe(1);
  tiles.dispose();
  await vi.advanceTimersByTimeAsync(50);
  expect(renderer.attach).not.toHaveBeenCalled();
});

it("recovers one interrupted download per forest layer without reloading the mountain", async () => {
  const { renderer, tiles } = setup();
  const requests: string[] = [];
  vi.mocked(fetch).mockImplementation(async (url) => {
    const name = String(url).split("/").pop()!;
    const repeat = requests.includes(name);
    requests.push(name);
    return new Response(null, { status: repeat ? 200 : 503 });
  });
  await vi.advanceTimersByTimeAsync(400);
  expect(requests).toEqual(["test.webp"]);
  expect(renderer.woodland).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  // Moving riders can receive decorations while a geometry swap is waiting.
  tiles.frame(null, true);
  await vi.advanceTimersByTimeAsync(50);
  expect(renderer.woodland).toHaveBeenCalledOnce();
  expect(requests).toEqual(["test.webp", "test.webp", "boughs.webp"]);
  await vi.advanceTimersByTimeAsync(1300);
  tiles.frame(null, true);
  await vi.advanceTimersByTimeAsync(10);
  expect(renderer.branches).toHaveBeenCalledOnce();
  expect(renderer.woodland).toHaveBeenCalledOnce();
  expect(requests).toEqual(["test.webp", "test.webp", "boughs.webp", "boughs.webp"]);
  expect(renderer.attach).not.toHaveBeenCalled();
  tiles.dispose();
});

it("bounds forest retries, respects data saver, and cancels a retry on exit", async () => {
  const connection = { saveData: false };
  const { tiles } = setup(connection);
  vi.mocked(fetch).mockRejectedValue(new TypeError("Interrupted"));
  await vi.advanceTimersByTimeAsync(200);
  connection.saveData = true;
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch).toHaveBeenCalledTimes(1);
  connection.saveData = false;
  tiles.resume();
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetch).toHaveBeenCalledTimes(2);
  tiles.dispose();

  const next = setup();
  vi.mocked(fetch).mockRejectedValue(new TypeError("Interrupted"));
  await vi.advanceTimersByTimeAsync(200);
  next.tiles.dispose();
  await vi.advanceTimersByTimeAsync(4000);
  expect(fetch).toHaveBeenCalledTimes(1);
});
