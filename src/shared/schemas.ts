// zod schemas for every FlowService input. IPC and MCP both validate through these.
import { z } from 'zod';
import { DEFAULT_EDGE_DIRECTION, EDGE_DIRECTION_SLUGS, EDGE_TYPE_SLUGS, HEX_COLOR, LEGACY_NODE_TYPES, NODE_KIND_SLUGS, NODE_TEMPLATE_SLUGS } from './registry';

const id = z.string().min(1).max(200);
const finite = z.number().finite();
const size = z.number().finite().positive().max(100_000);
const data = z.record(z.string(), z.unknown());

export const viewportSchema = z.object({ x: finite, y: finite, zoom: z.number().finite().positive().max(100) }).strict();

export const nodeKindSchema = z.enum(NODE_KIND_SLUGS);
export const nodeTemplateSchema = z.enum(NODE_TEMPLATE_SLUGS);
/** The node types from before kinds, templates and sections. Accepted as a shortcut that sets all three. */
export const legacyNodeTypeSchema = z.enum(LEGACY_NODE_TYPES);
export const nodeSectionsSchema = z.object({ header: z.boolean(), body: z.boolean(), subflow: z.boolean() }).strict();
export const nodeSectionsPatchSchema = nodeSectionsSchema.partial();
/** Colour overrides keyed by kind slug. */
export const kindColorsSchema = z
  .record(z.string(), z.string().regex(HEX_COLOR, 'Use a hex colour like #1a2b3c'))
  .refine((v) => Object.keys(v).every((k) => (NODE_KIND_SLUGS as string[]).includes(k)), 'Unknown node kind');
export const edgeTypeSchema = z.enum(EDGE_TYPE_SLUGS);
export const edgeDirectionSchema = z.enum(EDGE_DIRECTION_SLUGS);

export const createNodeSchema = z
  .object({
    id: id.optional(),
    /** Id for the child flow when the node has a subflow section. Defaults to "<id>.flow" when id is given, else random. */
    childFlowId: id.optional(),
    flowId: id,
    kind: nodeKindSchema.optional(),
    template: nodeTemplateSchema.optional(),
    /** Sections to show. Missing ones follow the template. */
    sections: nodeSectionsPatchSchema.optional(),
    /** Deprecated shortcut for kind, template and sections. */
    type: legacyNodeTypeSchema.optional(),
    x: finite.default(0),
    y: finite.default(0),
    width: size.nullable().optional(),
    height: size.nullable().optional(),
    parentId: id.nullable().optional(),
    data: data.default({}),
  })
  .strict();

export const updateNodeSchema = z
  .object({
    id,
    kind: nodeKindSchema.optional(),
    template: nodeTemplateSchema.optional(),
    sections: nodeSectionsPatchSchema.optional(),
    /** Deprecated shortcut for kind, template and sections. */
    type: legacyNodeTypeSchema.optional(),
    x: finite.optional(),
    y: finite.optional(),
    width: size.nullable().optional(),
    height: size.nullable().optional(),
    parentId: id.nullable().optional(),
    /** Merged into existing data. A key set to null is removed. */
    data: data.optional(),
  })
  .strict();

export const moveNodesSchema = z
  .array(
    z
      .object({
        id,
        x: finite,
        y: finite,
        width: size.nullable().optional(),
        height: size.nullable().optional(),
      })
      .strict(),
  )
  .min(1)
  .max(10_000);

export const idListSchema = z.array(id).min(1).max(10_000);

export const createEdgeSchema = z
  .object({
    id: id.optional(),
    flowId: id,
    source: id,
    target: id,
    sourceHandle: z.string().max(100).nullable().optional(),
    targetHandle: z.string().max(100).nullable().optional(),
    type: edgeTypeSchema.default('default'),
    label: z.string().max(1000).nullable().optional(),
    direction: edgeDirectionSchema.default(DEFAULT_EDGE_DIRECTION),
    data: data.default({}),
  })
  .strict();

export const updateEdgeSchema = z
  .object({
    id,
    source: id.optional(),
    target: id.optional(),
    sourceHandle: z.string().max(100).nullable().optional(),
    targetHandle: z.string().max(100).nullable().optional(),
    type: edgeTypeSchema.optional(),
    label: z.string().max(1000).nullable().optional(),
    direction: edgeDirectionSchema.optional(),
    data: data.optional(),
  })
  .strict();

export const updateFlowSchema = z
  .object({
    id,
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
  })
  .strict();

export const updateMetaSchema = z
  .object({
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
  })
  .strict();

export const createProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(10_000).default(''),
    /** Project id. Random when omitted. Pass the same id to get the same project again. */
    id: id.optional(),
    /** Id of the root flow. Defaults to "<id>.root" when id is given, else random. */
    rootFlowId: id.optional(),
  })
  .strict();

export const searchSchema = z.string().trim().min(1).max(500);

// ----- import (also the shape export produces) ---------------------------------

const linkInput = z.object({ path: z.string().min(1).max(4096), absolutePath: z.string().min(1).max(4096).optional() }).strict();

const importEdgeSchema = z
  .object({
    /** Edges without an id get "<source>-><target>" (with #2, #3 for repeats). */
    id: id.optional(),
    source: id,
    target: id,
    sourceHandle: z.string().max(100).nullable().optional(),
    targetHandle: z.string().max(100).nullable().optional(),
    type: edgeTypeSchema.optional(),
    label: z.string().max(1000).nullable().optional(),
    direction: edgeDirectionSchema.optional(),
    data: data.optional(),
  })
  .strict();

