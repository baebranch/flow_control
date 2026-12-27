import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { checkRequest, startMcpHttpServer, type GuardOptions, type McpHttpServer } from '../../src/main/mcp/http';
import { createMcpServer, type McpContext } from '../../src/main/mcp/tools';
import { McpController } from '../../src/main/mcp/controller';
import { ProjectManager } from '../../src/main/project-manager';
import type { ChangeEvent } from '../../src/shared/types';
import { tempDir } from './helpers';

const servers: McpHttpServer[] = [];
const clients: Client[] = [];
const managers: ProjectManager[] = [];

afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((c) => c.close()));
  await Promise.allSettled(servers.splice(0).map((s) => s.close()));
  for (const m of managers.splice(0)) m.closeAll();
});

function setup(guard: Partial<GuardOptions> = {}) {
  const pm = new ProjectManager(tempDir());
  managers.push(pm);
  let focused: string | null = null;
  const ctx: McpContext = {
    listOpen: () => pm.list().map((s) => s.info()),
    listRecent: () => [],
    openProject: (filePath) => pm.open(filePath).info(),
    createProject: (name, description) => {
      const s = pm.create({ name, description });
      focused = s.id;
      return s.info();
    },
    focusedProjectId: () => focused ?? (pm.list().length === 1 ? pm.list()[0].id : null),
    service: (id) => pm.get(id)?.service,
  };
  const guardOptions: GuardOptions = { authEnabled: false, token: null, allowedOrigins: [], ...guard };
  return { pm, ctx, guardOptions, setFocused: (id: string | null) => (focused = id) };
}

async function start(ctx: McpContext, guard: GuardOptions) {
  const server = await startMcpHttpServer({ port: 0, createServer: () => createMcpServer(ctx, 'test'), guard: () => guard });
  servers.push(server);
  return server;
}

async function connect(url: string, kind: 'streamable' | 'sse', headers: Record<string, string> = {}) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport =
    kind === 'streamable'
      ? new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
      : new SSEClientTransport(new URL(url.replace(/\/mcp$/, '/sse')), {
          requestInit: { headers },
          eventSourceInit: { fetch: (u, init) => fetch(u, { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } }) },
        });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function json(result: unknown): any {
  const r = result as { content: { type: string; text: string }[]; isError?: boolean };
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}

function rawRequest(port: number, headers: Record<string, string>, path = '/mcp'): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }));
  });
}

describe('request guard', () => {
  const base: GuardOptions = { authEnabled: false, token: null, allowedOrigins: [] };
  it('allows loopback hosts without Origin', () => {
    expect(checkRequest({ host: '127.0.0.1:47615' }, base)).toEqual({ ok: true });
    expect(checkRequest({ host: 'localhost:1' }, base)).toEqual({ ok: true });
    expect(checkRequest({ host: '[::1]:80' }, base)).toEqual({ ok: true });
  });
  it('rejects other hosts (DNS rebinding) and browser origins with 403', () => {
    expect(checkRequest({ host: 'evil.test:47615' }, base)).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({}, base)).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({ host: '127.0.0.1', origin: 'https://evil.test' }, base)).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({ host: '127.0.0.1', origin: 'null' }, base)).toMatchObject({ ok: false, status: 403 });
    expect(checkRequest({ host: '127.0.0.1', origin: 'https://ok.test' }, { ...base, allowedOrigins: ['https://ok.test'] })).toEqual({ ok: true });
  });
  it('requires the bearer token only when auth is enabled', () => {
    const auth = { ...base, authEnabled: true, token: 'secret' };
    expect(checkRequest({ host: '127.0.0.1' }, auth)).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest({ host: '127.0.0.1', authorization: 'Bearer wrong' }, auth)).toMatchObject({ ok: false, status: 401 });
    expect(checkRequest({ host: '127.0.0.1', authorization: 'Bearer secret' }, auth)).toEqual({ ok: true });
    expect(checkRequest({ host: '127.0.0.1', authorization: 'Bearer secret' }, base)).toEqual({ ok: true });
  });
});

