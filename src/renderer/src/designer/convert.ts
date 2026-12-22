// Conversion between stored records and React Flow nodes/edges.
import { MarkerType, type Edge, type EdgeMarker, type Node } from '@xyflow/react';
import { isEdgeDirection, type EdgeDirection } from '../../../shared/registry';
import type { EdgeRecord, NodeRecord } from '../../../shared/types';

export type FlowNode = Node<Record<string, unknown>>;
export type FlowEdge = Edge;

export function toFlowNode(record: NodeRecord, previous?: FlowNode, highlighted = false): FlowNode {
  const node: FlowNode = {
    id: record.id,
    type: record.type,
    position: { x: record.x, y: record.y },
    data: record.data,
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
