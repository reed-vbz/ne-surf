import { timeoutSignal } from "../abort";
import { shortCode } from "../invitation";
import type { Input, Output } from "../crew/contracts";

function post(path: string, body: unknown, signal?: AbortSignal, binding?: string) {
  return fetch("/api/crew/" + path, {
    method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "Content-Type": "application/json", ...(binding && { "X-NE-Account": binding }) }, body: JSON.stringify(body),
    signal: signal ?? timeoutSignal(20000),
  });
}

// Keep the full credential in this registration flow's memory only.
// Older invitations can always use the original account path directly.
export async function resolveInvitation(invite: string) {
  const code = shortCode(invite);
  if (!code) return invite;
  try {
    const response = await post("invitation", { code }, timeoutSignal(8000));
    if (response.ok) {
      const data = await response.json();
      if (typeof data?.invite === "string" && /^[09]\.[\w-]{43}$/.test(data.invite)) return data.invite;
    }
  } catch { /* Original signed and friend invitations remain independent. */ }
  return invite;
}

type ProfileOperation = "profile" | "save-profile" | "enroll";
export class ProfileError extends Error {
  constructor(readonly status: number) {
    super(status === 401 ? "Your session ended. Sign in again." :
      status === 400 ? "Check your name, photo and home locations." :
      "Couldn’t reach your profile. Please try again.");
  }
}

async function request<K extends ProfileOperation>(binding: string, operation: K, data: Input<K>): Promise<Output<K>> {
  try {
    const res = await post(operation, data, undefined, binding);
    if (!res.ok) throw new ProfileError(res.status);
    return await res.json();
  } catch (e) {
    if (e instanceof ProfileError) throw e;
    throw new ProfileError(503);
  }
}

export async function getMyProfile(binding: string) {
  try {
    return await request(binding, "profile", {});
  } catch (error) {
    if (error instanceof ProfileError && error.status === 404) return null;
    throw error;
  }
}

export async function saveMyProfile(binding: string, input: Input<"save-profile">, first: boolean) {
  // No Crew identity is created just by opening My feed or the editor.
  if (first) await request(binding, "enroll", {});
  return request(binding, "save-profile", input);
}

export async function preparePhoto(file: File): Promise<HTMLCanvasElement> {
  if (!/^image\/(jpeg|png|webp|heic|heif|avif)$/i.test(file.type))
    throw new Error("Choose a JPEG, PNG, WebP, AVIF or supported iPhone photo.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Choose a photo under 20 MB.");
  const source = new Image();
  const url = URL.createObjectURL(file);
  try {
    source.src = url;
    await source.decode();
    const w = source.naturalWidth, h = source.naturalHeight;
    if (!w || !h || w * h > 52_000_000 || Math.max(w, h) / Math.min(w, h) > 12)
      throw new Error();
    // Retain one bounded preview for cropping. Release the full camera image.
    const factor = Math.min(1, 1280 / Math.max(w, h));
    const surface = document.createElement("canvas");
    surface.width = Math.round(w * factor);
    surface.height = Math.round(h * factor);
    const ctx = surface.getContext("2d", { alpha: false });
    if (!ctx) throw new Error();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, surface.width, surface.height);
    return surface;
  } catch {
    throw new Error("Couldn’t open this photo. Try a smaller JPEG or PNG.");
  } finally {
    source.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}
