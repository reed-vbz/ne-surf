import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NE Surf · Surf, snow and weather for New England", template: "%s · NE Surf" },
  description: "Free, open-source surf, snow and weather for New England: swell, wind, tide and live buoys for every break from Rhode Island to Maine, snow forecasts for the mountains, and radar, built on NOAA data.",
  applicationName: "NE Surf",
  appleWebApp: { capable: true, title: "NE Surf", statusBarStyle: "black-translucent" },
  openGraph: { title: "NE Surf", description: "Free surf, snow and weather for New England: every break from Rhode Island to Maine, the mountains' snow, and live radar.", type: "website", siteName: "NE Surf" },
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
      </head>
      <body className="h-full">{children}</body>
    </html>
  );
}
