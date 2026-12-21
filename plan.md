# Flow Control: Review and Migration Plan

Date: 2026-12-21. Baseline: `main` at `d9aea24` (tag `v0.1.0`). The working tree has uncommitted edits to `TODO.md` and `src/custom/custom.css`, plus untracked `source.tar`, `source.tar.gz`, `source.zip`, `.vscode/settings.json`.

## Goals

1. Move to a pure JavaScript/TypeScript stack: an Electron main process replaces the Python server and pywebview shell.
2. Tray icon.
3. Several projects open at once, each in its own window.
4. Built-in MCP server (HTTP with SSE support) so AI clients can read and edit flows.
5. Update dependencies (9 known vulnerabilities today).
6. Ship as a single executable per platform: Windows and Linux.
7. Store user data in each OS's application data directory.
8. Most features have automated tests.
9. Keep room for the later goal: external data feeding the charts.

## Decisions (from review of the first draft)

| Topic | Decision |
|---|---|
| Project model | One `.flow` file (SQLite database) per project, one window per project. |
| Existing data | Start fresh. `data/application.db` is dev data and is not migrated. There is no migration script. |
| Platforms | Windows and Linux. |
| Data location | Electron `userData` directory (see Phase 2). Not the repo, not the install directory. |
| MCP transport | Streamable HTTP (which streams over SSE) plus the legacy HTTP+SSE transport, because many clients still expect it. Loopback only. |
| MCP auth | Supported (bearer token), **off by default**. |
| AI edits | Applied immediately, undoable. Restrictions on what the AI may do are left to the AI client's permission settings. |
| Tests | Added with each feature (Vitest, plus Playwright for Electron end-to-end). |
| Dependencies | Updated directly inside the new Electron scaffold. No separate update phase on the old app. |
| Python removal | A separate final commit, after the Electron build is tested and verified. Python files stay in the tree until then. |
| Packaging | One file per platform: Windows portable `.exe`, Linux `AppImage`. |

## 1. Current architecture

| Layer | What exists |
|---|---|
| Shell | `flow.py` / `desktop/gui.py`: pywebview window, 7 s fixed splash sleep, seeds DB on first run, tracks "seeded" in a pickle file (`settings.p`). |
| Server | `server/server.py`: aiohttp on `localhost:1212`, Ariadne GraphQL at `/api`, serves the built `dist/`. |
| Data | `server/db/models.py`: SQLAlchemy + SQLite `data/application.db`. Tables: workspaces, flows, node_types, edge_types, nodes, edges. |
| Frontend | Vite + React 18 + `reactflow` v11, react-bootstrap, react-router, `graphql-request`. Designer in `src/designer/designer.tsx`, custom nodes in `src/custom/`. |
| Nesting | A `subflow` node creates a child `Flow` row. The URL path (`/workspace/:ws/:flow/*`) encodes the chain of slugs. |

## 2. Review findings

Severity: **H** breaks behavior or security, **M** correctness/maintainability, **L** cleanup. These are findings in the existing code. The migration replaces most of the code they live in, so each is also listed as a "design rule" the new code must follow.

### Bugs

- **H** `models.py`: `default=token_urlsafe(6)` and `default=datetime.now(timezone.utc)` are evaluated once at import, not per row. Every row created in one process run gets the same default slug and timestamp. `slug` is `unique=True`, so a second workspace or flow created without an explicit slug in the same run fails. `NodeType.updated_at` also passes a fixed `onupdate` value. *(Rule: generate ids and timestamps per insert, in the service.)*
- **H** One global SQLAlchemy `session` is shared by every request, and `graphql_sync` runs on the aiohttp event loop. *(Rule: one connection per open project, all writes in explicit transactions.)*
- **M** `deleteNode` dereferences `node` after `session.delete` and crashes if the node does not exist. Deleting a subflow node removes the child flow's rows through cascade, but subflows nested inside that child flow are orphaned. *(Rule: `flows.parent_node_id` with `ON DELETE CASCADE`; test deleting a three-level nest.)*
- **M** Node and edge JSON is stored double-encoded. `createNode` stores a URL-decoded string in a `JSON` column, and every read does `loads(node.node)`. The URL-encoding of JSON inside GraphQL string literals exists only to work around this.
- **M** `updateFlow` calls `setattr` for every kwarg without an allow-list. *(Rule: zod schemas with explicit fields on every input.)*
- **M** `getNodes` uses `flow_id OR workspace_id`. `getEdges` ignores `workspace_id` even though the schema accepts it. `functions.gql` declares `createNodeType`, `updateNodeType`, `deleteNodeType` and the edge-type equivalents, but no resolver exists for them.
- **M** `createEdge` hard-codes `edge_type_id: 1` in `designer.tsx`.
- **L** Typos persisted in the API: GraphQL type `Worksapce`, function `updateFlowandWorksapceTS`.

