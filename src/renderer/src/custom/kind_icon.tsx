import type { KindShape } from '../../../shared/registry';
import { getNodeKind } from '../../../shared/registry';

const POINTS: Record<Exclude<KindShape, 'circle' | 'square'>, string> = {
  diamond: '8,1 15,8 8,15 1,8',
  parallelogram: '5,3 15,3 11,13 1,13',
  'parallelogram-flip': '1,3 11,3 15,13 5,13',
  hexagon: '4,2 12,2 15,8 12,14 4,14 1,8',
  octagon: '5,1 11,1 15,5 15,11 11,15 5,15 1,11 1,5',
};

/** The small shape that marks a node's kind. It is drawn in `color`, or in the node's --kind-color when none is given. */
export function KindIcon({ kind, color, size = 16, className, decorative = false }: { kind: string; color?: string; size?: number; className?: string; decorative?: boolean }) {
  const shape = getNodeKind(kind)?.shape ?? 'square';
  const paint = color ?? 'var(--kind-color)';
  const common = { fill: paint, fillOpacity: 0.25, stroke: paint, strokeWidth: 1.5, strokeLinejoin: 'round' as const };
  // Decorative: the kind's name is already in the text next to the icon, so screen readers skip the icon.
  const a11y = decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': getNodeKind(kind)?.name ?? kind };
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" {...a11y} data-kind={kind}>
      {shape === 'circle' ? <circle cx="8" cy="8" r="6.25" {...common} /> : shape === 'square' ? <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" {...common} /> : <polygon points={POINTS[shape]} {...common} />}
    </svg>
  );
}
