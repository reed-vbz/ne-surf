import type { MetadataRoute } from "next";

/** The web app manifest: NE Surf installs to a phone's home screen as a standalone app (2026-10-12 critique: app shell). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NE Surf",
    short_name: "NE Surf",
    description: "Free New England surf forecast: swell, wind, tide and live buoys for every break from Rhode Island to Maine.",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0e2029",
    theme_color: "#0e2029",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
