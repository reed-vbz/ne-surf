import type { Metadata, Viewport } from "next";
import InstallWelcome from "@/components/app/InstallWelcome";
import AppShell from "@/components/app/AppShell";
import { PROMPT_EVENT } from "@/lib/install";
import "./globals.css";
import "./refine.css";
import "./instruments.css";
import "./atlas.css";
import "./map-system.css";
import "./controls.css";

/** Chromium's install dialog can arrive before React runs: keep it for the Install button (components/app/installState.ts), and
 *  keep Chrome's own mini-bar away, since the map has its button */
const KEEP_INSTALL_PROMPT = `addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__nesurfInstall=e;dispatchEvent(new Event("${PROMPT_EVENT}"))})`;

export const metadata: Metadata = {
  metadataBase: new URL("https://ne-surf.vercel.app"),
  title: { default: "Nor’easter · Surf, snow and weather for New England", template: "%s · Nor’easter" },
  description: "Free, open-source surf, snow and weather for New England: swell, wind, tide and live buoys for every break from Rhode Island to Maine, snow forecasts for the mountains, and radar, built on NOAA data.",
  applicationName: "Nor’easter",
  appleWebApp: { capable: true, title: "Nor’easter", statusBarStyle: "black-translucent" },
  // Next writes only the unprefixed mobile-web-app-capable; iOS reads the status bar style above only with Apple's own tag
  other: { "apple-mobile-web-app-capable": "yes" },
  openGraph: {
    title: "Nor’easter · New England forecasts",
    description: "Check the swell, compare mountain snowfall and track weather across New England.",
    type: "website", siteName: "Nor’easter",
  },
  twitter: { card: "summary_large_image" },
};
export const viewport: Viewport = { themeColor: "#101419", viewportFit: "cover", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        <link rel="preload" href="/atlas/geist.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/atlas/mono.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <script dangerouslySetInnerHTML={{ __html: KEEP_INSTALL_PROMPT }} />
      </head>
      <body className="h-full"><InstallWelcome>{children}</InstallWelcome><AppShell /></body>
    </html>
  );
}
