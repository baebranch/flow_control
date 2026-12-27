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
  })
  .strict();

export const searchSchema = z.string().trim().min(1).max(500);

export type KindColorsInput = z.input<typeof kindColorsSchema>;
export type CreateNodeInput = z.input<typeof createNodeSchema>;
export type UpdateNodeInput = z.input<typeof updateNodeSchema>;
export type MoveNodesInput = z.input<typeof moveNodesSchema>;
export type CreateEdgeInput = z.input<typeof createEdgeSchema>;
export type UpdateEdgeInput = z.input<typeof updateEdgeSchema>;
export type UpdateFlowInput = z.input<typeof updateFlowSchema>;
export type UpdateMetaInput = z.input<typeof updateMetaSchema>;
export type CreateProjectInput = z.input<typeof createProjectSchema>;
