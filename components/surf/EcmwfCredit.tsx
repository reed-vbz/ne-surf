import type { CSSProperties } from "react";

/**
 * Open-Meteo's CC BY 4.0 terms for its ECMWF data: a link next to wherever the data are shown, a link to the licence and what was
 * changed. Render it wherever blended heights appear (usesEcmwf / cond.blend).
 */
export function EcmwfCredit({
  className,
  style,
  linkStyle,
}: {
  className?: string;
  style?: CSSProperties;
  linkStyle?: CSSProperties;
}) {
  const a = { target: "_blank", rel: "noopener noreferrer", className: "underline", style: linkStyle };
  return (
    <span className={className} style={style} data-credit="open-meteo">
      <a href="https://open-meteo.com/" {...a}>
        Weather data by Open-Meteo.com
      </a>{" "}
      ·{" "}
      <a href="https://creativecommons.org/licenses/by/4.0/" {...a}>
        CC BY 4.0
      </a>{" "}
      · ECMWF WAM, blended 50/50 with NOAA GFS-Wave
    </span>
  );
}
