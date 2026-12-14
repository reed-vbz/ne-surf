"use client";
/** The root layout itself failed (app/global-error.js convention): its own document, so its own styles (globals.css is not loaded). */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <html lang="en">
    <body style={{ margin: 0, minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, boxSizing: "border-box",
      background: "#0e2029", color: "#d6e8f1", fontFamily: "system-ui, sans-serif" }}>
      <title>Nor’easter</title>
      <div role="alert" data-digest={error.digest} style={{ maxWidth: 440, padding: "20px 22px", borderRadius: 18, background: "#05080b", border: "1px solid rgba(255,255,255,.1)",
        display: "flex", flexDirection: "column", gap: 10 }}>
        <b style={{ fontSize: 17, color: "#f2f7fa" }}>Nor’easter hit a problem</b>
        <span style={{ fontSize: 14, lineHeight: 1.45 }}>The app stopped while loading. Trying again usually fixes it.</span>
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <button type="button" onClick={() => retry()} style={{ height: 34, padding: "0 14px", borderRadius: 999, border: 0, cursor: "pointer", fontWeight: 700,
            background: "#e9f6fb", color: "#06202b" }}>Try again</button>
          {/* a full reload, not the router: the root layout is what failed */}
          <button type="button" onClick={() => window.location.reload()} style={{ height: 34, padding: "0 14px", borderRadius: 999, cursor: "pointer", fontWeight: 700,
            color: "#d6e8f1", background: "transparent", border: "1px solid rgba(255,255,255,.15)" }}>Reload</button>
        </div>
      </div>
    </body>
  </html>;
}
