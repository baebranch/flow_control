// Rules every spec must pass before it is compiled. They keep charts readable and structure predictable.
import { REF_NAMESPACES, stepEdges, type Feature, type Group, type Spec } from './model.ts';

const NAME_MAX = 60;
const SUMMARY_MAX = 220;
const BRANCH_LABEL_MAX = 40;

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const v of values) (seen.has(v) ? dup : seen).add(v);
  return [...dup];
}

function lintFeature(g: Group, f: Feature, spec: Spec, out: string[]): void {
  const where = `${g.id}.${f.id}`;
  const { limits, surfaces } = spec.config;
  const err = (msg: string) => out.push(`${where}: ${msg}`);

  if (f.name.length > NAME_MAX) err(`name is ${f.name.length} characters; the limit is ${NAME_MAX}`);
  if (f.summary.length > SUMMARY_MAX) err(`summary is ${f.summary.length} characters; the limit is ${SUMMARY_MAX}`);
  if (f.steps.length > limits.steps) err(`${f.steps.length} steps; the limit is ${limits.steps}. Split the feature.`);
  for (const s of f.surfaces) if (!surfaces.some((x) => x.id === s)) err(`unknown surface "${s}"`);
  for (const d of duplicates(f.surfaces)) err(`surface "${d}" is listed twice`);

  for (const ref of f.refs) {
    const ns = ref.split(':', 1)[0];
    if (!(REF_NAMESPACES as readonly string[]).includes(ns) || ref.length === ns.length + 1) err(`ref "${ref}" must look like <${REF_NAMESPACES.join('|')}>:<value>`);
  }
  if (f.status !== 'planned' && f.refs.length === 0) err(`${f.status} features need at least one ref so the claim can be checked against the code`);
  if (f.status === 'planned' && f.refs.some((r) => r.startsWith('gql:') || r.startsWith('rest:') || r.startsWith('mcp:'))) {
    err('a planned feature cannot claim code operations; mark it partial if some of it exists');
  }

  const ids = f.steps.map((s) => s.id);
  for (const d of duplicates(ids)) err(`step id "${d}" is used twice`);
  const known = new Set(ids);

  const triggers = f.steps.filter((s) => s.type === 'trigger');
  if (triggers.length !== 1) err(`needs exactly one trigger step (has ${triggers.length})`);
  else if (f.steps[0].type !== 'trigger') err('the trigger must be the first step');
  if (!f.steps.some((s) => s.type === 'end')) err('needs at least one end step');

  f.steps.forEach((s, i) => {
    const at = `${where}.${s.id}`;
    const bad = (msg: string) => out.push(`${at}: ${msg}`);
    if (s.text.length > limits.label) bad(`text is ${s.text.length} characters; the limit is ${limits.label}`);
    const questionFields = [s.yes, s.no, s.branches].filter((v) => v !== undefined).length;
    if (s.type === 'check') {
      if (!s.text.endsWith('?')) bad('a question step must be written as a question ending in "?"');
      if (s.to || s.label) bad('a question step uses yes/no or branches, not to/label');
      if (s.branches && (s.yes || s.no)) bad('use either yes/no or branches, not both');
      if (s.branches) {
        const labels = Object.keys(s.branches);
        if (labels.length < 2) bad('branches needs at least two answers');
        for (const l of labels) if (l.length > BRANCH_LABEL_MAX) bad(`answer "${l}" is longer than ${BRANCH_LABEL_MAX} characters`);
      } else if (!s.yes || !s.no) bad('a question step needs both yes and no (or branches)');
    } else {
      if (questionFields > 0) bad('only question steps can have yes/no/branches');
      if (s.type === 'end') {
        if (s.to || s.label) bad('an end step cannot continue');
      } else if (!s.to && i === f.steps.length - 1) {
        bad('the last step has nowhere to go; make it an end step or give it "to"');
      }
      if (s.to === s.id) bad('a step cannot go to itself');
      if (s.type === 'trigger' && i !== 0) bad('trigger must be first');
    }
  });

  const edges = stepEdges(f);
  for (const e of edges) {
    if (!known.has(e.to)) err(`step "${e.from}" points to unknown step "${e.to}"`);
    if (e.to === f.steps[0]?.id && f.steps[0].type === 'trigger') err(`step "${e.from}" points back to the trigger; use a different step`);
  }
  const valid = edges.filter((e) => known.has(e.to));

  // Every step must be reachable from the trigger, and every reachable step must be able to finish.
  const next = new Map<string, string[]>();
  const prev = new Map<string, string[]>();
  for (const e of valid) {
    next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
    prev.set(e.to, [...(prev.get(e.to) ?? []), e.from]);
  }
  const walk = (starts: string[], edgesOf: Map<string, string[]>): Set<string> => {
    const seen = new Set(starts);
    const queue = [...starts];
    while (queue.length) {
      for (const n of edgesOf.get(queue.shift()!) ?? []) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    return seen;
  };
  const reachable = walk(triggers.length ? [triggers[0].id] : [], next);
  for (const s of f.steps) if (!reachable.has(s.id)) err(`step "${s.id}" cannot be reached from the trigger`);
  const canFinish = walk(f.steps.filter((s) => s.type === 'end').map((s) => s.id), prev);
  for (const s of f.steps) if (reachable.has(s.id) && !canFinish.has(s.id)) err(`step "${s.id}" can never reach an end step`);
}

/** Returns every problem found. An empty list means the spec is valid. */
export function lintSpec(spec: Spec): string[] {
  const out: string[] = [];
  const { limits, surfaces } = spec.config;

  if (spec.groups.length > limits.groups) out.push(`${spec.groups.length} groups; the limit is ${limits.groups}`);
  for (const d of duplicates(spec.groups.map((g) => g.id))) out.push(`group id "${d}" is used twice`);
  for (const d of duplicates(surfaces.map((s) => s.id))) out.push(`surface id "${d}" is used twice in the config`);
  for (const d of duplicates(spec.groups.map((g) => String(g.order)))) out.push(`group order ${d} is used twice, so the order is not fixed`);

  const featureKeys = new Set<string>();
  for (const g of spec.groups) {
    if (g.name.length > NAME_MAX) out.push(`${g.id}: name is ${g.name.length} characters; the limit is ${NAME_MAX}`);
    if (g.summary.length > SUMMARY_MAX) out.push(`${g.id}: summary is ${g.summary.length} characters; the limit is ${SUMMARY_MAX}`);
    if (g.features.length > limits.features) out.push(`${g.id}: ${g.features.length} features; the limit is ${limits.features}`);
    for (const d of duplicates(g.features.map((f) => f.id))) out.push(`${g.id}: feature id "${d}" is used twice`);
    for (const f of g.features) {
      featureKeys.add(`${g.id}.${f.id}`);
      lintFeature(g, f, spec, out);
    }
  }

  for (const g of spec.groups) {
    const seen = new Set<string>();
    for (const l of g.links) {
      const at = `${g.id}: link ${l.from} -> ${l.to}`;
      if (!featureKeys.has(l.from)) out.push(`${at}: unknown feature "${l.from}"`);
      if (!featureKeys.has(l.to)) out.push(`${at}: unknown feature "${l.to}"`);
      if (l.from === l.to) out.push(`${at}: a feature cannot link to itself`);
      if (!l.from.startsWith(`${g.id}.`)) out.push(`${at}: a link must start from a feature in the group that declares it`);
      if (l.label && l.label.length > limits.label) out.push(`${at}: label is longer than ${limits.label} characters`);
      const key = `${l.from}>${l.to}>${l.label ?? ''}`;
      if (seen.has(key)) out.push(`${at}: written twice`);
      seen.add(key);
    }
  }
  return out;
}
