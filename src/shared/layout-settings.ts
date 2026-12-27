// Auto-layout inputs. Stored in the project file so the same project lays out the same way in every version.
import type { LayoutSettings } from './types';

export const DEFAULT_LAYOUT: Readonly<LayoutSettings> = {
  direction: 'TB',
  nodeSep: 50,
  rankSep: 70,
  margin: 20,
  defaultWidth: 180,
  defaultHeight: 80,
};

/** The defaults with any valid stored values on top. Unknown or invalid entries are ignored. */
export function mergeLayout(stored: unknown): LayoutSettings {
  const result: LayoutSettings = { ...DEFAULT_LAYOUT };
  if (!stored || typeof stored !== 'object') return result;
  const value = stored as Record<string, unknown>;
  if (value.direction === 'TB' || value.direction === 'LR') result.direction = value.direction;
  for (const key of ['nodeSep', 'rankSep', 'margin'] as const) {
    const v = value[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) result[key] = v;
  }
  for (const key of ['defaultWidth', 'defaultHeight'] as const) {
    const v = value[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) result[key] = v;
  }
  return result;
}