### Security

- **H** The GraphQL endpoint sends `Access-Control-Allow-Origin: *`, has no authentication, and listens on a fixed port. Any web page open in the user's browser can read or delete all data (`fetch('http://localhost:1212/api')`). `debug=True` is also the default, so stack traces leak. *(Electron IPC removes this endpoint. The new MCP endpoint must not reintroduce it: see the MCP section on Origin/Host checks, which stay on even when auth is off.)*
- **M** The client builds GraphQL by string interpolation (`nid: "${change.id}"`, `slugs: ${JSON.stringify(...)}`). Names or slugs containing quotes break queries and allow query injection.
- **M** `settings.p` is loaded with `pickle`. Unpickling a tampered file runs code. *(Rule: settings are JSON.)*
- **M** `npm audit --omit=dev` reports 9 vulnerabilities (7 high): `react-router`/`@remix-run/router` (open redirect/XSS), `zod` via `graphql-request` (memory exhaustion), `uuid` (buffer bounds), `@babel/runtime`.

### Frontend

- **M** `designer.tsx` sends one server request per drag event (`position` and `dimensions` changes with `dragging === true`). `TODO.md` already lists this. Persist on `onNodeDragStop` and resize end instead.
- **M** `useCallback(..., [])` handlers (`onReconnect`, `onNodesChange`, `onEdgesChange`) close over `flow` and `activeWorkspace` from the first render. `ViewportChangeLogger` is a hook called with arguments each render and does network work inside it.
- **M** `urlLoadFlow` runs in a `useEffect` that depends on `flow.flows`, `urlParams` and `flow.activeFlow`, and itself sets those. This is probably the "update node loop" listed in `TODO.md`.
- **M** Flow state is `any` everywhere. The `localStorage` hooks in `services/` (`useFlow`, `useActiveFlow`, `useBreadCrumb`) are not used by `app.tsx`.
- **L** Two copies of React Flow are installed: `react-flow-renderer` v10 (unused) and `reactflow` v11 (used).
- **L** `package.json` name is still `vite-react-flow-template`. `src/nodes/`, `src/edges/`, `src/tools/` look like template leftovers.
- **L** The refresh button calls `window.location.reload()`. `console.log` calls remain in handlers.

### Repository hygiene

- **L** `source.tar`, `source.tar.gz`, `source.zip` are untracked archives at the repo root. `.eslintrc.cjs` is the legacy format and will not work with ESLint 9+.

## 3. Dependency status (from `npm outdated`, 2026-12-21)

