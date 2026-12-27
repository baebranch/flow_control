// Auto-layout for a flow's top-level nodes (nested nodes keep their position inside the parent).
import { Graph, layout } from '@dagrejs/dagre';
import type { FlowService } from './flow-service';
import { DEFAULT_LAYOUT } from '../../shared/layout-settings';
import type { Actor, LayoutSettings } from '../../shared/types';

export type LayoutDirection = LayoutSettings['direction'];

export interface LayoutResult {
  moved: number;
  /** The settings this layout used. */
  settings: LayoutSettings;
}

export function computeLayout(
  nodes: { id: string; parentId: string | null; width: number | null; height: number | null }[],
  edges: { source: string; target: string }[],
  options: LayoutDirection | Partial<LayoutSettings> = {},
): { id: string; x: number; y: number }[] {
  const settings: LayoutSettings = { ...DEFAULT_LAYOUT, ...(typeof options === 'string' ? { direction: options } : options) };
  const top = nodes.filter((n) => n.parentId === null);
  if (top.length === 0) return [];
  const ids = new Set(top.map((n) => n.id));
  // An edge to a nested node counts as an edge to its top-level ancestor.
  const parentOf = new Map(nodes.map((n) => [n.id, n.parentId]));
  const rootOf = (id: string): string => {
    let current = id;
    const seen = new Set<string>();
    while (parentOf.get(current) && !seen.has(current)) {
      seen.add(current);
      current = parentOf.get(current)!;
    }
    return current;
  };

  const g = new Graph();
  g.setGraph({ rankdir: settings.direction, nodesep: settings.nodeSep, ranksep: settings.rankSep, marginx: settings.margin, marginy: settings.margin });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of top) g.setNode(n.id, { width: n.width ?? settings.defaultWidth, height: n.height ?? settings.defaultHeight });
  for (const e of edges) {
    const s = rootOf(e.source);
    const t = rootOf(e.target);
    if (s !== t && ids.has(s) && ids.has(t)) g.setEdge(s, t);
  }
  layout(g);
  return top.map((n) => {
    const pos = g.node(n.id) as { x: number; y: number };
    const w = n.width ?? settings.defaultWidth;
    const h = n.height ?? settings.defaultHeight;
    // dagre returns centres; React Flow positions are top-left corners.
    return { id: n.id, x: Math.round(pos.x - w / 2), y: Math.round(pos.y - h / 2) };
  });
}

type LayoutTarget = Pick<FlowService, 'getFlow' | 'moveNodes' | 'getLayoutSettings'>;

/**
 * Lays out a flow. The inputs are the settings stored in the project (defaults when none), with anything in
 * overrides on top. A string in place of overrides is the direction, as before.
 */
export function applyLayout(
  service: LayoutTarget,
  flowId: string,
  actor: Actor,
  overrides: LayoutDirection | Partial<LayoutSettings> = {},
): LayoutResult {
  const settings: LayoutSettings = { ...service.getLayoutSettings(flowId), ...(typeof overrides === 'string' ? { direction: overrides } : overrides) };
  const { nodes, edges } = service.getFlow(flowId);
  const positions = computeLayout(nodes, edges, settings);
  if (positions.length > 0) service.moveNodes(positions, actor, 'apply_layout');
  return { moved: positions.length, settings };
}
