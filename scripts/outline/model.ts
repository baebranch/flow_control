// The outline spec: a fixed vocabulary for describing a product as groups, features and steps.
// The same spec always compiles to the same flows, so the vocabulary is closed on purpose.
import { z } from 'zod';

export const STEP_TYPES = ['trigger', 'ask', 'do', 'check', 'use', 'result', 'end'] as const;
export type StepType = (typeof STEP_TYPES)[number];

/** What each step type means to a reader, and the Flow Control node kind it always becomes. */
export const STEP_VOCABULARY: Record<StepType, { kind: string; label: string; meaning: string }> = {
  trigger: { kind: 'start', label: 'Start', meaning: 'Something starts this feature. Exactly one, and it comes first.' },
  ask: { kind: 'input', label: 'Input', meaning: 'A person or another system supplies something.' },
  do: { kind: 'process', label: 'Action', meaning: 'The system or a person does work.' },
  check: { kind: 'decision', label: 'Question', meaning: 'A question with labelled answers. Written as a question.' },
  use: { kind: 'resource', label: 'Uses', meaning: 'A store, provider or outside service is consulted.' },
  result: { kind: 'output', label: 'Result', meaning: 'Something is shown, sent or saved.' },
  end: { kind: 'stop', label: 'End', meaning: 'A path finishes. A feature can have several.' },
};

export const STATUSES = ['built', 'partial', 'planned'] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_MEANING: Record<Status, string> = {
  built: 'Works as described today. Known gaps list limits worth knowing.',
  partial: 'Only part of it exists, or it exists but people cannot reach it yet. See the known gaps.',
  planned: 'Designed but not built.',
};

/** Reference kinds. gql, rest and mcp are checked against the code. doc and file must exist. cmd is free text. */
export const REF_NAMESPACES = ['gql', 'rest', 'mcp', 'doc', 'file', 'cmd'] as const;
export type RefNamespace = (typeof REF_NAMESPACES)[number];

const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const slug = z.string().regex(SLUG, 'Use lower-case words joined by hyphens, for example "ask-a-question"').max(40);
const text = z.string().trim().min(1);
const direction = z.enum(['TB', 'LR']);
const count = z.number().int().positive();

const ignoreItem = z.object({ name: z.string().min(1), reason: z.string().min(1) }).strict();

export const configSchema = z
  .object({
    product: z.object({ id: slug, name: text, summary: text }).strict(),
    surfaces: z.array(z.object({ id: slug, name: text }).strict()).min(1),
    limits: z.object({ groups: count, features: count, steps: count, label: count }).strict(),
    layout: z.object({ map: direction, group: direction, feature: direction }).strict(),
    refs: z
      .object({
        /** Folder the ref files and paths are relative to, itself relative to the config file. */
        root: z.string().min(1),
        /** Folders holding .gql schema files. */
        gql: z.array(z.string()),
        /** Markdown files with a "| METHOD | `path` |" route table. */
        rest: z.array(z.string()),
        /** Source files that register MCP tools by name. */
        mcp: z.array(z.string()),
      })
      .strict(),
    ignore: z
      .object({ gql: z.array(ignoreItem).default([]), rest: z.array(ignoreItem).default([]), mcp: z.array(ignoreItem).default([]) })
      .strict()
      .default({ gql: [], rest: [], mcp: [] }),
    output: z.object({ flow: z.string().min(1), docs: z.string().min(1) }).strict(),
  })
  .strict();

const step = z
  .object({
    id: slug,
    type: z.enum(STEP_TYPES),
    text,
    /** An extra sentence shown under the text, for exceptions the reader should not miss. */
    note: text.optional(),
    /** Where this step goes next, when not the following step. */
    to: slug.optional(),
    /** Label for the outgoing arrow of a non-question step. */
    label: text.optional(),
    /** Shorthand for a two-way question. */
    yes: slug.optional(),
    no: slug.optional(),
    /** Answer label -> step id, for a question with other answers. */
    branches: z.record(z.string().min(1), slug).optional(),
  })
  .strict();

const feature = z
  .object({
    id: slug,
    name: text,
    summary: text,
    status: z.enum(STATUSES),
    surfaces: z.array(slug).min(1),
    refs: z.array(z.string().min(1)).default([]),
    gaps: z.array(text).default([]),
    steps: z.array(step).min(1),
  })
  .strict();

const link = z.object({ from: z.string().min(1), to: z.string().min(1), label: text.optional() }).strict();

const group = z
  .object({
    id: slug,
    name: text,
    summary: text,
    order: z.number().int(),
    features: z.array(feature).min(1),
    /** Hand-offs from a feature here to any feature, written as "group.feature". */
    links: z.array(link).default([]),
  })
  .strict();

export const groupFileSchema = z.object({ group }).strict();

export type Config = z.infer<typeof configSchema>;
export type Step = z.infer<typeof step>;
export type Feature = z.infer<typeof feature>;
export type Link = z.infer<typeof link>;
export type Group = z.infer<typeof group>;

export interface Spec {
  /** Folder holding outline.config.yaml. */
  dir: string;
  config: Config;
  /** In build order: by "order", then file name. */
  groups: Group[];
}

export interface StepEdge {
  from: string;
  to: string;
  label: string | null;
}

/**
 * The arrows inside a feature, in a fixed order: step by step, and for a question its answers as written.
 * A step with no "to" runs into the next step in the list.
 */
export function stepEdges(f: Feature): StepEdge[] {
  const edges: StepEdge[] = [];
  f.steps.forEach((s, i) => {
    if (s.type === 'end') return;
    if (s.type === 'check') {
      if (s.branches) {
        for (const [label, to] of Object.entries(s.branches)) edges.push({ from: s.id, to, label });
      } else {
        if (s.yes) edges.push({ from: s.id, to: s.yes, label: 'Yes' });
        if (s.no) edges.push({ from: s.id, to: s.no, label: 'No' });
      }
      return;
    }
    const to = s.to ?? f.steps[i + 1]?.id;
    if (to) edges.push({ from: s.id, to, label: s.label ?? null });
  });
  return edges;
}

export function featurePath(g: Group, f: Feature): string {
  return `${g.id}.${f.id}`;
}

export function stepPath(g: Group, f: Feature, s: Step): string {
  return `${g.id}.${f.id}.${s.id}`;
}
