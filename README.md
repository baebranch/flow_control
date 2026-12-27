# Flow Control

[![Build](https://github.com/baebranch/flow_control/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/baebranch/flow_control/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/baebranch/flow_control)](https://github.com/baebranch/flow_control/releases/latest)
[![License: personal use](https://img.shields.io/badge/license-personal%20use-blue)](LICENSE)

A desktop app for designing, architecting and visualizing systems and processes as nested flow diagrams. Every box can open its own flow, so a diagram can go from the big picture down to the detail without getting crowded. AI clients can read and edit your diagrams through a built-in [MCP](https://modelcontextprotocol.io) server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="A flow of an order fulfilment process with a node selected and the details panel open" src="docs/images/overview-light.png">
</picture>

## Features

- **Nested flows.** A *SubFlow* node opens its own flow. Breadcrumbs take you back up.
- **Linked flow files.** A subflow can be another `.flow` file. It opens in place, and changes made inside it are saved to that file.
- **One file per project.** A project is a single `.flow` file (an SQLite database) that you can keep anywhere, for example in a synced folder.
- **Several projects at once**, each in its own window. Window positions and the last flow you viewed are remembered.
- **Undo and redo** for every change, including changes made by AI clients.
- **Node kinds** (process, decision, input, output, resource, start, stop) with colours, templates and optional sections, nested nodes, auto layout.
- **Markdown in nodes**, written in a visual editor: headings, lists, links, code and tables show on the node.
- **Edges** in four styles, with labels and optional arrows at either or both ends.
- **Light and dark modes** that follow your operating system, or that you pick in Settings.
- **Tray icon** with recent projects and MCP controls.
- **MCP server** so Kiro, Claude Desktop and other AI clients can read and edit open flows. Off until you turn it on.
- **Private by default.** No account, no cloud, no telemetry. Everything stays on your machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/nested-dark.png">
  <img alt="The Fulfilment subflow, one level down, with a breadcrumb showing where you are" src="docs/images/nested-light.png">
</picture>

## Download

Get the latest build from the [Releases page](https://github.com/baebranch/flow_control/releases/latest). Each release is two single files and a checksum list:

| Platform | File | Notes |
|---|---|---|
| Windows (x64) | `Flow-Control-<version>-win-x64-portable.exe` | No installer. Double-click to run. |
| Linux (x64) | `Flow-Control-<version>-linux-x64.AppImage` | `chmod +x` the file, then run it. |
| Both | `SHA256SUMS.txt` | Compare with `sha256sum -c SHA256SUMS.txt` (Linux) or `Get-FileHash` (Windows). |

**Windows.** The `.exe` is not code-signed, so SmartScreen may show "Windows protected your PC" the first time. Choose *More info*, then *Run anyway*. The portable build unpacks itself to a temporary folder each time it starts, so launch can take around ten seconds. Your data is never kept in that folder.

**Linux.** AppImages need FUSE 2 (`libfuse2`, or `libfuse2t64` on recent Ubuntu). Flow Control keeps Chromium's sandbox on. On Ubuntu 24.04 and later, AppArmor restricts unprivileged user namespaces, which the sandbox needs; if the app exits at start-up with a sandbox error, you can allow them with `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` (this relaxes a system-wide setting until the next reboot). The system tray needs a desktop that supports StatusNotifier icons (KDE, XFCE and most others; GNOME needs an extension). Without a tray, closing the last window quits the app.

**File association.** Portable builds cannot register the `.flow` file type. Open files with **Open…** in the app, with *Open with…*, or by dropping a `.flow` file onto the executable.

**Upgrading.** A newer version upgrades a project file the first time it opens it, and older versions cannot open the file after that. Keep a copy of a `.flow` file if you might go back. [v0.1.0](https://github.com/baebranch/flow_control/releases/tag/v0.1.0) was the Python version; its data is not migrated.

## Using Flow Control

1. **Create a project.** Choose **New project** in the picker. It is saved in your project library. Use **Create as…** to pick a folder yourself.
2. **Add nodes.** Use the last button in the controls at the bottom left. Choose a type, fill in its fields, and it appears in the middle of the view. Bodies and labels are Markdown, written in a visual editor with a formatting toolbar. Its last button switches to the raw Markdown.
3. **Connect them.** Drag from a handle (a dot on a node's edge) to a handle on another node. Any handle can start or end an edge. The node you drag from is the source, and the arrow points at the node you drag to. Drag an end of an edge to reconnect it, or drop it on empty canvas to delete it.
4. **Go deeper.** Turn on a node's *Subflow* section, then double-click the node or press **Open** on it. Subflow nodes show a small icon beside the kind icon. The title of the node is the name of its flow. A subflow can also come from another `.flow` file, chosen when creating the node or later in **Edit**:
   - *Link to a file*: the subflow is that file. Changes made inside it are saved to that file.
   - *Import a file*: the file's content is copied into the subflow, next to anything already there. The copy is refreshed from the file when the project opens and when you press **Refresh**, removals included, so edit the file rather than the copy. **Edit** lists a subflow's imports, with *Stop refreshing* and *Remove*.
5. **Edit.** Select a node for **Edit**, **Delete** and **Nested node** actions. Select an edge to change its style, its arrows or its label, or double-click it to go straight to the label. The details panel at the top right also holds auto layout and the style and arrows for new edges.
6. **Undo mistakes** with <kbd>Ctrl</kbd>+<kbd>Z</kbd> and redo with <kbd>Ctrl</kbd>+<kbd>Y</kbd> (or <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>). <kbd>Delete</kbd> removes the selection. Inside a node dialog, the same keys undo and redo your typing.

Every node has the same parts, and you choose which it shows:

| Part | Choices | What it does |
|---|---|---|
| Kind | Process, Decision, Input, Output, Resource, Start, Stop | What the node is. Shown as a small shape in the corner (a diamond for Decision, a circle for Start) and as the border colour. Change the colours in Settings → Node kinds. They are saved in the project file. |
| Template | Card, Compact | The layout and styling. Card has a title and body. Compact is a short, body-only node. |
| Sections | Header, Body, Subflow | Header is a plain-text title. Body is Markdown. Subflow adds an **Open** button and a child flow: a new flow, a link to another `.flow` file, or a copy of one. Hiding a section keeps its content. Turning Subflow off deletes the child flow (for a link, only the link). |

Titles are plain text and are always the largest heading on a node. Links in Markdown are shown but never opened from a node, and raw HTML is shown as text.

**Colour mode.** Settings → Appearance switches between System, Light and Dark. System follows your operating system.

### Where your data is stored

| What | Windows | Linux |
|---|---|---|
| Settings, recent projects, window positions | `%APPDATA%\Flow Control\settings.json` | `~/.config/Flow Control/settings.json` |
| Project library | `%APPDATA%\Flow Control\projects\` | `~/.config/Flow Control/projects/` |
| Logs | `%APPDATA%\Flow Control\logs\` | `~/.config/Flow Control/logs/` |

Projects you create with **Create as…** or **Save as…** live wherever you put them. Back up a project by copying its `.flow` file. Set `FLOW_CONTROL_DATA_DIR` to use a different data folder.

## Connect an AI client (MCP)

1. Open **Settings** (the gear button, or the tray menu) and turn on **Enable MCP server**. It only runs while the app runs.
2. Choose **Copy mcp.json snippet** and paste it into your client's MCP settings. For Kiro that is `.kiro/settings/mcp.json` in a workspace, or `~/.kiro/settings/mcp.json` for all workspaces:

```json
{
  "mcpServers": {
    "flow-control": {
      "url": "http://127.0.0.1:47615/mcp"
    }
  }
}
```

With **Require a bearer token** turned on, the snippet also carries the token:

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

Clients that only speak the older HTTP+SSE transport can use `http://127.0.0.1:47615/sse`. Clients that can only launch local commands, such as some versions of Claude Desktop, can use a bridge: `npx mcp-remote http://127.0.0.1:47615/mcp`. The port can be changed in Settings; if it is taken, Settings shows an error instead of picking another one.

**Tools:** `list_projects`, `open_project`, `create_project`, `list_flows`, `get_flow`, `describe_flow` (Mermaid or a text outline), `search`, `list_node_types`, `create_node`, `update_node`, `move_node`, `delete_node`, `connect_nodes`, `update_edge`, `delete_edge`, `create_subflow` (new, linked or imported from a file), `embed_subflow`, `refresh_imports`, `import_flow`, `export_flow`, `apply_layout`, `layout_settings`, `undo`, `redo`. Flows are also exposed as read-only resources at `flow://<projectId>/<flowId>`. Node bodies and labels are Markdown, and edges take a `direction` (`none`, `forward`, `backward` or `both`) that sets their arrows.

**Charts that can be rebuilt.** To generate a chart (for example from code structure) and rebuild it later without confusion:

- Choose the ids yourself, from names. `create_node`, `connect_nodes`, `create_subflow` and `create_project` take an `id`. A subflow whose node id you chose gets the child flow id `<node id>.flow`, and a project with a chosen id gets the root flow `<id>.root`.
- Write the whole flow with `import_flow`. It matches nodes and edges by id in one undo step, leaves unchanged rows alone, deletes the ones you no longer list, and with `positions: "keep"` keeps positions someone moved by hand.
- Compare builds with the `hash` from `export_flow`. The export leaves out timestamps and undo history and sorts by id, so the hash changes only when the chart changes. The `.flow` file itself still differs between builds in its timestamps.
- Give nodes a `width` and `height`. Auto-layout uses the settings stored in the project (`layout_settings`), so a layout repeats across app versions.

Tools work on the project in the focused window, or the only open project, unless you pass a `projectId`. Edits apply immediately, briefly highlight the nodes they changed, and can be undone like any of your own edits. Tools carry read-only and destructive hints, so your client's permission settings decide what needs approval.

**Security.** The server listens on `127.0.0.1` only. Requests with a non-loopback `Host`, or with a browser `Origin` header, are always rejected, so a web page in your browser cannot reach it even when no token is set. With the token off, any program on your computer can use the server while it is enabled. Turn the token on if that matters to you.

## Outline specs

An outline spec describes a product in plain language as **groups**, **features** and **steps**, in YAML that a person writes and reviews. A command compiles it into charts, so a non-technical reader can open a group, then a feature, and follow it. The same spec always gives the same charts: nothing is summarised or sorted by content, ids come from names, and the layout and edge order are fixed.

```bash
npm run outline:lint  -- <specDir>   # the spec's own rules
npm run outline:check -- <specDir>   # lint, then compare the spec's references with the code
npm run outline:build -- <specDir> [--skip-drift] [--no-flow] [--no-docs]
```

`build` checks first, then writes a `.flow` project (rebuilt from nothing every time, so hand edits are overwritten) and Markdown pages with Mermaid diagrams. It prints a graph hash: equal hashes mean identical charts.

A spec folder holds `outline.config.yaml` (product name, surfaces, size limits, layout directions, what references are checked against, output paths) and `groups/*.yaml`, one group per file. The three levels become three flow levels: the product map (groups), a group (features), and a feature (steps). Each step is one of seven types, and the type fixes the node kind: `trigger` (start), `ask` (input), `do` (process), `check` (decision), `use` (resource), `result` (output), `end` (stop). Features carry a `status` (`built`, `partial`, `planned`) and `refs` to the code that implements them (`gql:`, `rest:`, `mcp:`, `doc:`, `file:`, `cmd:`). `check` fails when an operation, route or tool exists in the code but no feature describes it, or a ref points at something that is gone.

The Rivver Go spec lives in `rivver_go/design/logic`, and its README explains how to write and change it. The code is in `scripts/outline/`; `tests/main/outline.test.ts` covers lint, determinism and the drift check. The scripts run the app's own TypeScript (the project file writer and the layout), so they use `node --experimental-transform-types` and a small loader; the npm scripts set that up.

## Build from source

You need Node.js 22.18 or newer (24 recommended). No other tools.

```bash
npm install
npm run dev            # the app with hot reload
npm run lint
npm run typecheck
npm test               # unit, IPC, MCP and renderer tests (Vitest)
npm run test:e2e       # builds, then drives the app with Playwright
npm run package        # writes release/: the .exe on Windows, the AppImage on Linux
```

Each platform builds its own package: the AppImage needs Linux. CI does this on every push, see below.

<details>
<summary>Project layout</summary>

```
src/main/        Electron main process
  service/       FlowService (the only code that touches a project database), layout
  db/            node:sqlite wrapper and PRAGMA user_version migrations
  mcp/           MCP tools, HTTP transports, start/stop controller
  ipc.ts         window.flow handlers (sender checks, zod validation)
  index.ts       lifecycle, windows, tray, single-instance lock
src/preload/     contextBridge API (sandboxed)
src/shared/      types, zod schemas, node and edge type registry, API contract
src/renderer/    React UI (project picker, designer)
tests/           main/ and renderer/ (Vitest), e2e/ (Playwright), docs/ (README screenshots)
scripts/         release notes, MCP smoke test
  outline/       outline spec compiler (spec -> .flow, Mermaid, Markdown)
```

**Adding a node kind or template:** add it to `NODE_KINDS` or `NODE_TEMPLATES` in `src/shared/registry.ts`. All nodes render with `src/renderer/src/custom/flow_node.tsx`, so a new kind needs only an entry (and a shape in `kind_icon.tsx` if it uses a new one). The registry feeds the forms, the validation and the MCP `list_node_types` tool.

</details>

## Releasing

Releases are automatic. [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request. It lints, type-checks and tests, packages the app on Windows and on Linux, and smoke-tests the packaged files. After a push or merge to `main`, once both builds have passed, it publishes a GitHub release **if `package.json` has a version that has no tag yet**.

To release:

1. Choose the next version ([semver](https://semver.org)) and set it in `package.json` (`npm version <x.y.z> --no-git-tag-version` also updates `package-lock.json`).
2. In [`CHANGELOG.md`](CHANGELOG.md), rename `[Unreleased]` to `[x.y.z] - YYYY-MM-DD`, add a fresh empty `[Unreleased]` above it, and update the link references at the bottom. Preview the release notes with `npm run release:notes`.
3. Merge to `main`.

The workflow then tags `vx.y.z`, creates the release titled "Flow Control x.y.z" with the matching changelog section as its notes, and attaches the Windows `.exe`, the Linux AppImage and `SHA256SUMS.txt`. A version with a hyphen, such as `0.3.0-beta.1`, is published as a pre-release. A push to `main` that does not change the version builds and tests but publishes nothing. If the changelog has no entry for a new version, the release job fails instead of publishing without notes.

The README screenshots come from the real app: run `npm run docs:screenshots` to regenerate `docs/images/` after a UI change.

## License

Flow Control is free for **personal use only**. Commercial use, including use by organizations, is not permitted. See [LICENSE](LICENSE), or contact baebranch@outlook.com for anything else.

## Built with

[Electron](https://www.electronjs.org), [React](https://react.dev), [React Flow](https://reactflow.dev), [Bootstrap](https://getbootstrap.com), the [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk), and Node's built-in SQLite.
