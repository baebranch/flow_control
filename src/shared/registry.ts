// Code-defined node and edge definitions.
//
// A node has three independent parts:
//   kind      what the node is (process, decision, start, ...). Shown as a corner icon and a border colour.
//   template  how it is laid out and styled (card, compact).
//   sections  which parts it shows: header (title), body (Markdown) and subflow (a nested flow).
// Every node has one handle per side, and each handle can start or end an edge.

/** "markdown" fields are stored as Markdown text, edited with the WYSIWYG editor and rendered as Markdown on the node. */
export type FieldKind = 'text' | 'textarea' | 'number' | 'markdown';

// ----- kinds ----------------------------------------------------------------

export type KindShape = 'square' | 'diamond' | 'parallelogram' | 'parallelogram-flip' | 'hexagon' | 'circle' | 'octagon';

export interface NodeKindDef {
  slug: string;
  name: string;
  description: string;
  /** The icon drawn in the node's corner. */
  shape: KindShape;
  /** Default highlight colour (hex). A project can override it. */
  color: string;
}

export const NODE_KINDS: readonly NodeKindDef[] = [
  { slug: 'process', name: 'Process', description: 'A step, task or piece of work.', shape: 'square', color: '#6c757d' },
  { slug: 'decision', name: 'Decision', description: 'A branch point or question.', shape: 'diamond', color: '#fd7e14' },
  { slug: 'input', name: 'Input', description: 'Data or a request entering the flow.', shape: 'parallelogram', color: '#20c997' },
  { slug: 'output', name: 'Output', description: 'Data or a result leaving the flow.', shape: 'parallelogram-flip', color: '#6f42c1' },
  { slug: 'resource', name: 'Resource', description: 'A system, store, document or other thing the flow uses.', shape: 'hexagon', color: '#0dcaf0' },
  { slug: 'start', name: 'Start', description: 'Where the flow begins.', shape: 'circle', color: '#198754' },
  { slug: 'stop', name: 'Stop', description: 'Where the flow ends.', shape: 'octagon', color: '#dc3545' },
];

export const NODE_KIND_SLUGS = NODE_KINDS.map((k) => k.slug) as [string, ...string[]];
export const DEFAULT_KIND = 'process';

export function getNodeKind(slug: string): NodeKindDef | undefined {
  return NODE_KINDS.find((k) => k.slug === slug);
}

/** kind slug -> hex colour, for every kind. Project overrides win over the defaults. */
export type KindColors = Record<string, string>;

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function defaultKindColors(): KindColors {
  return Object.fromEntries(NODE_KINDS.map((k) => [k.slug, k.color]));
}

// ----- templates and sections ----------------------------------------------

export interface NodeSections {
  /** A plain-text title. */
  header: boolean;
  /** A Markdown body. */
  body: boolean;
  /** An entry point to a nested flow. Turning it on creates the child flow. */
  subflow: boolean;
}

export const SECTION_NAMES = ['header', 'body', 'subflow'] as const;
export type SectionName = (typeof SECTION_NAMES)[number];

/** The data field behind each section. Subflow keeps its flow id in data.flowId, which the service owns. */
export const SECTION_FIELDS: Record<'header' | 'body', { field: string; kind: FieldKind }> = {
  header: { field: 'title', kind: 'text' },
  body: { field: 'body', kind: 'markdown' },
};

/** The data fields a set of sections shows. The subflow section has no field of its own. */
export function fieldsForSections(sections: NodeSections): Record<string, FieldKind> {
  const fields: Record<string, FieldKind> = {};
  if (sections.header) fields[SECTION_FIELDS.header.field] = SECTION_FIELDS.header.kind;
  if (sections.body) fields[SECTION_FIELDS.body.field] = SECTION_FIELDS.body.kind;
  return fields;
}

export interface NodeTemplateDef {
  slug: string;
  name: string;
  description: string;
  /** Sections a new node of this template starts with. */
  sections: NodeSections;
  minWidth: number;
  minHeight: number;
}

export const NODE_TEMPLATES: readonly NodeTemplateDef[] = [
  { slug: 'card', name: 'Card', description: 'Title and body, with a divider between them.', sections: { header: true, body: true, subflow: false }, minWidth: 100, minHeight: 100 },
  { slug: 'compact', name: 'Compact', description: 'A short, body-only node.', sections: { header: false, body: true, subflow: false }, minWidth: 150, minHeight: 40 },
];

export const NODE_TEMPLATE_SLUGS = NODE_TEMPLATES.map((t) => t.slug) as [string, ...string[]];
export const DEFAULT_TEMPLATE = 'card';

