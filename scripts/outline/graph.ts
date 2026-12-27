// Compiles a spec into flows, nodes and edges. A pure function: the same spec gives the same graph, every time.
import { createHash } from 'node:crypto';
import { computeLayout } from '../../src/main/service/layout.ts';
import { featurePath, STEP_VOCABULARY, stepEdges, stepPath, type Feature, type Group, type Spec, type Status } from './model.ts';

export type Direction = 'TB' | 'LR';

export interface GNode {
  /** Dotted path, for example "ask.chat-with-go.gate". Used as the Flow Control node id. */
  id: string;
  kind: string;
  template: 'card' | 'compact';
  sections: { header: boolean; body: boolean; subflow: boolean };
  /** Plain text title, for card nodes. */
  title: string | null;
  /** Markdown body. */
  body: string;
  /** The text as a reader would say it, used in diagrams. */
  label: string;
  width: number;
  height: number;
  x: number;
  y: number;
  /** Key of the flow this node opens, for subflow nodes. */
  opens: string | null;
  /** Feature status, for feature nodes. */
  status: Status | null;
}

export interface GEdge {
  id: string;
  source: string;
  target: string;
  label: string | null;
}

export interface GFlow {
  /** "map", "group:<id>" or "feature:<group>.<feature>". */
  key: string;
  name: string;
  description: string;
  direction: Direction;
  nodes: GNode[];
  edges: GEdge[];
}

export interface Graph {
  /** Parents before the flows they contain, in a fixed order. */
  flows: GFlow[];
}

const CARD_SIZE = { width: 280, height: 150 };
const STEP_SIZE = { width: 250, height: 80 };
const QUESTION_SIZE = { width: 250, height: 110 };

/** Feature titles carry their status so it shows in any renderer. Built is the unmarked default. */
function statusPrefix(status: Status): string {
  return status === 'built' ? '' : `[${status}] `;
}

function joinBody(...parts: (string | null)[]): string {
  return parts.filter((p): p is string => !!p).join('\n\n');
}

