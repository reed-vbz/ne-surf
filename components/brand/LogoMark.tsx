/**
 * The Nor’easter mark, "Ridge Crest": a surf-club shield whose top edge is the mountain ridge, cut by two swell lines into
 * summit, swell and deep water. One colour (currentColor): the logo is black and white; the app icon is app/icon.svg (also public/brand/).
 */
export default function LogoMark({ size = 16, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path d="M3.5 9 L10.6 2.3 Q11 1.95 11.4 2.3 L14.1 5.3 L15.6 4.3 Q15.95 4.05 16.3 4.3 L20.5 8.6 V10.4 q-2.125 1.6 -4.25 0 t-4.25 0 t-4.25 0 t-4.25 0 Z" />
      <path d="M3.5 12.3 q2.125 -1.6 4.25 0 t4.25 0 t4.25 0 t4.25 0 V14.7 q-2.125 1.6 -4.25 0 t-4.25 0 t-4.25 0 t-4.25 0 Z" />
      <path d="M3.5 16.6 q2.125 -1.6 4.25 0 t4.25 0 t4.25 0 t4.25 0 V17 C20.5 19.9 16.9 21.6 12 22.6 C7.1 21.6 3.5 19.9 3.5 17 Z" />
    </svg>
  );
}
