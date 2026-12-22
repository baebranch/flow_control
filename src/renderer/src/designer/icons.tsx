// Custom icons that Bootstrap Icons does not have. Sized like the icon font (1em = 16 units) and coloured by the text colour.

/** Six filled rounded squares in two rows of three: the "details panel" grip. */
export function DetailsIcon({ className }: { className?: string }) {
  const dot = 3.5; // dot size
  const gap = 3.5; // space between dots, both ways
  const margin = 1;
  const step = dot + gap;
  const width = margin * 2 + dot * 3 + gap * 2;
  const height = margin * 2 + dot * 2 + gap;
  const xs = [0, 1, 2].map((i) => margin + i * step);
  const ys = [0, 1].map((i) => margin + i * step);
  return (
    <svg
      className={className}
      width={`${width / 16}em`}
      height={`${height / 16}em`}
      viewBox={`0 0 ${width} ${height}`}
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      data-testid="details-icon"
    >
      {ys.flatMap((y) => xs.map((x) => <rect key={`${x}-${y}`} x={x} y={y} width={dot} height={dot} rx={0.8} />))}
    </svg>
  );
}
