/** Breakline combines a mountain peak and a curling wave. */
export default function LogoMark({ size = 16, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" fill="#F1F5F6" role={title ? "img" : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <path d="M3 82 49 8 71 43C56 38 42 42 30 58 47 47 67 45 82 60L96 82H73C57 79 56 62 67 61 48 53 34 78 15 82Z"/>
      <path d="M26 87C37 84 44 72 52 69 51 77 56 84 66 87Z"/>
    </svg>
  );
}
