// Code-defined node and edge types. These replace the old node_types/edge_types tables.

export type FieldKind = 'text' | 'textarea' | 'number';

export interface NodeTypeDef {
  slug: string;
  name: string;
  description: string;
  fields: Record<string, FieldKind>;
  /** Field shown as the node's title in lists, search and Mermaid output. */
  labelField: string;
  /** Handle ids rendered by the node component. The first of each list is the default (bottom source, top target). */
  handles: { source: readonly string[]; target: readonly string[] };
}

const FOUR_SIDED = { source: ['b', 'c', 'f', 'g'], target: ['a', 'd', 'e', 'h'] } as const;

export interface EdgeTypeDef {
  slug: string;
  name: string;
  description: string;
}

export const NODE_TYPES: readonly NodeTypeDef[] = [
  { slug: 'input', name: 'Input', description: 'A simple node with a label and handles on top and bottom.', fields: { label: 'textarea' }, labelField: 'label', handles: { source: ['a', 'c'], target: ['d', 'b'] } },
  { slug: 'output', name: 'Output', description: 'A simple node with a label and handles on top and bottom.', fields: { label: 'textarea' }, labelField: 'label', handles: { source: ['d', 'b'], target: ['a', 'c'] } },
  { slug: 'source', name: 'Source', description: 'A card node with 4 source handles and no targets.', fields: { title: 'text', body: 'textarea' }, labelField: 'title', handles: { source: ['c', 'a', 'b', 'd'], target: [] } },
  { slug: 'card', name: 'Card', description: 'Header and body node with source and target handles on every side.', fields: { title: 'text', body: 'textarea' }, labelField: 'title', handles: FOUR_SIDED },
  { slug: 'default', name: 'Default', description: 'A simple node with source and target handles on every side.', fields: { label: 'textarea' }, labelField: 'label', handles: FOUR_SIDED },
  { slug: 'subflow', name: 'SubFlow', description: 'Entry point to a nested flow. Creating one creates its child flow; the title is the child flow name.', fields: { title: 'text', body: 'textarea' }, labelField: 'title', handles: FOUR_SIDED },
];

export const EDGE_TYPES: readonly EdgeTypeDef[] = [
  { slug: 'default', name: 'Default', description: 'Smooth bezier edge.' },
  { slug: 'straight', name: 'Straight', description: 'Straight line.' },
  { slug: 'step', name: 'Step', description: 'Vertical and horizontal lines only.' },
  { slug: 'smoothstep', name: 'Smooth Step', description: 'Step edge with rounded bends.' },
];

export const NODE_TYPE_SLUGS = NODE_TYPES.map((t) => t.slug) as [string, ...string[]];
export const EDGE_TYPE_SLUGS = EDGE_TYPES.map((t) => t.slug) as [string, ...string[]];

export function getNodeType(slug: string): NodeTypeDef | undefined {
  return NODE_TYPES.find((t) => t.slug === slug);
}

/** Display text for a node: its label field, falling back to any string field. */
export function nodeLabel(type: string, data: Record<string, unknown>): string {
  const def = getNodeType(type);
  const preferred = def ? data[def.labelField] : undefined;
  if (typeof preferred === 'string' && preferred.trim() !== '') return preferred;
  for (const value of Object.values(data)) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return '';
}
