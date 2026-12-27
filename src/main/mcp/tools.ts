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
  createProject(name: string, description: string): ProjectInfo;
  /** Project in the focused window, else the only open project. */
  focusedProjectId(): string | null;
  service(projectId: string): FlowService | undefined;
}

export const SERVER_NAME = 'flow-control';

const projectId = z.string().optional().describe('Project id from list_projects. Defaults to the focused window, or the only open project.');
const flowId = z.string().optional().describe("Flow id. Defaults to the project's root flow.");
const data = z.record(z.string(), z.unknown());
const sectionsInput = z.object({ header: z.boolean().optional(), body: z.boolean().optional(), subflow: z.boolean().optional() });

function ok(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] };
}

function fail(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

function compactFlow({ flow, nodes, edges }: FlowContents) {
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
      description: 'Creates a new project in the project library and opens it in a window.',
      inputSchema: { name: z.string().min(1).max(200), description: z.string().max(10_000).optional() },
      annotations: WRITE,
    },
    run(({ name, description }: { name: string; description?: string }) => ctx.createProject(name, description ?? '')),
  );

  // ----- reads -----

  server.registerTool(
    'list_flows',
    { title: 'List flows', description: 'Lists every flow in a project. Subflows have parentFlowId/parentNodeId.', inputSchema: { projectId }, annotations: READ },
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
        'Creates a node. kind says what it is (default process), template its layout (default card), sections which parts it shows (missing ones follow the template). data holds title (header section) and body (Markdown, body section), e.g. {"title": "...", "body": "..."}. sections.subflow also creates a child flow. parentId nests the node inside another node in the same flow (x/y are then relative to the parent). The old "type" argument still works but is deprecated.',
      inputSchema: {
        projectId,
        flowId,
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
    run((a: { projectId?: string; flowId?: string; kind?: string; template?: string; sections?: Partial<NodeSections>; type?: (typeof LEGACY_NODE_TYPES)[number]; data?: Record<string, unknown>; x?: number; y?: number; width?: number; height?: number; parentId?: string }) => {
      const { service } = resolve(a.projectId);
      return service.createNode(
        { flowId: flowOf(service, a.flowId), kind: a.kind, template: a.template, sections: a.sections, type: a.type, data: a.data ?? {}, x: a.x ?? 0, y: a.y ?? 0, width: a.width, height: a.height, parentId: a.parentId },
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
      description: 'Creates a subflow node and its child flow. Returns the node; data.flowId is the new flow id to add nodes into.',
      inputSchema: { projectId, flowId, title: z.string().min(1).max(500), body: z.string().max(10_000).optional(), x: z.number().optional(), y: z.number().optional() },
      annotations: WRITE,
    },
    run((a: { projectId?: string; flowId?: string; title: string; body?: string; x?: number; y?: number }) => {
      const { service } = resolve(a.projectId);
      return service.createNode({ flowId: flowOf(service, a.flowId), sections: { header: true, body: true, subflow: true }, data: { title: a.title, body: a.body ?? '' }, x: a.x ?? 0, y: a.y ?? 0 }, 'ai');
    }),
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
    run((a: { projectId?: string; source: string; target: string; label?: string; type?: string; direction?: EdgeDirection; sourceHandle?: string; targetHandle?: string }) => {
      const { service } = resolve(a.projectId);
      const flow = service.getNode(a.source).flowId;
      return service.createEdge(
        { flowId: flow, source: a.source, target: a.target, label: a.label ?? null, type: a.type ?? 'default', direction: a.direction, sourceHandle: a.sourceHandle, targetHandle: a.targetHandle },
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
      description: 'Arranges the top-level nodes of a flow with dagre. Use after adding many nodes.',
      inputSchema: { projectId, flowId, direction: z.enum(['TB', 'LR']).default('TB') },
      annotations: { ...WRITE, idempotentHint: true },
    },
    run((a: { projectId?: string; flowId?: string; direction?: 'TB' | 'LR' }) => {
      const { service } = resolve(a.projectId);
      return applyLayout(service, flowOf(service, a.flowId), 'ai', a.direction ?? 'TB');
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
    { instructions: 'Flow Control: read and edit nested flow diagrams. Start with list_projects, then describe_flow or get_flow. All edits are undoable with undo.' },
  );
  registerFlowTools(server, ctx);
  return server;
}