describe('MCP over HTTP', () => {
  it('rejects a browser Origin with 403 and missing tokens with 401 on the live server', async () => {
    const open = setup();
    const server = await start(open.ctx, open.guardOptions);
    expect(await rawRequest(server.port, { origin: 'https://evil.test' })).toBe(403);
    expect(await rawRequest(server.port, { host: 'evil.test' })).toBe(403);
    expect(await rawRequest(server.port, { origin: 'https://evil.test' }, '/messages?sessionId=x')).toBe(403);

    const authed = setup({ authEnabled: true, token: 'tok' });
    const server2 = await start(authed.ctx, authed.guardOptions);
    expect(await rawRequest(server2.port, {})).toBe(401);
    const client = await connect(server2.url, 'streamable', { Authorization: 'Bearer tok' });
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it('reports EADDRINUSE instead of choosing another port', async () => {
    const blocker = net.createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', () => r()));
    const port = (blocker.address() as net.AddressInfo).port;
    try {
      const { ctx, guardOptions } = setup();
      await expect(startMcpHttpServer({ port, createServer: () => createMcpServer(ctx, 't'), guard: () => guardOptions })).rejects.toMatchObject({ code: 'EADDRINUSE' });
      const controller = new McpController(ctx, 't', { enabled: true, port, authEnabled: false, token: null, allowedOrigins: [] });
      await controller.apply({ enabled: true, port, authEnabled: false, token: null, allowedOrigins: [] });
      expect(controller.status()).toMatchObject({ enabled: true, running: false });
      expect(controller.status().error).toMatch(/already in use/);
    } finally {
      blocker.close();
    }
  });

  for (const kind of ['streamable', 'sse'] as const) {
    describe(`${kind} transport`, () => {
      it('lists every tool with annotations', async () => {
        const { ctx, guardOptions } = setup();
        const server = await start(ctx, guardOptions);
        const client = await connect(server.url, kind);
        const tools = (await client.listTools()).tools;
        expect(tools.map((t) => t.name).sort()).toEqual(
          [
            'apply_layout',
            'connect_nodes',
            'create_node',
            'create_project',
            'create_subflow',
            'delete_edge',
            'delete_node',
            'describe_flow',
            'embed_subflow',
            'export_flow',
            'get_flow',
            'import_flow',
            'layout_settings',
            'list_flows',
            'list_node_types',
            'list_projects',
            'move_node',
            'open_project',
            'redo',
            'refresh_imports',
            'search',
            'undo',
            'update_edge',
            'update_node',
          ].sort(),
        );
        expect(tools.find((t) => t.name === 'get_flow')!.annotations).toMatchObject({ readOnlyHint: true });
        expect(tools.find((t) => t.name === 'delete_node')!.annotations).toMatchObject({ destructiveHint: true });
      });

      it('runs the full tool set against a project', async () => {
        const { ctx, guardOptions, pm } = setup();
        const server = await start(ctx, guardOptions);
        const client = await connect(server.url, kind);
        const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

        // No project open yet: a helpful error, not a crash.
        const none = await call('get_flow');
        expect(none.isError).toBe(true);

        const project = json(await call('create_project', { name: 'AI Project' }));
        expect(project.name).toBe('AI Project');
        expect(json(await call('list_projects')).open).toHaveLength(1);

        const types = json(await call('list_node_types'));
        expect(types.nodeKinds.map((k: { kind: string }) => k.kind)).toEqual(['process', 'decision', 'input', 'output', 'resource', 'start', 'stop']);
        expect(types.nodeTemplates.map((t: { template: string }) => t.template)).toEqual(['card', 'compact']);
        expect(types.handles.ids).toEqual(['t', 'r', 'b', 'l']);

        const a = json(await call('create_node', { kind: 'decision', data: { title: 'API', body: 'gateway' }, x: 0, y: 0 }));
        expect(a).toMatchObject({ kind: 'decision', template: 'card', sections: { header: true, body: true, subflow: false } });
        // The deprecated "type" argument still works.
        const b = json(await call('create_node', { type: 'card', data: { title: 'DB' }, x: 0, y: 200 }));
        expect(b).toMatchObject({ kind: 'process', template: 'card' });
        const edge = json(await call('connect_nodes', { source: a.id, target: b.id, label: 'reads' }));
        expect(edge).toMatchObject({ source: a.id, target: b.id, label: 'reads', sourceHandle: 'b', targetHandle: 't' });

        json(await call('update_node', { nodeId: a.id, data: { title: 'API v2' } }));
        json(await call('move_node', { nodeId: b.id, x: 50, y: 300 }));
        json(await call('update_edge', { edgeId: edge.id, type: 'step' }));

        const sub = json(await call('create_subflow', { title: 'Storage', body: 'inside' }));
        const childFlow = sub.data.flowId;
        json(await call('create_node', { flowId: childFlow, type: 'default', data: { label: 'Disk' } }));

        const flows = json(await call('list_flows'));
        expect(flows.map((f: { name: string }) => f.name)).toEqual(['AI Project', 'Storage']);

        const flow = json(await call('get_flow'));
        expect(flow.nodes.map((n: { label: string }) => n.label).sort()).toEqual(['API v2', 'DB', 'Storage']);
        expect(flow.edges[0]).toMatchObject({ type: 'step', label: 'reads' });

        const mermaid = (await call('describe_flow', { format: 'mermaid' })).content as { text: string }[];
        expect(mermaid[0].text).toContain('flowchart TD');
        expect(mermaid[0].text).toContain('-->|"reads"|');
        const outline = (await call('describe_flow', { flowId: childFlow })).content as { text: string }[];
        expect(outline[0].text).toContain('Disk');

        expect(json(await call('search', { query: 'gateway' }))).toHaveLength(1);
        expect(json(await call('apply_layout')).moved).toBe(3);

        // Bad input comes back as a readable tool error.
        const bad = await call('connect_nodes', { source: a.id, target: 'missing' });
        expect(bad.isError).toBe(true);
        expect((bad.content as { text: string }[])[0].text).toMatch(/not found/);

        json(await call('delete_edge', { edgeIds: [edge.id] }));
        json(await call('delete_node', { nodeIds: [sub.id] }));
        expect(json(await call('list_flows'))).toHaveLength(1);
        expect(json(await call('undo')).undone).toBe('delete_nodes');
        expect(json(await call('list_flows'))).toHaveLength(2);
        expect(json(await call('redo')).redone).toBe('delete_nodes');

        // Everything the AI did is logged with actor 'ai'.
        const activity = pm.list()[0].service.listActivity(100);
        expect(activity.every((e) => e.actor === 'ai')).toBe(true);

        // Resources
        const resources = await client.listResources();
        expect(resources.resources[0].uri).toMatch(/^flow:\/\//);
        const read = await client.readResource({ uri: resources.resources[0].uri });
        expect(JSON.parse((read.contents[0] as { text: string }).text).flow.name).toBe('AI Project');
      });

      it('a tool call emits a change event for the open project', async () => {
        const { ctx, guardOptions, pm } = setup();
        const session = pm.create({ name: 'Watched' });
        const events: ChangeEvent[] = [];
        pm.onChange((e) => events.push(e));
        const server = await start(ctx, guardOptions);
        const client = await connect(server.url, kind);
        const node = json(await client.callTool({ name: 'create_node', arguments: { type: 'default', data: { label: 'live' } } }));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ projectId: session.id, actor: 'ai', nodeIds: [node.id] });
        expect(session.service.getFlow(session.service.getRootFlow().id).nodes).toHaveLength(1);
      });
    });
  }

  it('requires projectId when several projects are open and nothing is focused', async () => {
    const { ctx, guardOptions, pm, setFocused } = setup();
    const p1 = pm.create({ name: 'One' });
    pm.create({ name: 'Two' });
    setFocused(null);
    const server = await start(ctx, guardOptions);
    const client = await connect(server.url, 'streamable');
    const ambiguous = await client.callTool({ name: 'list_flows', arguments: {} });
    expect(ambiguous.isError).toBe(true);
    expect((ambiguous.content as { text: string }[])[0].text).toMatch(/One .*Two|Two .*One/);
    const explicit = json(await client.callTool({ name: 'list_flows', arguments: { projectId: p1.id } }));
    expect(explicit[0].name).toBe('One');
  });
});
