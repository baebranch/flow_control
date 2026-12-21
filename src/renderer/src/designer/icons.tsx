// Custom icons that Bootstrap Icons does not have. Sized like the icon font (1em) and coloured by the text colour.

/** Six filled rounded squares in two rows of three: the "details panel" grip. */
export function DetailsIcon({ className }: { className?: string }) {
  const size = 3.5;
  const xs = [1, 6.25, 11.5];
  const ys = [3.625, 8.875];
  return (
    <svg className={className} width="1em" height="1em" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false" data-testid="details-icon">
      {ys.flatMap((y) => xs.map((x) => <rect key={`${x}-${y}`} x={x} y={y} width={size} height={size} rx={0.8} />))}
    </svg>
  );
}
