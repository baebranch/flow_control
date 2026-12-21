# Flow Control

A desktop app for designing, architecting and visualizing the systems and processes of a business as nested flow diagrams. Built with Electron, React and [React Flow](https://reactflow.dev).

- Each project is one `.flow` file (an SQLite database). Open several projects at once, each in its own window.
- Subflow nodes open nested flows, with breadcrumbs and recursive delete.
- Undo/redo (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z) covers every change, including changes made by AI clients.
- Tray icon with recent projects and MCP controls.
- Built-in MCP server so AI clients (Kiro, Claude Desktop and others) can read and edit open flows.

## Download and run

Builds are single files:

| Platform | File | Notes |
|---|---|---|
| Windows x64 | `Flow Control-<version>-portable.exe` | No installer. Double-click to run. |
| Linux x64 | `Flow Control-<version>-linux-x86_64.AppImage` | `chmod +x` and run. Some distributions need FUSE 2 (`libfuse2`). |

The portable builds cannot register the `.flow` file type. Use **Open…** in the app, "Open with…", or drop a `.flow` file onto the executable.

### Where data is stored

| What | Windows | Linux |
|---|---|---|
| Settings, recent projects, window positions (`settings.json`) | `%APPDATA%\Flow Control` | `~/.config/Flow Control` |
| Default project library (`projects/*.flow`) | `%APPDATA%\Flow Control\projects` | `~/.config/Flow Control/projects` |
| Logs | `%APPDATA%\Flow Control\logs` | `~/.config/Flow Control/logs` |

Projects can live anywhere (for example a synced folder): use **Create as…** or **Save as…**. Development builds use a separate `Flow Control-dev` directory. Set `FLOW_CONTROL_DATA_DIR` to use another directory entirely.

## Connect an AI client (MCP)

1. Open **Settings** (gear button, tray menu, or Ctrl+,) and turn on **Enable MCP server**. It is off by default and only runs while the app runs.
2. Click **Copy mcp.json snippet** and paste it into your client's MCP config. For Kiro that is `.kiro/settings/mcp.json` in a workspace or `~/.kiro/settings/mcp.json`:

```json
{
  "mcpServers": {
    "flow-control": {
      "url": "http://127.0.0.1:47615/mcp"
    }
  }
}
```

With **Require a bearer token** on, the snippet includes the header:

```json
{
  "mcpServers": {
    "flow-control": {
      "url": "http://127.0.0.1:47615/mcp",
      "headers": { "Authorization": "Bearer <token from Settings>" }
    }
  }
}
```

Clients that only support the older HTTP+SSE transport can use `http://127.0.0.1:47615/sse`. Claude Desktop and other clients that only launch local commands can connect through a bridge such as `npx mcp-remote http://127.0.0.1:47615/mcp`.

Tools: `list_projects`, `open_project`, `create_project`, `list_flows`, `get_flow`, `describe_flow` (Mermaid or outline), `search`, `list_node_types`, `create_node`, `update_node`, `move_node`, `delete_node`, `connect_nodes`, `update_edge`, `delete_edge`, `create_subflow`, `apply_layout`, `undo`, `redo`. Flows are also available as read-only resources at `flow://<projectId>/<flowId>`.

Tools act on the project in the focused window, or the only open project, unless they get a `projectId`. AI edits apply immediately, briefly highlight the changed nodes, and can be undone like any other edit. Tools carry `readOnlyHint`/`destructiveHint` annotations so your client's permission settings can decide what needs approval.

**Security.** The server listens on `127.0.0.1` only. Requests with a non-loopback `Host` or with a browser `Origin` header are rejected, so web pages cannot reach it. With the token off, any program running on this computer can use the server while it is enabled; turn the token on if that matters on your machine.

## Development

Requirements: Node.js 22.13 or newer (24 recommended). No Python.

```bash
npm install
npm run dev          # Electron with hot reload
npm run lint
npm run typecheck
npm test             # unit, IPC, MCP and renderer tests (Vitest)
npm run test:e2e     # builds, then runs Playwright against Electron
npm run package      # release/ : portable .exe on Windows, AppImage on Linux
```

The AppImage must be built on Linux. CI (`.github/workflows/ci.yml`) builds and smoke-tests both artifacts on `windows-latest` and `ubuntu-latest`.

### Layout

```
src/main/        Electron main process
  service/       FlowService (the only code that touches a project database), layout
  db/            node:sqlite wrapper and PRAGMA user_version migrations
  mcp/           MCP tools, HTTP transports, start/stop controller
  ipc.ts         window.flow handlers (sender checks, zod validation)
  index.ts       lifecycle, windows, tray, single-instance lock
src/preload/     contextBridge API (sandboxed)
src/shared/      types, zod schemas, node/edge type registry, API contract
src/renderer/    React UI (project picker, designer)
tests/           main/, renderer/ (Vitest) and e2e/ (Playwright)
```

### Adding a node type

1. Add it to `NODE_TYPES` in `src/shared/registry.ts` (fields, label field, handle ids).
2. Add a component in `src/renderer/src/custom/` and register it in `nodeTypes` in `designer.tsx`.

The registry feeds the node forms, validation, and the MCP `list_node_types` tool.

## Resources

- [React Flow docs](https://reactflow.dev)
- [Model Context Protocol](https://modelcontextprotocol.io)
- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