function uniqueEdgeId(base: string, taken: Set<string>): string {
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}~${n}`;
  taken.add(id);
  return id;
}

function arrange(nodes: GNode[], edges: GEdge[], direction: Direction): void {
  const positions = computeLayout(
    nodes.map((n) => ({ id: n.id, parentId: null, width: n.width, height: n.height })),
    edges,
    direction,
  );
  const byId = new Map(positions.map((p) => [p.id, p]));
  for (const n of nodes) {
    const p = byId.get(n.id)!;
    n.x = p.x;
    n.y = p.y;
  }
}

function surfaceNames(spec: Spec, ids: string[]): string {
  return ids.map((id) => spec.config.surfaces.find((s) => s.id === id)?.name ?? id).join(', ');
}

function featureNode(spec: Spec, g: Group, f: Feature): GNode {
  const path = featurePath(g, f);
  const title = `${statusPrefix(f.status)}${f.name}`;
  return {
    id: path,
    kind: 'process',
    template: 'card',
    sections: { header: true, body: true, subflow: true },
    title,
    body: joinBody(f.summary, `**Status:** ${f.status} · **Where:** ${surfaceNames(spec, f.surfaces)}`),
    label: title,
    ...CARD_SIZE,
    x: 0,
    y: 0,
    opens: `feature:${path}`,
    status: f.status,
  };
}

function stepNode(g: Group, f: Feature, s: Feature['steps'][number]): GNode {
  const size = s.type === 'check' ? QUESTION_SIZE : STEP_SIZE;
  return {
    id: stepPath(g, f, s),
    kind: STEP_VOCABULARY[s.type].kind,
    template: 'compact',
    sections: { header: false, body: true, subflow: false },
    title: null,
    body: joinBody(s.text, s.note ?? null),
    label: s.text,
    ...size,
    x: 0,
    y: 0,
    opens: null,
    status: null,
  };
}

function counts(g: Group): Record<Status, number> {
  const c: Record<Status, number> = { built: 0, partial: 0, planned: 0 };
  for (const f of g.features) c[f.status]++;
  return c;
}

export function buildGraph(spec: Spec): Graph {
  const { config, groups } = spec;
  const flows: GFlow[] = [];

  // Level 1: the product map. One node per group; an arrow wherever a feature hands off across groups.
  const mapNodes: GNode[] = groups.map((g) => {
    const c = counts(g);
    return {
      id: g.id,
      kind: 'process',
      template: 'card',
      sections: { header: true, body: true, subflow: true },
      title: g.name,
      body: joinBody(g.summary, `${g.features.length} features: ${c.built} built, ${c.partial} partial, ${c.planned} planned`),
      label: g.name,
      ...CARD_SIZE,
      x: 0,
      y: 0,
      opens: `group:${g.id}`,
      status: null,
    };
  });

  const groupOf = (path: string) => path.split('.', 1)[0];
  const crossing = new Map<string, { source: string; target: string; labels: string[] }>();
  for (const g of groups) {
    for (const l of g.links) {
      const a = groupOf(l.from);
      const b = groupOf(l.to);
      if (a === b) continue;
      const key = `${a}>${b}`;
      const entry = crossing.get(key) ?? { source: a, target: b, labels: [] };
      entry.labels.push(l.label ?? '');
      crossing.set(key, entry);
    }
  }
  const mapEdges: GEdge[] = [...crossing.entries()].map(([id, e]) => ({
    id,
    source: e.source,
    target: e.target,
    label: e.labels.length === 1 ? e.labels[0] || null : `${e.labels.length} hand-offs`,
  }));
  arrange(mapNodes, mapEdges, config.layout.map);
  flows.push({ key: 'map', name: config.product.name, description: config.product.summary, direction: config.layout.map, nodes: mapNodes, edges: mapEdges });

  // Levels 2 and 3, each group followed by its features.
  for (const g of groups) {
    const nodes = g.features.map((f) => featureNode(spec, g, f));
    const taken = new Set<string>();
    const edges: GEdge[] = [];
    for (const l of g.links) {
      if (groupOf(l.to) !== g.id) continue;
      edges.push({ id: uniqueEdgeId(`${l.from}>${l.to}`, taken), source: l.from, target: l.to, label: l.label ?? null });
    }
    arrange(nodes, edges, config.layout.group);
    flows.push({ key: `group:${g.id}`, name: g.name, description: g.summary, direction: config.layout.group, nodes, edges });

    for (const f of g.features) {
      const stepNodes = f.steps.map((s) => stepNode(g, f, s));
      const stepTaken = new Set<string>();
      const stepEdgeList: GEdge[] = stepEdges(f).map((e) => ({
        id: uniqueEdgeId(`${g.id}.${f.id}.${e.from}>${e.to}`, stepTaken),
        source: `${g.id}.${f.id}.${e.from}`,
        target: `${g.id}.${f.id}.${e.to}`,
        label: e.label,
      }));
      arrange(stepNodes, stepEdgeList, config.layout.feature);
      const title = `${statusPrefix(f.status)}${f.name}`;
      flows.push({ key: `feature:${featurePath(g, f)}`, name: title, description: f.summary, direction: config.layout.feature, nodes: stepNodes, edges: stepEdgeList });
    }
  }
  return { flows };
}

/** A fingerprint of everything that defines the charts. Equal hashes mean identical charts. */
export function graphHash(graph: Graph): string {
  const canonical = graph.flows.map((f) => ({
    key: f.key,
    name: f.name,
    direction: f.direction,
    nodes: f.nodes.map((n) => [n.id, n.kind, n.template, n.title, n.body, n.x, n.y, n.width, n.height, n.opens]),
    edges: f.edges.map((e) => [e.id, e.source, e.target, e.label]),
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
