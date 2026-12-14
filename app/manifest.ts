import type { MetadataRoute } from "next";

/** The web app manifest: Nor’easter installs to a phone's home screen as a standalone app (2026-10-12 critique: app shell). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Nor’easter",
    short_name: "Nor’easter",
    description: "Free surf, snow and weather for New England: every break from Rhode Island to Maine, the mountains' snow, and live radar.",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    // no orientation lock: the map is used sideways on tablets and phones too
    background_color: "#0e2029",
    theme_color: "#0e2029",
    icons: [
      { src: "/icons/icon-192.png?v=breakline", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png?v=breakline", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png?v=breakline", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
