/**
 * How this browser puts Nor’easter on a home screen, for the Install button (components/app/InstallButton.tsx). Chromium hands the
 * page its own install dialog (`beforeinstallprompt`, once the visitor has tapped and stayed about 30 s); Safari and the rest
 * have none, so the button opens that browser's steps instead. Pure: the user-agent rules are tested (lib/__tests__/install.test.ts).
 */
export type InstallWay =
  | "prompt"          // Chromium's own install dialog: Android Chrome, Samsung Internet, desktop Chrome and Edge
  | "ios-safari"      // Share, then Add to Home Screen (on iOS 26 Share sits in the ••• menu beside the address bar)
  | "ios-browser"     // Chrome, Firefox, Edge… on iOS: Share, then Add to Home Screen
  | "ios-inapp"       // a link opened inside Instagram, Facebook, the Google app…: those can't add apps; open it in Safari first
  | "android"         // no dialog yet (or a browser without one): the browser's menu, Install app / Add to Home screen
  | "android-inapp"   // an Android app's built-in browser: open the page in Chrome first
  | "mac-safari";     // File, Add to Dock

export interface Browser {
  ua: string;
  /** navigator.maxTouchPoints: iPadOS 13+ calls itself a Mac, its touch screen gives it away */
  touchPoints: number;
  /** Chromium's install dialog is waiting (the page kept its `beforeinstallprompt`) */
  prompt: boolean;
}

/** null: nothing to offer (desktop Firefox, a desktop Chrome that hasn't offered the dialog yet, …) */
export function installWay({ ua, touchPoints, prompt }: Browser): InstallWay | null {
  if (prompt) return "prompt";
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
    if (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\//.test(ua)) return "ios-browser";
    // the Google app's browser also says "Safari"; the in-app browsers of Instagram, Facebook, LinkedIn… don't
    return /Safari\//.test(ua) && !/GSA\/|FBAN|FBAV|Instagram|LinkedInApp|Snapchat|TikTok|musical_ly|Line\//.test(ua) ? "ios-safari" : "ios-inapp";
  }
  if (/Android/.test(ua)) return /; wv\)|FBAN|FBAV|FB_IAB|Instagram|Snapchat|TikTok|musical_ly|Line\//.test(ua) ? "android-inapp" : "android";
  if (/Macintosh/.test(ua) && /Version\/\d+(\.\d+)* (Mobile\/\S+ )?Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR/.test(ua)) return "mac-safari";
  return null;
}

/** the ways that open a sheet of steps (every way but Chromium's own dialog) */
export const STEP_WAYS = ["ios-safari", "ios-browser", "ios-inapp", "android", "android-inapp", "mac-safari"] as const satisfies readonly InstallWay[];

/** Already running as an installed app (home screen, dock, own window): no button. */
export const standaloneQuery = "(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui), (display-mode: window-controls-overlay)";

/** app/layout.tsx's head script keeps Chromium's install dialog (it can come before React runs) and then fires this */
export const PROMPT_EVENT = "nesurf-install-prompt";

/** "Not now" keeps the button away this long; an install keeps it away for good on this device. */
export const SNOOZE_MS = 30 * 24 * 3_600_000;

/** The welcome screen covers public forecast links, including ordinary links
 * pasted from the address bar. Help, diagnostics and embeds stay accessible. */
export function isForecastLink(path: string): boolean {
  return path === "/" || /^\/(spots|mountains)\/[^/]+\/?$/.test(path);
}

export type WelcomeWay = InstallWay | "desktop-chrome" | "desktop-edge";

/** Desktop Chromium can take a while to offer its native dialog. Show menu
 * instructions immediately and upgrade them if the event arrives. */
export function welcomeWay(browser: Browser): WelcomeWay | null {
  const way = installWay(browser);
  if (way) return way;
  if (/Edg\//.test(browser.ua)) return "desktop-edge";
  return /Chrome\//.test(browser.ua) && !/OPR\//.test(browser.ua) ? "desktop-chrome" : null;
}

/** A standalone window, not a browser tab that entered full screen. */
export const appWindowQuery = "(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)";

export function phoneInstall(ua: string, touchPoints: number) {
  const way = installWay({ua, touchPoints, prompt:false});
  return !!way && (way.startsWith("ios-") || way.startsWith("android"));
}

/** Carry only public forecast coordinates through an app launch. Never
 * forward an arbitrary destination, account token or invitation parameter. */
export function forecastDestination(url: URL) {
  if (!isForecastLink(url.pathname) || url.pathname.startsWith("//")) return null;
  const q = new URLSearchParams();
  for (const key of ["place","mode","at","map","face","spot","m","day","t","cams","snow"]) {
    const value = url.searchParams.get(key);
    if (value && value.length < 160 && /^[a-zA-Z0-9.,_:+-]+$/.test(value)) q.set(key, value);
  }
  const path = url.pathname + (q.size ? "?" + q : "");
  return path === "/" ? null : path;
}

/** Only a full-width, installed iPhone in portrait can use the physical CSS
 * screen bounds. Ignore keyboard-sized changes, split windows and rotation. */
export function installedPhoneHeight(
  standalone: boolean, screen: {width: number; height: number},
  width: number, height: number, topInset: number,
): number | null {
  if (!standalone || screen.width !== width || screen.height <= width || topInset <= 0) return null;
  const gap = screen.height - height;
  return gap >= 0 && gap <= topInset + 1 ? screen.height : null;
}
