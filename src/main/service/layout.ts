// Auto-layout for a flow's top-level nodes (nested nodes keep their position inside the parent).
import { Graph, layout } from '@dagrejs/dagre';
import type { FlowService } from './flow-service';
import type { Actor } from '../../shared/types';

const DEFAULT_WIDTH = 180;
const DEFAULT_HEIGHT = 80;

export type LayoutDirection = 'TB' | 'LR';

export interface LayoutResult {
  moved: number;
}

export function computeLayout(
  nodes: { id: string; parentId: string | null; width: number | null; height: number | null }[],
  edges: { source: string; target: string }[],
  direction: LayoutDirection = 'TB',
): { id: string; x: number; y: number }[] {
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
  g.setGraph({ rankdir: direction, nodesep: 50, ranksep: 70, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of top) g.setNode(n.id, { width: n.width ?? DEFAULT_WIDTH, height: n.height ?? DEFAULT_HEIGHT });
  for (const e of edges) {
    const s = rootOf(e.source);
    const t = rootOf(e.target);
    if (s !== t && ids.has(s) && ids.has(t)) g.setEdge(s, t);
  }
  layout(g);
  return top.map((n) => {
    const pos = g.node(n.id) as { x: number; y: number };
    const w = n.width ?? DEFAULT_WIDTH;
    const h = n.height ?? DEFAULT_HEIGHT;
    // dagre returns centres; React Flow positions are top-left corners.
    return { id: n.id, x: Math.round(pos.x - w / 2), y: Math.round(pos.y - h / 2) };
  });
}

export function applyLayout(service: FlowService, flowId: string, actor: Actor, direction: LayoutDirection = 'TB'): LayoutResult {
  const { nodes, edges } = service.getFlow(flowId);
  const positions = computeLayout(nodes, edges, direction);
  if (positions.length === 0) return { moved: 0 };
  service.moveNodes(positions, actor, 'apply_layout');
  return { moved: positions.length };
}
