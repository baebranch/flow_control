// Conversion between stored records and React Flow nodes/edges.
import { MarkerType, type Edge, type EdgeMarker, type Node } from '@xyflow/react';
import type { CSSProperties } from 'react';
import { defaultKindColors, isEdgeDirection, type EdgeDirection, type KindColors, type NodeSections } from '../../../shared/registry';
import type { EdgeRecord, NodeImport, NodeLink, NodeRecord } from '../../../shared/types';

export function kindColor(colors: KindColors, kind: string): string {
  return colors[kind] ?? defaultKindColors()[kind] ?? '#6c757d';
}

/** What every canvas node carries: its kind, template and sections, and the stored fields (title, body, flowId). */
export interface FlowNodeData extends Record<string, unknown> {
  kind: string;
  template: string;
  sections: NodeSections;
  fields: Record<string, unknown>;
  /** Set when the subflow is another project file. */
  link: NodeLink | null;
  /** Files copied into the subflow, refreshed from those files. */
  imports: NodeImport[];
}

/** All nodes render with one component. */
export const FLOW_NODE_TYPE = 'flow';

export type FlowNode = Node<FlowNodeData>;
export type FlowEdge = Edge;

export function toFlowNode(record: NodeRecord, previous?: FlowNode, highlighted = false, colors: KindColors = defaultKindColors()): FlowNode {
  const node: FlowNode = {
    id: record.id,
    type: FLOW_NODE_TYPE,
    position: { x: record.x, y: record.y },
    data: { kind: record.kind, template: record.template, sections: record.sections, fields: record.data, link: record.link ?? null, imports: record.imports ?? [] },
    // The kind's colour: the node's border highlight and corner icon read it.
    style: { '--kind-color': kindColor(colors, record.kind) } as CSSProperties,
    selected: previous?.selected ?? false,
    className: highlighted ? 'ai-highlight' : undefined,
  };
  if (record.width !== null) node.width = record.width;
  if (record.height !== null) node.height = record.height;
  if (record.parentId) {
    node.parentId = record.parentId;
    node.extent = 'parent';
  }
  return node;
}

// No colour here: it would become part of the marker's SVG id. With <ReactFlow defaultMarkerColor={null}>
// the arrowhead has no inline colour, and designer.css paints it with the theme's edge colour.
const ARROW: EdgeMarker = { type: MarkerType.ArrowClosed, width: 27, height: 27 };

export function toFlowEdge(record: EdgeRecord, previous?: FlowEdge): FlowEdge {
  const edge: FlowEdge = {
    id: record.id,
    source: record.source,
    target: record.target,
    sourceHandle: record.sourceHandle,
    targetHandle: record.targetHandle,
    type: record.type,
    label: record.label ?? undefined,
    data: { ...record.data, direction: record.direction },
    selected: previous?.selected ?? false,
  };
  if (record.direction === 'forward' || record.direction === 'both') edge.markerEnd = ARROW;
  if (record.direction === 'backward' || record.direction === 'both') edge.markerStart = ARROW;
  return edge;
}

/** The stored arrow direction of a React Flow edge built by toFlowEdge. */
export function edgeDirection(edge: FlowEdge): EdgeDirection {
  const direction = edge.data?.direction;
  return isEdgeDirection(direction) ? direction : 'none';
}
