import type { Metadata, Viewport } from "next";
import AppShell from "@/components/app/AppShell";
import { PROMPT_EVENT } from "@/lib/install";
import "./globals.css";
import "./refine.css";

/** Chromium's install dialog can arrive before React runs: keep it for the Install button (components/app/installState.ts), and
 *  keep Chrome's own mini-bar away, since the map has its button */
const KEEP_INSTALL_PROMPT = `addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__nesurfInstall=e;dispatchEvent(new Event("${PROMPT_EVENT}"))})`;

export const metadata: Metadata = {
  title: { default: "Nor’east · Surf, snow and weather for New England", template: "%s · Nor’east" },
  description: "Free, open-source surf, snow and weather for New England: swell, wind, tide and live buoys for every break from Rhode Island to Maine, snow forecasts for the mountains, and radar, built on NOAA data.",
  applicationName: "Nor’east",
  appleWebApp: { capable: true, title: "Nor’east", statusBarStyle: "black-translucent" },
  // Next writes only the unprefixed mobile-web-app-capable; iOS reads the status bar style above only with Apple's own tag
  other: { "apple-mobile-web-app-capable": "yes" },
  openGraph: { title: "Nor’east", description: "Free surf, snow and weather for New England: every break from Rhode Island to Maine, the mountains' snow, and live radar.", type: "website", siteName: "Nor’east" },
};
export const viewport: Viewport = { themeColor: "#0e2029", viewportFit: "cover", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full">
      <head>
        {/* design/ne-surf-handoff/ui-reference.html loads exactly these faces from Google Fonts. Both hosts are opened while the HTML
            is still parsing: the font files' host is otherwise found only once the stylesheet has arrived, a second round trip */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@500;600;700;800&family=Barlow+Condensed:wght@600;700&display=swap" />
        {/* the break report's faces (components/report/report.css): Geist for words, Geist Mono for labels and tabular numbers */}
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap" />
        <script dangerouslySetInnerHTML={{ __html: KEEP_INSTALL_PROMPT }} />
      </head>
      <body className="h-full">{children}<AppShell /></body>
    </html>
  );
}
