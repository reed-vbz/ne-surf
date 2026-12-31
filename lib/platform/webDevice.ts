import { forecastDestination } from "../forecastLink";
import type { Platform } from "./contracts";

export const locate: Platform["locate"] = () => new Promise(resolve => {
  try {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve("unsupported");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      () => resolve("unavailable"),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  } catch { resolve("unavailable"); }
});

// Copy on explicit request only. The fallback must live inside an open dialog
// for browsers that make everything outside the dialog inert.
export async function copyText(text: string, host: HTMLElement = document.body): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* try legacy copy */ }
  const field = document.createElement("textarea");
  try {
    field.value = text;
    field.readOnly = true;
    field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    host.appendChild(field);
    field.select();
    return document.execCommand("copy");
  } catch { return false; }
  finally { field.remove(); }
}

export async function shareLink(title: string, url: string): ReturnType<Platform["shareForecast"]> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title, url });
      return "shared";
    } catch (error) {
      // Dismissing the sheet must never change the user's clipboard.
      if ((error as Error)?.name === "AbortError") return "cancelled";
    }
  }
  return await copyText(url) ? "copied" : "failed";
}

export const shareForecast: Platform["shareForecast"] = title => {
  const current = new URL(window.location.href);
  return shareLink(title, new URL(forecastDestination(current) ?? "/", current.origin).href);
};

// A generic signup link should never include an invite, an account ID,
// the recipient’s starting profile data, or a private ski log URL.
export const shareSignup: Platform["shareSignup"] = () =>
  shareLink("Join Nor’easter", new URL("/crew/profile", window.location.origin).href);
