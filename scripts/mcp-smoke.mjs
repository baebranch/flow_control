// Packaged-build smoke check over MCP: node scripts/mcp-smoke.mjs <port>
// Creates a project and a node through the running app and prints the result.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const port = Number(process.argv[2]);
if (!port) {
  console.error('usage: node scripts/mcp-smoke.mjs <port>');
  process.exit(2);
}

const client = new Client({ name: 'mcp-smoke', version: '1.0.0' });
const text = (result) => {
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
};

try {
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  const tools = (await client.listTools()).tools.length;
  const project = text(await client.callTool({ name: 'create_project', arguments: { name: 'Smoke' } }));
  const node = text(await client.callTool({ name: 'create_node', arguments: { projectId: project.id, type: 'card', data: { title: 'from smoke test' } } }));
  const flow = text(await client.callTool({ name: 'get_flow', arguments: { projectId: project.id } }));
  const undone = text(await client.callTool({ name: 'undo', arguments: { projectId: project.id } }));
  const after = text(await client.callTool({ name: 'get_flow', arguments: { projectId: project.id } }));
  const ok = flow.nodes.length === 1 && flow.nodes[0].id === node.id && after.nodes.length === 0 && undone.undone === 'create_node';
  console.log(JSON.stringify({ ok, tools, projectFile: project.filePath, nodesBeforeUndo: flow.nodes.length, nodesAfterUndo: after.nodes.length }));
  process.exitCode = ok ? 0 : 1;
} catch (err) {
  console.error(`smoke failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
