// MCP tools and resources. Every handler goes through FlowService with actor 'ai'.
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  EDGE_DIRECTIONS,
  EDGE_DIRECTION_SLUGS,
  EDGE_TYPES,
  EDGE_TYPE_SLUGS,
  HANDLE_IDS,
  LEGACY_NODE_TYPES,
  NODE_KINDS,
  NODE_KIND_SLUGS,
  NODE_TEMPLATES,
  NODE_TEMPLATE_SLUGS,
  nodeLabel,
  type EdgeDirection,
  type NodeSections,
} from '../../shared/registry';
import type { FlowContents, FlowRecord, ProjectInfo, RecentProject } from '../../shared/types';
import { FlowError, type FlowService } from '../service/flow-service';
import { applyLayout } from '../service/layout';
import { toMermaid, toOutline } from './describe';

export interface McpContext {
  listOpen(): ProjectInfo[];
  listRecent(): RecentProject[];
  /** Opens (or focuses) a project in a window. */
  openProject(filePath: string): ProjectInfo;
  /** ids: optional project id and root flow id, for projects that are rebuilt and must keep their ids. */
  createProject(name: string, description: string, ids?: { id?: string; rootFlowId?: string }): ProjectInfo;
  /** Project in the focused window, else the only open project. */
  focusedProjectId(): string | null;
  service(projectId: string): FlowService | undefined;
}

export const SERVER_NAME = 'flow-control';

const projectId = z.string().optional().describe('Project id from list_projects. Defaults to the focused window, or the only open project.');
const flowId = z.string().optional().describe("Flow id. Defaults to the project's root flow.");
const data = z.record(z.string(), z.unknown());
const sectionsInput = z.object({ header: z.boolean().optional(), body: z.boolean().optional(), subflow: z.boolean().optional() });
const stableId = (what: string) =>
  z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(`Id for the new ${what}. Random when omitted. Choose ids from names (for example "checkout.pay") when the chart is generated, so a rebuild gives the same ids and the same export hash.`);
const childFlowIdInput = z.string().min(1).max(200).optional().describe('Id for the child flow. Defaults to "<node id>.flow" when id is given, else random.');
const positionsInput = z
  .enum(['keep', 'replace'])
  .optional()
  .describe('keep: nodes that already exist keep their x, y, width and height (hand-moved positions survive). replace (default): the given values win.');

const exportedEdgeInput = z.object({
  id: z.string().optional(),
  source: z.string(),
  target: z.string(),
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  type: z.string().optional(),
  label: z.string().nullable().optional(),
  direction: z.string().optional(),
  data: data.optional(),
});
// The node shape import_flow accepts (export_flow produces the same). Nested "flow" is checked in full by the service.
const exportedNodeInput = z.object({
  id: z.string(),
  kind: z.string().optional(),
  template: z.string().optional(),
  sections: sectionsInput.optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  parentId: z.string().nullable().optional(),
  data: data.optional(),
  link: z.object({ path: z.string(), absolutePath: z.string().optional() }).optional().describe('The subflow is the root flow of this .flow file (path relative to this project, or absolute).'),
  flow: z.record(z.string(), z.unknown()).optional().describe('Content of a local subflow: { id?, name?, description?, nodes, edges }.'),
});

function ok(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function compactFlow({ flow, nodes, edges }: FlowContents) {
  // A linked node's subflow is in another file: say where, and whether it opens.
  const linkOf = (n: FlowContents['nodes'][number]) =>
    n.link ? { link: { path: n.link.path, flowId: n.link.flowId, ...(n.link.error ? { error: n.link.error } : {}) } } : {};
  return {
    flow: { id: flow.id, name: flow.name, description: flow.description, parentFlowId: flow.parentFlowId, parentNodeId: flow.parentNodeId },
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      template: n.template,
      sections: n.sections,
      label: nodeLabel(n.data),
      data: n.data,
      x: Math.round(n.x),
      y: Math.round(n.y),
      ...(n.width !== null ? { width: Math.round(n.width) } : {}),
      ...(n.height !== null ? { height: Math.round(n.height) } : {}),
      ...(n.parentId ? { parentId: n.parentId } : {}),
      ...linkOf(n),
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: e.type,
      ...(e.label ? { label: e.label } : {}),
      direction: e.direction,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
    })),
  };
}

function flowTree(flows: FlowRecord[]) {
  return flows.map((f) => ({ id: f.id, name: f.name, isRoot: f.isRoot, parentFlowId: f.parentFlowId, parentNodeId: f.parentNodeId }));
}