export function getNodeTemplate(slug: string): NodeTemplateDef | undefined {
  return NODE_TEMPLATES.find((t) => t.slug === slug);
}

export function templateSections(slug: string): NodeSections {
  return { ...(getNodeTemplate(slug) ?? NODE_TEMPLATES[0]).sections };
}

// ----- legacy node types ----------------------------------------------------

/** The node "types" used before kinds, templates and sections existed. Still accepted as input. */
export const LEGACY_NODE_TYPES = ['input', 'output', 'source', 'card', 'default', 'subflow'] as const;
export type LegacyNodeType = (typeof LEGACY_NODE_TYPES)[number];

export function isLegacyNodeType(value: unknown): value is LegacyNodeType {
  return typeof value === 'string' && (LEGACY_NODE_TYPES as readonly string[]).includes(value);
}

const LEGACY_SHAPES: Record<LegacyNodeType, { kind: string; template: string; sections: NodeSections }> = {
  card: { kind: 'process', template: 'card', sections: { header: true, body: true, subflow: false } },
  default: { kind: 'process', template: 'compact', sections: { header: false, body: true, subflow: false } },
  input: { kind: 'input', template: 'compact', sections: { header: false, body: true, subflow: false } },
  output: { kind: 'output', template: 'compact', sections: { header: false, body: true, subflow: false } },
  source: { kind: 'start', template: 'card', sections: { header: true, body: true, subflow: false } },
  subflow: { kind: 'process', template: 'card', sections: { header: true, body: true, subflow: true } },
};

/** Maps an old node type to a kind, template and sections. Label-only types kept their text in "label"; it is now the body. */
export function fromLegacyType(type: LegacyNodeType, data: Record<string, unknown> = {}): { kind: string; template: string; sections: NodeSections; data: Record<string, unknown> } {
  const shape = LEGACY_SHAPES[type];
  const next = { ...data };
  if ('label' in next) {
    if (!('body' in next)) next.body = next.label;
    delete next.label;
  }
  return { kind: shape.kind, template: shape.template, sections: { ...shape.sections }, data: next };
}

// ----- handles --------------------------------------------------------------

/** One handle per side: top, right, bottom, left. Each one can start or end an edge. */
export const HANDLE_IDS = ['t', 'r', 'b', 'l'] as const;
export type HandleId = (typeof HANDLE_IDS)[number];
/** Used when an edge is created without naming a handle. */
export const DEFAULT_SOURCE_HANDLE: HandleId = 'b';
export const DEFAULT_TARGET_HANDLE: HandleId = 't';

export function isHandleId(value: unknown): value is HandleId {
  return typeof value === 'string' && (HANDLE_IDS as readonly string[]).includes(value);
}

/**
 * Where an old handle id sat on its old node type. Used when migrating edges and when translating old input.
 * Returns undefined for an id the type never had.
 */
export function legacyHandleSide(type: string, handle: string | null, role: 'source' | 'target'): HandleId | undefined {
  if (handle === null) return role === 'source' ? DEFAULT_SOURCE_HANDLE : DEFAULT_TARGET_HANDLE;
  const sides: Record<string, Record<string, HandleId>> = {
    card: { a: 't', b: 'b', c: 't', d: 'b', e: 'l', f: 'r', g: 'l', h: 'r' },
    default: { a: 't', b: 'b', c: 't', d: 'b', e: 'l', f: 'r', g: 'l', h: 'r' },
    subflow: { a: 't', b: 'b', c: 't', d: 'b', e: 'l', f: 'r', g: 'l', h: 'r' },
    source: { a: 't', b: 'r', c: 'b', d: 'l' },
    input: { a: 'b', b: 'b', c: 't', d: 't' },
    output: { a: 't', b: 't', c: 'b', d: 'b' },
  };
  return sides[type]?.[handle];
}

// ----- edges ----------------------------------------------------------------

export interface EdgeTypeDef {
  slug: string;
  name: string;
  description: string;
}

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

export const EDGE_TYPE_SLUGS = EDGE_TYPES.map((t) => t.slug) as [string, ...string[]];

/** Display text for a node: its title, then its body as plain text, then any other string field. */
export function nodeLabel(data: Record<string, unknown>): string {
  const title = data.title;
  if (typeof title === 'string' && title.trim() !== '') return title;
  const body = data.body;
  // Markdown shows as plain text in lists, search results and Mermaid.
  if (typeof body === 'string' && body.trim() !== '') return markdownToPlainText(body) || body;
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'flowId' && typeof value === 'string' && value.trim() !== '') return value;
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
