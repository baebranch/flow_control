// Code-defined node and edge types. These replace the old node_types/edge_types tables.

/** "markdown" fields are stored as Markdown text, edited with the WYSIWYG editor and rendered as Markdown on the node. */
export type FieldKind = 'text' | 'textarea' | 'number' | 'markdown';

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
  { slug: 'input', name: 'Input', description: 'A simple node with a Markdown label and handles on top and bottom.', fields: { label: 'markdown' }, labelField: 'label', handles: { source: ['a', 'c'], target: ['d', 'b'] } },
  { slug: 'output', name: 'Output', description: 'A simple node with a Markdown label and handles on top and bottom.', fields: { label: 'markdown' }, labelField: 'label', handles: { source: ['d', 'b'], target: ['a', 'c'] } },
  { slug: 'source', name: 'Source', description: 'A card node with 4 source handles and no targets.', fields: { title: 'text', body: 'markdown' }, labelField: 'title', handles: { source: ['c', 'a', 'b', 'd'], target: [] } },
  { slug: 'card', name: 'Card', description: 'Header and body node with source and target handles on every side.', fields: { title: 'text', body: 'markdown' }, labelField: 'title', handles: FOUR_SIDED },
  { slug: 'default', name: 'Default', description: 'A simple node with a Markdown label and source and target handles on every side.', fields: { label: 'markdown' }, labelField: 'label', handles: FOUR_SIDED },
  { slug: 'subflow', name: 'SubFlow', description: 'Entry point to a nested flow. Creating one creates its child flow; the title is the child flow name.', fields: { title: 'text', body: 'markdown' }, labelField: 'title', handles: FOUR_SIDED },
];

export const EDGE_TYPES: readonly EdgeTypeDef[] = [
  { slug: 'default', name: 'Default', description: 'Smooth bezier edge.' },
  { slug: 'straight', name: 'Straight', description: 'Straight line.' },
  { slug: 'step', name: 'Step', description: 'Vertical and horizontal lines only.' },
  { slug: 'smoothstep', name: 'Smooth Step', description: 'Step edge with rounded bends.' },
];

/** Where an edge draws arrowheads. "forward" points at the target; "backward" points at the source. */
export const EDGE_DIRECTIONS = [
  { slug: 'none', name: 'No arrow', description: 'Plain line.' },
  { slug: 'forward', name: 'Arrow at target', description: 'Arrowhead at the target end.' },
  { slug: 'backward', name: 'Arrow at source', description: 'Arrowhead at the source end.' },
  { slug: 'both', name: 'Arrows at both ends', description: 'Arrowheads at both ends.' },
] as const;

export type EdgeDirection = (typeof EDGE_DIRECTIONS)[number]['slug'];
export const EDGE_DIRECTION_SLUGS = EDGE_DIRECTIONS.map((d) => d.slug) as [EdgeDirection, ...EdgeDirection[]];
/** New edges point at their target unless told otherwise. */
export const DEFAULT_EDGE_DIRECTION: EdgeDirection = 'forward';

export function isEdgeDirection(value: unknown): value is EdgeDirection {
  return typeof value === 'string' && (EDGE_DIRECTION_SLUGS as string[]).includes(value);
}

export const NODE_TYPE_SLUGS = NODE_TYPES.map((t) => t.slug) as [string, ...string[]];
export const EDGE_TYPE_SLUGS = EDGE_TYPES.map((t) => t.slug) as [string, ...string[]];

export function getNodeType(slug: string): NodeTypeDef | undefined {
  return NODE_TYPES.find((t) => t.slug === slug);
}

/** Display text for a node: its label field, falling back to any string field. */
export function nodeLabel(type: string, data: Record<string, unknown>): string {
  const def = getNodeType(type);
  const preferred = def ? data[def.labelField] : undefined;
  if (typeof preferred === 'string' && preferred.trim() !== '') {
    // Markdown labels show as plain text in lists, search results and Mermaid.
    return def?.fields[def.labelField] === 'markdown' ? markdownToPlainText(preferred) || preferred : preferred;
  }
  for (const value of Object.values(data)) {
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return '';
}

/** Drops common Markdown syntax (headings, emphasis, code marks, links, list and quote markers) and joins the lines. */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // links and images keep their text
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '') // block markers
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g, '$1$2') // single * or _ emphasis
    .replace(/\\(.)/g, '$1') // escapes, including the "\" hard line break
    .replace(/\s+/g, ' ')
    .trim();
}