export interface ImportEdgeInput {
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  type?: string;
  label?: string | null;
  direction?: string;
  data?: Record<string, unknown>;
}

export interface ImportNodeInput {
  id: string;
  kind?: string;
  template?: string;
  sections?: Partial<{ header: boolean; body: boolean; subflow: boolean }>;
  x?: number;
  y?: number;
  width?: number | null;
  height?: number | null;
  parentId?: string | null;
  data?: Record<string, unknown>;
  /** The subflow is the root flow of another project file. Takes precedence over flow. */
  link?: { path: string; absolutePath?: string };
  /** Content of a local subflow. Its id is the child flow's id. */
  flow?: ImportFlowBody;
}

export interface ImportFlowBody {
  id?: string;
  name?: string;
  description?: string;
  nodes?: ImportNodeInput[];
  edges?: ImportEdgeInput[];
}

const importNodeSchema: z.ZodType<ImportNodeInput> = z.lazy(() =>
  z
    .object({
      id,
      kind: nodeKindSchema.optional(),
      template: nodeTemplateSchema.optional(),
      sections: nodeSectionsPatchSchema.optional(),
      x: finite.optional(),
      y: finite.optional(),
      width: size.nullable().optional(),
      height: size.nullable().optional(),
      parentId: id.nullable().optional(),
      data: data.optional(),
      link: linkInput.optional(),
      flow: importFlowBodySchema.optional(),
    })
    .strict(),
);

const importFlowBodySchema: z.ZodType<ImportFlowBody> = z
  .object({
    id: id.optional(),
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
    nodes: z.array(importNodeSchema).max(100_000).optional(),
    edges: z.array(importEdgeSchema).max(200_000).optional(),
  })
  .strict();

/**
 * Replaces a flow's content by stable ids, in one transaction. The top-level "id" is ignored, so the output of
 * export_flow can be passed straight in. flowId picks the target flow (default: the root flow).
 */
export const importFlowSchema = z
  .object({
    flowId: id.optional(),
    /** keep: nodes that already exist keep their x, y, width and height. replace (default): the given values win. */
    positions: z.enum(['keep', 'replace']).optional(),
    /** Delete nodes and edges that are not listed (default true). */
    prune: z.boolean().optional(),
    id: id.optional(),
    name: z.string().min(1).max(500).optional(),
    description: z.string().max(10_000).optional(),
    nodes: z.array(importNodeSchema).max(100_000).optional(),
    edges: z.array(importEdgeSchema).max(200_000).optional(),
  })
  .strict();

export const exportOptionsSchema = z.object({ followLinks: z.boolean().optional(), absolutePaths: z.boolean().optional() }).strict();

export const layoutSettingsSchema = z
  .object({
    direction: z.enum(['TB', 'LR']),
    nodeSep: z.number().finite().min(0).max(10_000),
    rankSep: z.number().finite().min(0).max(10_000),
    margin: z.number().finite().min(0).max(10_000),
    defaultWidth: size,
    defaultHeight: size,
  })
  .partial()
  .strict();

/**
 * Sets an existing node's subflow from another project file, in one undo step. link: the subflow becomes that
 * file's root flow (a local subflow's content is deleted; an existing link is moved). copy: the file's content is
 * copied into the node's subflow (added to a local subflow; importing the same file again updates that copy).
 */
export const attachFileSchema = z
  .object({
    nodeId: id,
    filePath: z.string().min(1).max(4096),
    mode: z.enum(['link', 'copy']),
  })
  .strict();

/** Stops refreshing an import. removeContent also deletes the nodes and edges it copied in. */
export const detachImportSchema = z
  .object({
    nodeId: id,
    importId: id,
    removeContent: z.boolean(),
  })
  .strict();

/** Creates a node whose subflow is the root flow of another project file (a link), or a copy of that file's content. */
export const fileSubflowSchema = z
  .object({
    id: id.optional(),
    flowId: id,
    filePath: z.string().min(1).max(4096),
    kind: nodeKindSchema.optional(),
    template: nodeTemplateSchema.optional(),
    /** Defaults to the other file's root flow name. */
    title: z.string().min(1).max(500).optional(),
    body: z.string().max(10_000).optional(),
    x: finite.optional(),
    y: finite.optional(),
    width: size.nullable().optional(),
    height: size.nullable().optional(),
    parentId: id.nullable().optional(),
  })
  .strict();

export type KindColorsInput = z.input<typeof kindColorsSchema>;
export type CreateNodeInput = z.input<typeof createNodeSchema>;
export type UpdateNodeInput = z.input<typeof updateNodeSchema>;
export type MoveNodesInput = z.input<typeof moveNodesSchema>;
export type CreateEdgeInput = z.input<typeof createEdgeSchema>;
export type UpdateEdgeInput = z.input<typeof updateEdgeSchema>;
export type UpdateFlowInput = z.input<typeof updateFlowSchema>;
export type UpdateMetaInput = z.input<typeof updateMetaSchema>;
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type ImportFlowInput = z.input<typeof importFlowSchema>;
export type ExportOptions = z.input<typeof exportOptionsSchema>;
export type LayoutSettingsInput = z.input<typeof layoutSettingsSchema>;
export type FileSubflowInput = z.input<typeof fileSubflowSchema>;
export type AttachFileInput = z.input<typeof attachFileSchema>;
export type DetachImportInput = z.input<typeof detachImportSchema>;
