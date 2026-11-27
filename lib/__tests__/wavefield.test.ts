import { afterEach, expect, it, vi } from "vitest";
import { validWavefieldIndex } from "../wavefield";
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
const index = {cycle:"2026-09-22T00:00:00Z",bounds:[-71,42,-69,44],shape:[2,2],encoding:{t_scale_s:.5,h_max_m:10},steps:[{file:"f000.png",valid_time:"2026-09-22T00:00:00Z",hs0_m:1,tp_s:10,omega:.628,dir_from_deg:90,t_max_s:20000}]};
it("rejects corrupt height metadata and packed travel-time overflow", () => {
  expect(validWavefieldIndex(index)).toBe(true);
  expect(validWavefieldIndex({...index,encoding:{t_scale_s:.25,h_max_m:10}})).toBe(false);
  expect(validWavefieldIndex({...index,steps:[{...index.steps[0],hs0_m:NaN}]})).toBe(false);
  expect(validWavefieldIndex({...index,bounds:[-69,42,-71,44]})).toBe(false);
  expect(validWavefieldIndex({})).toBe(false);
});
it("reads a slow step at its own coarser scale", () => {
  const slow={...index.steps[0],t_max_s:63660,t_scale_s:.972};
  expect(validWavefieldIndex({...index,steps:[slow]})).toBe(true);
  expect(validWavefieldIndex({...index,steps:[{...slow,t_scale_s:undefined}]})).toBe(false);
  expect(validWavefieldIndex({...index,steps:[{...slow,t_scale_s:0}]})).toBe(false);
});
it("reuses compressed bytes, but gives callers independent bitmap ownership", async () => {
  const fetcher=vi.fn(async () => ({ok:true,blob:async()=>new Blob(["png"])}));
  vi.stubGlobal("fetch",fetcher);
  vi.stubGlobal("createImageBitmap",vi.fn(async()=>({width:2,height:2,close:vi.fn()})));
  const {loadWavefieldImage}=await import("../wavefield");
  const [a,b]=await Promise.all([loadWavefieldImage("f000.png","/cache","a"),loadWavefieldImage("f000.png","/cache","a")]);
  expect(fetcher).toHaveBeenCalledTimes(1);expect(a).not.toBe(b);
  a!.close(); expect(b!.close).not.toHaveBeenCalled();
  await loadWavefieldImage("f000.png","/cache","b");expect(fetcher).toHaveBeenCalledTimes(2);
});
it("retries failed image downloads and refuses traversal paths", async () => {
  const fetcher=vi.fn().mockResolvedValueOnce({ok:false}).mockResolvedValueOnce({ok:true,blob:async()=>new Blob(["png"])});
  vi.stubGlobal("fetch",fetcher);vi.stubGlobal("createImageBitmap",vi.fn(async()=>({width:2,height:2,close:vi.fn()})));
  const {loadWavefieldImage}=await import("../wavefield");
  expect(await loadWavefieldImage("f000.png")).toBeNull();expect(await loadWavefieldImage("f000.png")).not.toBeNull();
  expect(await loadWavefieldImage("../secrets")).toBeNull();expect(fetcher).toHaveBeenCalledTimes(2);
});

it("refreshes changed geometry without changing the forecast cycle query", async () => {
  const fetcher=vi.fn(async (url: string) => ({ok:url.startsWith("/cache/"),blob:async()=>new Blob(["png"])}));
  vi.stubGlobal("fetch",fetcher);
  vi.stubGlobal("createImageBitmap",vi.fn(async()=>({width:2,height:2,close:vi.fn()})));
  const {loadWavefieldImage}=await import("../wavefield");
  const cycle="2026-09-22T00:00:00Z";
  await loadWavefieldImage("f000.png","/cache",cycle,"old-domain");
  await loadWavefieldImage("f000.png","/cache",cycle,"new-domain");
  expect(fetcher).toHaveBeenCalledTimes(2);
  const url=new URL(fetcher.mock.calls[1][0] as unknown as string,"http://localhost");
  expect(url.searchParams.get("cycle")).toBe(cycle);
  expect(url.searchParams.get("revision")).toBe("new-domain");
});