export function registerFlowTools(server: McpServer, ctx: McpContext): void {
  const resolve = (id: string | undefined): { projectId: string; service: FlowService } => {
    const open = ctx.listOpen();
    const chosen = id ?? ctx.focusedProjectId();
    if (!chosen) {
      if (open.length === 0) throw new FlowError('No project is open. Use open_project or create_project first.');
      throw new FlowError(`Several projects are open; pass projectId. Open projects: ${open.map((p) => `${p.name} (${p.id})`).join(', ')}`);
    }
    const service = ctx.service(chosen);
    if (!service) throw new FlowError(`Project ${chosen} is not open. Open projects: ${open.map((p) => `${p.name} (${p.id})`).join(', ') || 'none'}`);
    return { projectId: chosen, service };
  };
  const flowOf = (service: FlowService, id: string | undefined) => id ?? service.getRootFlow().id;

  /** Wraps a handler so FlowErrors become tool errors the model can read and correct. */
  const run =
    <A>(fn: (args: A) => unknown) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        return ok(await fn(args));
      } catch (err) {
        if (err instanceof FlowError) return fail(err.message);
        return fail(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

  const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
  const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

  // ----- projects -----

  server.registerTool(
    'list_projects',
    { title: 'List projects', description: 'Lists open projects (usable by other tools) and recently used project files.', inputSchema: {}, annotations: READ },
    run(() => {
      const focused = ctx.focusedProjectId();
      return {
        open: ctx.listOpen().map((p) => ({ id: p.id, name: p.name, description: p.description, filePath: p.filePath, focused: p.id === focused })),
        recent: ctx.listRecent(),
      };
    }),
  );

  server.registerTool(
    'open_project',
    { title: 'Open project', description: 'Opens a .flow project file in a window (or focuses it if already open).', inputSchema: { filePath: z.string().min(1) }, annotations: WRITE },
    run(({ filePath }: { filePath: string }) => ctx.openProject(filePath)),
  );

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      description: 'Creates a new project in the project library and opens it in a window. Pass id (and optionally rootFlowId) when the project is generated and must keep its ids across rebuilds.',
      inputSchema: {
        name: z.string().min(1).max(200),
        description: z.string().max(10_000).optional(),
        id: stableId('project'),
        rootFlowId: z.string().min(1).max(200).optional().describe('Id for the root flow. Defaults to "<id>.root" when id is given, else random.'),
      },
      annotations: WRITE,
    },
    run(({ name, description, id, rootFlowId }: { name: string; description?: string; id?: string; rootFlowId?: string }) =>
      ctx.createProject(name, description ?? '', { id, rootFlowId }),
    ),
  );

  // ----- reads -----

  server.registerTool(
    'list_flows',
    {
      title: 'List flows',
      description: 'Lists every flow in a project, including the flows of linked files (their ids are "<link node id>::<id>"). Subflows have parentFlowId/parentNodeId.',
      inputSchema: { projectId },
      annotations: READ,
    },
    run(({ projectId: p }: { projectId?: string }) => flowTree(resolve(p).service.listFlows())),
  );

  server.registerTool(
    'get_flow',
    { title: 'Get flow', description: "Returns a flow's nodes and edges as compact JSON.", inputSchema: { projectId, flowId }, annotations: READ },
    run(({ projectId: p, flowId: f }: { projectId?: string; flowId?: string }) => {
      const { service } = resolve(p);
      return compactFlow(service.getFlow(flowOf(service, f)));
    }),
  );

  server.registerTool(
    'describe_flow',
    {
      title: 'Describe flow',
      description: 'Renders a flow as a Mermaid flowchart or a plain-text outline. Cheaper to read than get_flow.',
      inputSchema: { projectId, flowId, format: z.enum(['mermaid', 'outline']).default('outline') },
      annotations: READ,
    },
    run(({ projectId: p, flowId: f, format }: { projectId?: string; flowId?: string; format?: 'mermaid' | 'outline' }) => {
      const { service } = resolve(p);
      const contents = service.getFlow(flowOf(service, f));
      return format === 'mermaid' ? toMermaid(contents) : toOutline(contents);
    }),
  );

  server.registerTool(
    'search',
    { title: 'Search nodes', description: 'Case-insensitive text search across node titles, labels and bodies in a project.', inputSchema: { projectId, query: z.string().min(1).max(500) }, annotations: READ },
    run(({ projectId: p, query }: { projectId?: string; query: string }) => resolve(p).service.search(query)),
  );

  server.registerTool(
    'list_node_types',
    {
      title: 'List node kinds, templates and edge types',
      description:
        'Node kinds (what a node is), templates (layout presets), sections (header = data.title, body = data.body as Markdown, subflow), the handle ids, and edge types. Every node has the same four handles and any of them can start or end an edge.',
      inputSchema: {},
      annotations: READ,
    },
    run(() => ({
      nodeKinds: NODE_KINDS.map((k) => ({ kind: k.slug, name: k.name, description: k.description })),
      nodeTemplates: NODE_TEMPLATES.map((t) => ({ template: t.slug, name: t.name, description: t.description, defaultSections: t.sections })),
      handles: { ids: HANDLE_IDS, meaning: { t: 'top', r: 'right', b: 'bottom', l: 'left' }, defaultSource: 'b', defaultTarget: 't' },
      edgeTypes: EDGE_TYPES.map((t) => ({ type: t.slug, name: t.name, description: t.description })),
      edgeDirections: EDGE_DIRECTIONS.map((d) => ({ direction: d.slug, name: d.name, description: d.description })),
    })),
  );

  // ----- nodes -----

  server.registerTool(
    'create_node',
    {
      title: 'Create node',
      description:
        'Creates a node. kind says what it is (default process), template its layout (default card), sections which parts it shows (missing ones follow the template). data holds title (header section) and body (Markdown, body section), e.g. {"title": "...", "body": "..."}. sections.subflow also creates a child flow. parentId nests the node inside another node in the same flow (x/y are then relative to the parent). The old "type" argument still works but is deprecated. To build many nodes at once, or to rebuild a chart, use import_flow.',
      inputSchema: {
        projectId,
        flowId,
        id: stableId('node'),
        childFlowId: childFlowIdInput,
        kind: z.enum(NODE_KIND_SLUGS).optional(),
        template: z.enum(NODE_TEMPLATE_SLUGS).optional(),
        sections: sectionsInput.optional(),
        type: z.enum(LEGACY_NODE_TYPES).optional().describe('Deprecated. Sets kind, template and sections from an old node type.'),
        data: data.optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        width: z.number().positive().optional(),
        height: z.number().positive().optional(),
        parentId: z.string().optional(),
      },
      annotations: WRITE,
    },
    run((a: { projectId?: string; flowId?: string; id?: string; childFlowId?: string; kind?: string; template?: string; sections?: Partial<NodeSections>; type?: (typeof LEGACY_NODE_TYPES)[number]; data?: Record<string, unknown>; x?: number; y?: number; width?: number; height?: number; parentId?: string }) => {
      const { service } = resolve(a.projectId);
      return service.createNode(
        { id: a.id, childFlowId: a.childFlowId, flowId: flowOf(service, a.flowId), kind: a.kind, template: a.template, sections: a.sections, type: a.type, data: a.data ?? {}, x: a.x ?? 0, y: a.y ?? 0, width: a.width, height: a.height, parentId: a.parentId },
        'ai',
      );
    }),
  );

  server.registerTool(
    'update_node',
    {
      title: 'Update node',
      description:
        'Updates a node. data is merged into existing data; set a key to null to remove it. kind, template and sections change how the node looks; hidden sections keep their content. Setting sections.subflow to false deletes the child flow and everything in it (undoable).',
      inputSchema: {
        projectId,
        nodeId: z.string(),
        kind: z.enum(NODE_KIND_SLUGS).optional(),
        template: z.enum(NODE_TEMPLATE_SLUGS).optional(),
        sections: sectionsInput.optional(),
        type: z.enum(LEGACY_NODE_TYPES).optional().describe('Deprecated. Sets kind, template and sections from an old node type.'),
        data: data.optional(),
        width: z.number().positive().nullable().optional(),
        height: z.number().positive().nullable().optional(),
        parentId: z.string().nullable().optional(),
      },
      annotations: WRITE,
    },
    run((a: { projectId?: string; nodeId: string; kind?: string; template?: string; sections?: Partial<NodeSections>; type?: (typeof LEGACY_NODE_TYPES)[number]; data?: Record<string, unknown>; width?: number | null; height?: number | null; parentId?: string | null }) => {
      const { service } = resolve(a.projectId);
      return service.updateNode({ id: a.nodeId, kind: a.kind, template: a.template, sections: a.sections, type: a.type, data: a.data, width: a.width, height: a.height, parentId: a.parentId }, 'ai');
    }),
  );

  server.registerTool(
    'move_node',
    { title: 'Move node', description: 'Sets a node position (top-left, flow coordinates).', inputSchema: { projectId, nodeId: z.string(), x: z.number(), y: z.number() }, annotations: { ...WRITE, idempotentHint: true } },
    run((a: { projectId?: string; nodeId: string; x: number; y: number }) => resolve(a.projectId).service.moveNodes([{ id: a.nodeId, x: a.x, y: a.y }], 'ai', 'move_node')[0]),
  );

  server.registerTool(
    'delete_node',
    {
      title: 'Delete nodes',
      description: 'Deletes nodes with their nested nodes, connected edges and any subflows they own (recursively). Undoable with undo.',
      inputSchema: { projectId, nodeIds: z.array(z.string()).min(1) },
      annotations: DESTRUCTIVE,
    },
    run((a: { projectId?: string; nodeIds: string[] }) => resolve(a.projectId).service.deleteNodes(a.nodeIds, 'ai')),
  );

  server.registerTool(
    'create_subflow',
    {
      title: 'Create subflow',
      description:
        'Creates a subflow node. Without filePath it creates a new child flow in this project; data.flowId is the flow to add nodes into. With filePath (another .flow file) and mode "link" (default), the subflow is that file\'s root flow: edits inside it are written to that file, and link.flowId is the flow to add nodes into. mode "copy" imports the file\'s content into this project instead; the copy is refreshed from the file when the project opens and by refresh_imports (removals included).',
      inputSchema: {
        projectId,
        flowId,
        id: stableId('node'),
        childFlowId: childFlowIdInput,
        title: z.string().min(1).max(500).optional().describe('Required without filePath. With filePath it defaults to the other file\'s name.'),
        body: z.string().max(10_000).optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        filePath: z.string().min(1).max(4096).optional().describe('A .flow project file to use as the subflow.'),
        mode: z.enum(['link', 'copy']).optional().describe('With filePath: link (default) or copy.'),
      },
      annotations: WRITE,
    },
    run((a: { projectId?: string; flowId?: string; id?: string; childFlowId?: string; title?: string; body?: string; x?: number; y?: number; filePath?: string; mode?: 'link' | 'copy' }) => {
      const { service } = resolve(a.projectId);
      const parent = flowOf(service, a.flowId);
      if (a.filePath) {
        const input = { id: a.id, flowId: parent, filePath: a.filePath, title: a.title, body: a.body, x: a.x, y: a.y };
        return a.mode === 'copy' ? service.copyFileAsSubflow(input, 'ai') : service.linkSubflow(input, 'ai');
      }
      if (!a.title) throw new FlowError('title is required when filePath is not given.');
      return service.createNode(
        { id: a.id, childFlowId: a.childFlowId, flowId: parent, sections: { header: true, body: true, subflow: true }, data: { title: a.title, body: a.body ?? '' }, x: a.x ?? 0, y: a.y ?? 0 },
        'ai',
      );
    }),
  );

  server.registerTool(
    'refresh_imports',
    {
      title: 'Refresh imported files',
      description:
        'Re-reads every .flow file imported into the project (create_subflow with mode "copy") and syncs its copy: new rows are added, changed ones updated, removed ones deleted. Rows that did not come from a file are kept. Runs by itself when a project opens; call it after changing an imported file.',
      inputSchema: { projectId },
      annotations: { ...WRITE, idempotentHint: true },
    },
    run((a: { projectId?: string }) => resolve(a.projectId).service.refreshImports('ai')),
  );

  server.registerTool(
    'embed_subflow',
    {
      title: 'Copy a linked subflow into this project',
      description: "Replaces a node's link to another .flow file with a copy of that file's content. The other file is not changed. Undoable.",
      inputSchema: { projectId, nodeId: z.string() },
      annotations: WRITE,
    },
    run((a: { projectId?: string; nodeId: string }) => resolve(a.projectId).service.embedLink(a.nodeId, 'ai')),
  );

  // ----- edges -----

  server.registerTool(
    'connect_nodes',
    {
      title: 'Connect nodes',
      description:
        'Creates an edge between two nodes in the same flow. Handles default to bottom (source) and top (target). The edge draws an arrow at the target unless direction says otherwise.',
      inputSchema: {
        projectId,
        id: stableId('edge'),
        source: z.string(),
        target: z.string(),
        label: z.string().max(1000).optional(),
        type: z.enum(EDGE_TYPE_SLUGS).optional(),
        direction: z.enum(EDGE_DIRECTION_SLUGS).optional().describe('Arrowheads: none, forward (at target, default), backward (at source) or both.'),
        sourceHandle: z.enum(HANDLE_IDS).optional().describe('Side of the source node: t, r, b or l.'),
        targetHandle: z.enum(HANDLE_IDS).optional().describe('Side of the target node: t, r, b or l.'),
      },
      annotations: WRITE,
    },
    run((a: { projectId?: string; id?: string; source: string; target: string; label?: string; type?: string; direction?: EdgeDirection; sourceHandle?: string; targetHandle?: string }) => {
      const { service } = resolve(a.projectId);
      const flow = service.getNode(a.source).flowId;
      return service.createEdge(
        { id: a.id, flowId: flow, source: a.source, target: a.target, label: a.label ?? null, type: a.type ?? 'default', direction: a.direction, sourceHandle: a.sourceHandle, targetHandle: a.targetHandle },
        'ai',
      );
    }),
  );

  server.registerTool(
    'update_edge',
    {
      title: 'Update edge',
      description: 'Changes an edge label, type, arrow direction, or ends.',
      inputSchema: {
        projectId,
        edgeId: z.string(),
        label: z.string().max(1000).nullable().optional(),
        type: z.enum(EDGE_TYPE_SLUGS).optional(),
        direction: z.enum(EDGE_DIRECTION_SLUGS).optional().describe('Arrowheads: none, forward (at target), backward (at source) or both.'),
        source: z.string().optional(),
        target: z.string().optional(),
        sourceHandle: z.string().optional(),
        targetHandle: z.string().optional(),
      },
      annotations: WRITE,
    },
    run((a: { projectId?: string; edgeId: string; label?: string | null; type?: string; direction?: EdgeDirection; source?: string; target?: string; sourceHandle?: string; targetHandle?: string }) =>
      resolve(a.projectId).service.updateEdge(
        { id: a.edgeId, label: a.label, type: a.type, direction: a.direction, source: a.source, target: a.target, sourceHandle: a.sourceHandle, targetHandle: a.targetHandle },
        'ai',
      ),
    ),
  );

  server.registerTool(
    'delete_edge',
    { title: 'Delete edges', description: 'Deletes edges. Undoable with undo.', inputSchema: { projectId, edgeIds: z.array(z.string()).min(1) }, annotations: DESTRUCTIVE },
    run((a: { projectId?: string; edgeIds: string[] }) => ({ deleted: resolve(a.projectId).service.deleteEdges(a.edgeIds, 'ai') })),
  );

  // ----- layout and history -----

  server.registerTool(
    'apply_layout',
    {
      title: 'Auto-layout flow',
      description:
        "Arranges the top-level nodes of a flow with dagre, using the layout settings stored in the project (see layout_settings). direction overrides the stored direction for this call only. Give nodes explicit width and height when the result must be repeatable: a node without a size is laid out at the stored default size.",
      inputSchema: { projectId, flowId, direction: z.enum(['TB', 'LR']).optional() },
      annotations: { ...WRITE, idempotentHint: true },
    },
    run((a: { projectId?: string; flowId?: string; direction?: 'TB' | 'LR' }) => {
      const { service } = resolve(a.projectId);
      return applyLayout(service, flowOf(service, a.flowId), 'ai', a.direction ? { direction: a.direction } : {});
    }),
  );

  server.registerTool(
    'layout_settings',
    {
      title: 'Layout settings',
      description:
        'Reads the auto-layout settings stored in the project (direction, nodeSep, rankSep, margin, defaultWidth, defaultHeight), or saves the ones given. They are part of the project file, so layouts repeat across app versions. For a flow inside a linked file, the settings of that file apply.',
      inputSchema: {
        projectId,
        flowId,
        direction: z.enum(['TB', 'LR']).optional(),
        nodeSep: z.number().min(0).max(10_000).optional(),
        rankSep: z.number().min(0).max(10_000).optional(),
        margin: z.number().min(0).max(10_000).optional(),
        defaultWidth: z.number().positive().max(100_000).optional(),
        defaultHeight: z.number().positive().max(100_000).optional(),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    run(({ projectId: p, flowId: f, ...settings }: { projectId?: string; flowId?: string } & Record<string, unknown>) => {
      const { service } = resolve(p);
      const patch = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));
      return Object.keys(patch).length > 0 ? service.setLayoutSettings(patch, f) : service.getLayoutSettings(f);
    }),
  );

  // ----- bulk import and canonical export -----

  server.registerTool(
    'import_flow',
    {
      title: 'Import flow (upsert by id)',
      description:
        'Makes a flow match the given nodes and edges, by id, in one undoable step. Rows that already match are left alone, so importing the same content twice changes nothing. Nodes and edges that are not listed are deleted (prune false keeps them). A node with "flow" gets a local subflow with that content; a node with "link" uses another .flow file as its subflow. Edges without an id get "<source>-><target>". Use this to build or rebuild a generated chart instead of deleting and recreating it. The output of export_flow is valid input.',
      inputSchema: {
        projectId,
        flowId,
        positions: positionsInput,
        prune: z.boolean().optional().describe('Delete nodes and edges that are not listed (default true).'),
        name: z.string().min(1).max(500).optional(),
        description: z.string().max(10_000).optional(),
        nodes: z.array(exportedNodeInput).optional(),
        edges: z.array(exportedEdgeInput).optional(),
      },
      annotations: DESTRUCTIVE,
    },
    run((a: { projectId?: string; flowId?: string } & Record<string, unknown>) => {
      const { service } = resolve(a.projectId);
      const { projectId: _p, flowId: f, ...body } = a;
      return service.importFlow({ ...body, flowId: flowOf(service, f) } as Parameters<FlowService['importFlow']>[0], 'ai');
    }),
  );

  server.registerTool(
    'export_flow',
    {
      title: 'Export flow (canonical JSON and hash)',
      description:
        'Returns a flow and all its subflows in canonical form, plus a sha256 hash of it. The form leaves out timestamps (created_at, updated_at) and the undo history, sorts nodes and edges by id, and fixes the key order, so the hash only changes when the chart changes. Ids are part of it: two builds match only if they used the same ids, so pass id to create_node, connect_nodes, create_subflow and create_project (or use import_flow) when the result must be comparable. followLinks includes the content of linked files.',
      inputSchema: { projectId, flowId, followLinks: z.boolean().optional() },
      annotations: READ,
    },
    run((a: { projectId?: string; flowId?: string; followLinks?: boolean }) => {
      const { service } = resolve(a.projectId);
      return service.exportFlow(flowOf(service, a.flowId), { followLinks: a.followLinks });
    }),
  );

  server.registerTool(
    'undo',
    { title: 'Undo', description: 'Undoes the latest change in the project (user or AI, in order).', inputSchema: { projectId }, annotations: DESTRUCTIVE },
    run(({ projectId: p }: { projectId?: string }) => {
      const { service } = resolve(p);
      const entry = service.undo('ai');
      return entry ? { undone: entry.op, by: entry.actor, history: service.getHistoryState() } : { undone: null, message: 'Nothing to undo.' };
    }),
  );

  server.registerTool(
    'redo',
    { title: 'Redo', description: 'Redoes the most recently undone change.', inputSchema: { projectId }, annotations: WRITE },
    run(({ projectId: p }: { projectId?: string }) => {
      const { service } = resolve(p);
      const entry = service.redo('ai');
      return entry ? { redone: entry.op, by: entry.actor, history: service.getHistoryState() } : { redone: null, message: 'Nothing to redo.' };
    }),
  );

  // ----- resources -----

  server.registerResource(
    'flow',
    new ResourceTemplate('flow://{projectId}/{flowId}', {
      list: async () => ({
        resources: ctx.listOpen().flatMap((p) =>
          (ctx.service(p.id)?.listFlows() ?? []).map((f) => ({ uri: `flow://${p.id}/${f.id}`, name: `${p.name} / ${f.name}`, mimeType: 'application/json' })),
        ),
      }),
    }),
    { title: 'Flow', description: 'A flow with its nodes and edges (read-only JSON).', mimeType: 'application/json' },
    async (uri, variables) => {
      const service = ctx.service(String(variables.projectId));
      if (!service) throw new Error(`Project ${String(variables.projectId)} is not open.`);
      const contents = service.getFlow(String(variables.flowId));
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(compactFlow(contents)) }] };
    },
  );
}

export function createMcpServer(ctx: McpContext, version: string): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version },
    {
      instructions:
        'Flow Control: read and edit nested flow diagrams. Start with list_projects, then describe_flow or get_flow. All edits are undoable with undo. ' +
        'To build a chart that can be regenerated (for example from code structure), choose stable ids from names, write the whole flow with import_flow, and compare builds with the hash from export_flow (it ignores timestamps). ' +
        'A subflow can link to another .flow file (create_subflow with filePath); edits inside it go to that file.',
    },
  );
  registerFlowTools(server, ctx);
  return server;
}
