// Conversion between stored records and React Flow nodes/edges.
import type { Edge, Node } from '@xyflow/react';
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

export function toFlowEdge(record: EdgeRecord, previous?: FlowEdge): FlowEdge {
  return {
    id: record.id,
    source: record.source,
    target: record.target,
    sourceHandle: record.sourceHandle,
    targetHandle: record.targetHandle,
    type: record.type,
    label: record.label ?? undefined,
    data: record.data,
    selected: previous?.selected ?? false,
  };
}