| Package | Installed | Latest | Plan |
|---|---|---|---|
| react / react-dom | 18.2.0 | 19.3.1 | Start on 18.3.1 in the scaffold. Move to 19 after `@xyflow/react` works, if all peers allow. |
| reactflow | 11.11.4 | `@xyflow/react` 13.1.0 | Renamed package, breaking changes (Phase 3). |
| react-router-dom | 6.25.1 | 7.18.8 | Use `HashRouter` from 6.30.6 (fixes the audit finding). Skip v7 unless needed. |
| vite | 5.0.12 | 8.4.4 | Newest version `electron-vite` supports. |
| @vitejs/plugin-react | 4.2.1 | 6.3.1 | Tied to the Vite major. |
| typescript | 5.3.3 | 7.1.2 | 5.9.x. Treat 7 as a separate experiment. |
| eslint | 8.56.0 | 10.17.0 | Flat config (`eslint.config.js`). |
| @typescript-eslint/* | 6.20.0 | 8.76.0 | Replace with the `typescript-eslint` package. |
| uuid | 10.0.0 | 14.0.3 | Remove; use `crypto.randomUUID()`. |
| graphql, graphql-request | 16.9.0 / 7.1.0 | n/a | Remove. |
| bootstrap / react-bootstrap / bootstrap-icons | 5.3.3 / 2.10.4 / 1.11.3 | 5.3.9 / 2.10.10 / 1.13.2 | Minor bumps. |

New packages. Verified on the npm registry today: `electron` 45.8.2, `@xyflow/react` 13.1.0, `@modelcontextprotocol/sdk` 1.32.3, `better-sqlite3` 13.2.0. Not confirmed this session: `electron-vite`, `electron-builder`, `zod`, `vitest`, `playwright`. Install them with `@latest` and check peer warnings. Re-run `npm audit` after install; do not copy the numbers above into `package.json` without that check.

## 4. Target architecture

```
┌────────────────────────── Electron main process ──────────────────────────┐
│  App lifecycle   single-instance lock, tray, window manager, settings.json │
│                                                                            │
│  Project sessions  Map<projectId, ProjectSession>                          │
│     ProjectSession = open SQLite file + FlowService + change emitter       │
│                                                                            │
│  FlowService (the only code that touches the DB)                           │
│        ▲ IPC (typed, validated)           ▲ MCP tool handlers (same API)   │
└────────┼───────────────────────────────────┼───────────────────────────────┘
         │                                   │
   Renderer window (one per project)     MCP server on 127.0.0.1
   React + @xyflow/react                 Streamable HTTP + legacy SSE
```

Design decisions:

1. **One `FlowService`, two front doors.** The renderer (IPC) and MCP call the same service functions. Validation, the activity log and change events live in one place, so an AI edit and a UI edit behave identically.
2. **Change events go to windows.** The service emits `flow:changed`, and the main process forwards it to the window that has that project open. AI edits appear live.
3. **Persistence: SQLite with plain SQL and a `PRAGMA user_version` migration runner.** The data model is small, so an ORM adds more than it saves. Driver choice is a spike at the start of Phase 2:
   - `better-sqlite3`: mature, fast, but a native module that must be rebuilt per platform and Electron ABI, and unpacked from `asar`.
   - `node:sqlite` (built into Node, available if Electron 45's Node includes it): no native build, which simplifies the Windows + Linux single-file packaging.
   - Choose by: works in the packaged portable `.exe` and `AppImage` on both platforms, supports transactions and WAL. If both work, prefer `node:sqlite`.
4. **A project is one `.flow` file.** Opening the same file twice focuses the existing window. SQLite is opened with `journal_mode=WAL`, and the file is closed cleanly when its window closes.
5. **Node and edge types are a code-defined registry** (`slug`, `name`, `fields` schema), not DB rows. The six node types and four edge types are fixed today. The registry also feeds the MCP `list_node_types` tool. The `node_types`/`edge_types` tables are dropped.
6. **Cleaner schema.**
   - `flows(id TEXT PK, parent_node_id TEXT NULL, name, description, viewport JSON, is_root, created_at, updated_at)`
   - `nodes(id TEXT PK, flow_id, type, x, y, width, height, data JSON, created_at, updated_at)`
   - `edges(id TEXT PK, flow_id, source, target, source_handle, target_handle, type, label, data JSON, ...)`
   - `activity(id, ts, actor 'user'|'ai'|'connector', op, before JSON, after JSON)` for undo/redo and for showing what the AI changed.
   - A subflow node stores `data.flowId`. `flows.parent_node_id` makes breadcrumbs and recursive delete exact, and removes slug-based lookup.
   - Each project also has a `meta` table (project name, description, schema version, created_at). This replaces the "workspace" row.
7. **Electron hardening:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, a typed `contextBridge` API in the preload script, a strict CSP, `setWindowOpenHandler` denying new windows, `will-navigate` blocked off the app origin, and every IPC handler checks `event.senderFrame`.
8. **Renderer routing:** `HashRouter`, because the app loads from a `file://` or custom protocol, not a server. The route holds only the `flowId` chain.

### Where data lives

| Item | Location |
|---|---|
| App settings, recent projects, window bounds | `app.getPath('userData')/settings.json` |
| Default project library (new projects are created here unless the user picks "Save as…") | `app.getPath('userData')/projects/*.flow` |
| MCP port, auth setting and token | In `settings.json` (token file permissions `0600` on Linux) |
| Logs | `app.getPath('logs')` |

`userData` resolves to `%APPDATA%\Flow Control` on Windows and `~/.config/Flow Control` on Linux (Electron's default; XDG data dir is not used). Users can also open `.flow` files from any folder, for example a synced one.

Overrides, so development and tests never touch real data:
- Unpackaged builds use `userData` + `-dev`.
- Env var `FLOW_CONTROL_DATA_DIR` overrides the data directory (tests use a temp directory).
- The Windows portable `.exe` still stores data in `%APPDATA%`. It extracts to a temp directory at launch, which is not used for data.

### Tray and multi-window

- `Tray` with an `.ico` on Windows and a PNG on Linux. Menu: New Project, Open Project…, Recent Projects (submenu), Show All Windows, MCP server status and "Copy connection config", Settings, Quit. The menu is built by a pure function so it can be unit-tested.
- **Linux caveat:** tray icons need StatusNotifier/AppIndicator support. KDE, XFCE and most others have it. GNOME needs an extension. If `Tray` creation fails or the desktop does not support it, the app disables "close to tray" automatically, so closing the last window quits instead of leaving a process nobody can reach.
- Setting "Keep running in tray when all windows close". Default on for Windows, and on for Linux only when the tray is supported. The MCP server lives only while the app runs, so this setting matters.
- `app.requestSingleInstanceLock()`. A second launch (or `flow-control path/to/file.flow`) sends its argv to the first instance, which opens that project in a new window.
- Window manager keeps `windowId ↔ projectId`, saves bounds and last-viewed flow per project, and restores open windows at startup.
- A small splash window shows while the first project loads (no fixed 7 s sleep).
- `.flow` file association needs an installer. The portable `.exe` and `AppImage` cannot register associations, so "Open with" and drag-onto-exe (argv) are supported instead. The in-app Open dialog covers the rest.

### MCP server

- Official `@modelcontextprotocol/sdk` on an Express/Node HTTP server bound to **`127.0.0.1` only**.
  - `POST/GET/DELETE /mcp`: Streamable HTTP (responses can stream over SSE).
  - `GET /sse` + `POST /messages`: legacy HTTP+SSE transport for clients that have not moved to Streamable HTTP. The SDK marks it deprecated, so it is a compatibility layer on top of the same tool handlers, with its own tests.
- Default port is fixed (chosen in Phase 5) and configurable, so client config files stay valid. If the port is taken, the settings screen shows an error instead of picking a random one silently.
- **Auth is off by default, with an optional bearer token** in settings. When a token is set, requests without it get 401.
- **Origin and Host validation is always on, even with auth off.** Requests whose `Host` is not `127.0.0.1`/`localhost` or whose `Origin` header is a browser origin not on an allow-list are rejected with 403. Desktop MCP clients send no `Origin`, so they are unaffected. This is what stops a web page in your browser from calling the unauthenticated endpoint (the same hole the old `localhost:1212` API has).
- With auth off, any local process of any user on the machine can use the server. That is acceptable for a single-user desktop. The settings screen says so next to the token option.
- The server is **off until enabled** in settings (assumption; easy to flip to on-by-default). Toggle is in the tray menu and settings.
- Tool inputs are validated with `zod`. All tools take an optional `projectId`. Default is the project in the focused window, falling back to the only open project; otherwise the tool returns an error listing open projects.
- Tools (first version):

| Tool | Mutates | Purpose |
|---|---|---|
| `list_projects`, `open_project`, `create_project` | create/open only | Discover and open projects. |
| `list_flows`, `get_flow` | no | Flow tree and a flow's nodes/edges (compact JSON). |
| `describe_flow` | no | Text/Mermaid rendering of a flow so a model can read it cheaply. |
| `search` | no | Text search across node titles and bodies in a project. |
| `list_node_types` | no | Types with their field schemas. |
| `create_node`, `update_node`, `move_node`, `delete_node` | yes | Node CRUD. |
| `connect_nodes`, `update_edge`, `delete_edge` | yes | Edge CRUD. |
| `create_subflow` | yes | Create a subflow node plus its child flow. |
| `apply_layout` | yes | Auto-layout a flow (dagre or elkjs) after bulk AI changes. |
| `undo`, `redo` | yes | From the `activity` table. Undo steps are per project and cover both user and AI actions, in order. |

- Resources: `flow://<projectId>/<flowId>` (read-only JSON) for clients that prefer resources.
- Every tool call runs in one SQLite transaction and is logged with `actor: 'ai'`. The UI briefly highlights nodes changed by the AI.
- Tools carry MCP annotations (`readOnlyHint`, `destructiveHint`) so clients can apply their own permission rules. The app itself does not ask for approval.

### Future: external data

Not built in this plan. Keep a seam: `nodes.data` is free-form JSON, and a `connectors/` folder in main will later hold sources (for example the Google Meet schedule item in `TODO.md`) that write through `FlowService` with `actor: 'connector'`. MCP gets those features for free.

## 5. Testing strategy

Tests are written in the same phase as the feature, not after.

| Level | Tool | What it covers |
|---|---|---|
| Unit / service | Vitest, temp-directory SQLite files | `FlowService`: CRUD, cascading deletes (three-level nest), id/timestamp generation, undo/redo, activity log, migrations from `user_version` 0 → N, zod rejections. |
| IPC | Vitest | Each handler validates input, rejects bad payloads and untrusted sender frames. |
| MCP | Vitest with the SDK's in-process client | Every tool, both transports (Streamable HTTP and SSE), auth on/off, Origin/Host rejection, port-in-use handling, tool call → change event → state. |
| Pure main-process logic | Vitest | Tray menu builder, window manager (focus-if-open), settings load/save/defaults, path resolution and `FLOW_CONTROL_DATA_DIR`. |
| Renderer | Vitest + Testing Library | Store/reducer for flow navigation, the drag-stop persistence batching, edit and new-node modals. |
| End to end | Playwright (`_electron`) with a temp data dir | App starts, create project, add node/edge/subflow, reload, two windows on two projects, same project twice focuses, MCP call changes an open window. Tray interaction itself is not automated (OS-level); only the menu builder is. |
| Packaged smoke | CI, both OSes | Launch the built `.exe` / `AppImage` with a temp data dir and run a short Playwright or script check. |

CI: GitHub Actions matrix (`windows-latest`, `ubuntu-latest`) runs lint, typecheck, unit tests, E2E (Linux under `xvfb`), builds the artifact, and runs the packaged smoke test. `.github/dependabot.yml` is updated to cover npm and GitHub Actions only.

## 6. Phased plan

Work happens on branch `electron-migration`. `main` and tag `v0.1.0` remain a working fallback, and Python files are removed only in the last phase.

### Phase 0: Baseline

- [x] Commit or stash the uncommitted `TODO.md` and `custom.css` edits.
- [x] Move the `source.*` archives out of the repo root (or ignore them). *Ignored in `.gitignore`; files left in place.*
- [x] Create branch `electron-migration`.

Verify: `git status` is clean; `main` is untouched.

### Phase 1: Scaffold

- [x] Scaffold `electron-vite` (main, preload, renderer) next to the existing `src/`; move `src/` into the renderer. Rename package to `flow-control` and set a real version. *(0.2.0)*
- [x] Install current dependencies per section 3. ESLint flat config, TypeScript 5.9.x, Vitest, Playwright. Remove `react-flow-renderer`, `uuid`, `graphql`, `graphql-request` once their last use is gone.
- [x] Delete template leftovers (`src/nodes/`, `src/edges/` if unreferenced, `src/tools/`, unused hooks in `src/services/`).
- [x] Hardened `BrowserWindow` defaults, CSP, navigation guards, preload with an empty typed API.
- [x] Scripts: `dev`, `build`, `lint`, `typecheck`, `test`, `test:e2e`, `package`.
- [x] Paths module: `userData` resolution, `-dev` suffix, `FLOW_CONTROL_DATA_DIR`. Tests for it.

Installed (2026-12-21): electron 45.8.2, electron-vite 6.0.0, vite 8.4.5, @vitejs/plugin-react 6.3.1, typescript 5.9.3, eslint 10.17.0 + typescript-eslint 8.76.0, vitest 5.1.2, @playwright/test 1.66.1, electron-builder 26.18.0, @xyflow/react 13.1.0, react 18.3.1, react-bootstrap 2.10.10, zod 4.6.7, zustand 5.1.0, @modelcontextprotocol/sdk 1.32.3, express 5.3.0, @dagrejs/dagre 3.1.5. `npm audit --omit=dev`: 0 vulnerabilities.

**Deviation: no router.** `react-router-dom` 6.30.6 still has a high advisory (open redirect, fixed only in 7.18.3+). The only route state is the `flowId` chain, which the designer store holds, so the router was dropped instead of upgraded. The window decides picker vs. designer from `window.flow.getContext()`.

**Deviation: dependency split.** Main-process packages (MCP SDK, express, zod, dagre) are `dependencies` and ship in the app's `node_modules`. Renderer packages are `devDependencies` because Vite bundles them.

Verify: `npm run dev` shows the existing UI in an Electron window (data calls still failing is expected at this point); `npm run lint`, `typecheck` and `test` pass; `npm audit --omit=dev` shows no high findings.

### Phase 2: Data layer and project lifecycle

- [x] Driver spike (`node:sqlite` vs `better-sqlite3`): confirm it works from a packaged portable `.exe` and `AppImage`. Record the choice here.
  **Choice: `node:sqlite`.** `scripts/sqlite-spike.cjs` in the Electron 45.8.2 main process (Node 24.24.0, SQLite 3.54.1): WAL, `BEGIN IMMEDIATE` transactions and FK cascades work. No native module, nothing to unpack from `asar`. The packaged check runs in CI (packaged smoke test) and in Phase 6.
- [x] Schema, migration runner, `FlowService`, node/edge type registry, activity log (section 4). Tests per section 5.
  Notes: `nodes.parent_id` was added for the existing nested-node feature. `activity` stores row-level before/after snapshots per step (`changes` JSON) plus an `undone` flag, which makes undo/redo exact, including recursive deletes. The registry also records each type's handle ids, so edges are validated and AI edges get sensible default handles.
- [x] Typed preload API `window.flow.*` with zod-validated handlers; sender-frame checks. Tests.
  Project calls are bound to the calling window's project in the main process; the renderer never passes a project id.
- [x] `settings.json` (JSON, atomic write, defaults, recent projects).
- [x] Project lifecycle: New / Open `.flow` / Recent / Save as. A project picker window replaces the old "workspaces" home page.
- [x] Replace `src/api.ts` with `window.flow` calls. No string-built queries remain.

Verify: service and IPC tests pass; in `npm run dev`, create a project, add nodes, edges and a subflow, restart, and see them restored; the `.flow` file exists in the dev data directory.

### Phase 3: React Flow v12+ and designer cleanup

- [x] `reactflow` → `@xyflow/react` (imports, stylesheet path, `measured` dimensions, `onReconnect`, `NodeResizer`). Follow the official migration guide.
  Went straight to v13 (13.1.0), following the v13 migration guide: `onNodesChange` receives a changeset (`changes.applyTo`), and `applyNodeChanges` no longer exists.
- [x] Persist position/size on `onNodeDragStop` and resize end only, batched per drag.
- [x] Replace the `urlLoadFlow` effect loop with one store (Zustand or a reducer) keyed by the `flowId` chain. Fix stale closures.
- [x] Edge type selection instead of the hard-coded `1`. *Also: an edge type and label editor for the selected edge (closes "Labelled edges").*
- [x] Undo/redo UI and keyboard shortcuts, on the activity log. Closes two `TODO.md` items.
- [ ] Optional: React 19. *Not done; React 18.3.1 kept.*

Also done here: change the node type in the edit modal (TODO "Allow changing the node type"), and auto layout from the side panel.

Verify: renderer tests; Playwright test for create/edit/delete each node type, reconnect an edge, nested subflow navigation and breadcrumb, viewport restore after reload, undo/redo.

### Phase 4: Multi-window and tray

- [x] Window manager (`windowId ↔ projectId`), focus-if-open, state restore.
- [x] Single-instance lock and argv `.flow` handling.
- [x] Tray icon, menu builder, close-to-tray setting, Linux tray-support detection and fallback.
- [x] Per-window change events.

**Deviation: no splash window.** Opening a project file takes milliseconds, so windows are created hidden and shown on `ready-to-show`, which avoids both the blank flash and the old 7 s sleep. Add a splash later if first loads turn out to be slow.

Verify: unit tests for window manager, settings and menu builder; Playwright: two windows on two projects both editable, same project twice focuses the first, second app launch with a path opens it in the running instance. Manual check of the tray on Windows and on one Linux desktop.

### Phase 5: MCP server

- [x] Streamable HTTP and legacy SSE transports on `127.0.0.1`, Origin/Host validation, optional bearer token, enable toggle, port setting and port-in-use error.
  **Default port: 47615.** Endpoints: `/mcp` (Streamable HTTP), `/sse` + `/messages` (legacy), `/health`. Any request with an `Origin` header that is not on `mcp.allowedOrigins` (empty by default), including `Origin: null`, gets 403.
- [x] Tools and resources from section 4, with annotations.
- [x] Live UI refresh and `actor: 'ai'` highlighting.
- [x] README section: connect Kiro / Claude Desktop / other clients with an `mcp.json` snippet (HTTP URL, optional token header).

Not done: the "MCP Inspector run" in Verify. The Vitest suite drives every tool over both transports with the SDK's own client instead.

Verify: MCP tests per section 5; MCP Inspector run listing and calling each tool over both transports; a request with a browser `Origin` gets 403; with a token configured, a request without it gets 401; create a node through MCP and see it appear in an open window; `undo` removes it.

### Phase 6: Packaging, CI and Python removal

- [x] `electron-builder`: Windows `portable` target and Linux `AppImage` target, one file each. Include the SQLite driver unpacked from `asar` if `better-sqlite3` was chosen. *(`node:sqlite` needs no unpacking. Config is in `package.json` under `build`.)*
- [x] GitHub Actions matrix build and packaged smoke test on both OSes. (Building the AppImage needs a Linux runner; the Windows machine cannot produce it, so CI is the normal path.) *`.github/workflows/ci.yml`; the smoke test reruns two Playwright specs against the packaged file via `FLOW_CONTROL_EXECUTABLE`. Not yet run on GitHub.*
- [ ] Manual verification: run the packaged builds on Windows and on a Linux machine or VM from a clean user profile; first run creates data in the expected directory; tray, two windows and MCP work.
  **Windows, automated (2026-12-21):** `Flow Control-0.2.0-portable.exe` built (109.2 MB, unsigned). Started with a temp `FLOW_CONTROL_DATA_DIR`, it came up in about 12 s. `scripts/mcp-smoke.mjs` listed 19 tools, then created a project and a node and undid the node. The project file was written to `<data>/projects/`, not to the launcher's unpack folder. A browser `Origin` got 403. This confirms `node:sqlite` works in the packaged build. All 5 Playwright specs pass against `release/win-unpacked/flow-control.exe`.
  The portable `.exe` is a launcher that unpacks the app and starts it as a child process, so Playwright cannot attach to it directly. CI therefore drives `win-unpacked` with Playwright and checks the portable file over MCP.
  **Still open:** manual tray check on Windows; the Linux AppImage (needs CI or a Linux machine); running from a clean user profile with the default data directory (`%APPDATA%\Flow Control`).
  **Release automation (added 2026-12-21):** `.github/workflows/ci.yml` now has a `release` job after `build`. On a push to `main`, when `package.json` has a version with no `v<version>` tag, it takes the notes from the matching `CHANGELOG.md` section (`scripts/release-notes.ts`, fails if missing), downloads both platforms' files, writes `SHA256SUMS.txt`, and runs `gh release create`. Asset names no longer contain spaces: `Flow-Control-<version>-win-x64-portable.exe` and `Flow-Control-<version>-linux-x64.AppImage`. A hyphenated version is a pre-release. The workflow has **not run on GitHub yet**: `main` is still at the Python commit `d9aea24` and `electron-migration` was never pushed, so the first run happens when this branch is merged.
  Fix made while packaging: the Windows build icon now uses `resources/icons/icon.png`. The `.ico` from `desktop/` is 48×48, and electron-builder requires at least 256×256.
- [x] Update README (build, run, data locations, MCP setup) and `.gitignore`.
- [x] **Separate final commit** after the above is verified: delete `server/`, `desktop/`, `flow.py`, `flow.pyw`, `flow.spec`, `requirements.txt`, `data/`, `settings.p`, `.venv`, and Python-related `.vscode` tasks and ignore rules.
  *Done 2026-12-21, at the user's request, before the Linux and tray checks.* Also removed: PyInstaller's `build/`, `__pycache__`, and the root `favicon.ico`/`logo.png`, which are identical to the files in `resources/icons/`. The design sources from `desktop/` (`favicon.psd`, `favicon.svg`, `logo.svg`, `logo2.png`) moved to `resources/icons/source/`. The untracked `dist/` (the v0.1.0 PyInstaller release files) was left in place. Tag `v0.1.0` still has the Python app.

Verify: clean checkout `npm ci && npm run package` succeeds; no Python needed on `PATH`; CI green on both OSes.

## 7. Assumptions to confirm

1. The MCP server is **off until enabled**. Say so if you want it on by default.
2. Default MCP port will be chosen in Phase 5 and be configurable.
3. Windows distribution is the portable `.exe` (no installer, no file association, no auto-update). If you later want an installer or auto-update, that is an additional target.
4. Linux target is `AppImage` for x64 only. ARM would be a separate build.
5. Linux and macOS: macOS is out of scope.

## 8. Risks

- **Native SQLite module** (if `better-sqlite3` is chosen): ABI mismatch gives "module did not self-register" errors, and the module must be unpacked from `asar` in both packaged formats. The Phase 2 spike exists to settle this early.
- **AppImage on Linux:** it may need FUSE 2 on some distributions, and Electron's sandbox can fail on systems that restrict unprivileged user namespaces (for example recent Ubuntu). Test on a current Ubuntu and one other distro. Do not turn the renderer sandbox off in code to work around it.
- **Linux tray support** varies by desktop. The fallback behavior is in Phase 4.
- **Cross-building:** a single Windows machine cannot build the AppImage. CI or a Linux machine is required.
- **`@xyflow/react` changes** to node dimensions and callbacks. Handled in its own phase with Playwright coverage.
- **Recent majors:** Vite 8, TypeScript 7 and ESLint 10 may have lagging plugins. Pin to the newest versions that install without peer warnings.
- **Unauthenticated local MCP:** protected from browsers by Origin/Host checks and loopback binding, but open to other local processes. Mitigations: off by default, optional token, tools annotated for client-side permissioning, undo log.
