# Changelog

All notable changes to Flow Control are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases are published automatically when a push to `main` contains a new version in
`package.json`. The notes for a release are the matching section of this file, so every
version needs an entry here before it is merged. See [Releasing](README.md#releasing).

## [Unreleased]

## [0.4.1] - 2026-12-27

Imported files that stay current, files as subflows from the Edit dialog, and double-click to open a subflow.

**Project files are upgraded when this version opens them** (schema version 5 records imported
files). A copy of the old file is saved next to it first as `name.flow.v<N>.bak`, where N is its
old schema version.

### Changed

- *Copy a file* is now *Import a file*: the copy remembers its file and is refreshed from it (see below).
  *Copy into this project* on a linked subflow still makes a one-time copy.
- The **Refresh** button also re-reads imported files.

### Added

- **Imported files**: a file's content can be imported into a subflow. The project re-reads the file
  when it opens and when you press **Refresh**: new nodes and edges are added, changed ones updated
  and removed ones deleted. Nodes of your own in the subflow are kept, and so are your edges to
  imported nodes unless that node is removed. Edits to imported nodes are replaced by the file's
  version. A file that cannot be found keeps its copy as it was. The Edit dialog lists a subflow's
  imports, with *Stop refreshing* (keep the nodes) and *Remove*. Imported files are not held open,
  so they can be replaced or regenerated while the project is open.
- The Edit node dialog can fill a subflow from a file: link or import a file when the subflow is
  turned on, import a file into an existing subflow, replace a subflow with a link, or link a
  different file. Each is one undo step.
- Double-click a subflow node to open it. The **Open** button stays. Subflow nodes show a small icon
  beside the kind icon, a link icon when the subflow is another file.
- MCP `refresh_imports` re-reads imported files. `create_subflow` with `mode: "copy"` now makes a
  refreshable import.

### Fixed

- Importing two files with the same node ids into one subflow made the second overwrite the first.
  Imported ids are now prefixed with the subflow node's id and the file's project id.
- Imports that would loop back to the project (directly or through other files) are refused.

## [0.4.0] - 2026-12-27

Flow-chart node kinds, subflows that live in other `.flow` files, and charts that can be
regenerated with the same ids and compared by hash.

**Project files are upgraded when this version opens them** (schema version 4). A copy of the
old file is saved next to it first as `name.flow.v<N>.bak`, where N is its old schema version.
Upgrading a file from schema version 2 or older clears its undo history.

### Changed

- Nodes now have a **kind** (Process, Decision, Input, Output, Resource, Start, Stop), a **template**
  (Card or Compact) and **sections** (header, body, subflow) that can be turned on or off on any node.
  The old node types map to these: Card is a Process card, Default a Process compact, Input and Output
  keep their kind, Source is a Start card, and SubFlow is a Process card with the subflow section on.
  The kind shows as a corner icon and a coloured border.
- Every node has one handle per side, and each handle can start or end an edge. The node you drag
  from is the edge's source and the node you drop on is its target. Existing edges are moved to the
  matching side.
- Hiding a section keeps its content. Turning the subflow section off deletes its child flow
  and everything in it (undoable). On a linked subflow it removes only the link.
- A subflow created with a chosen node id gets the child flow id `<node id>.flow`, and a project
  created with a chosen id gets the root flow id `<id>.root`, so rebuilt projects keep their ids.
- Nodes, edges and flows created in the same millisecond are always listed in the order they were
  created. Before, their order was undefined, which changed `describe_flow` aliases and auto-layout.
- Auto-layout reads its settings (direction, spacing, default node size) from the project file.
  MCP `apply_layout` without `direction` now uses the stored direction (TB unless changed).

### Added

- Settings has a **Node kinds** section to choose each kind's colour. Colours are saved in the project file.
- MCP: `create_node` and `update_node` take `kind`, `template` and `sections`. The old `type` argument still works but is deprecated. Edge handles are now `t`, `r`, `b` and `l`.
- **Linked subflows**: a subflow can be another `.flow` file. Its root flow opens inside this project, and
  changes made inside it are saved to that file; everything else stays in this file. Several files can be
  linked, the same file can be linked more than once, and links can nest. Loops are refused. The link is
  stored relative to this file, with the absolute path as a fallback. A missing file shows as a broken
  link and nothing is deleted. In the New node dialog, choose *Link to a file* or *Copy a file*; the Edit
  dialog can copy a linked file into the project. Undo follows one order across all files, and each
  step changes one file.
- MCP: `create_node`, `connect_nodes` and `create_subflow` take an `id` (and `childFlowId`), and
  `create_project` takes `id` and `rootFlowId`, so AI clients can build charts that come out the same
  every time. `create_subflow` takes `filePath` and `mode` (`link` or `copy`).
- MCP `import_flow`: makes a flow match the given nodes, edges and nested subflows by id, in one undo
  step. Unchanged rows are not touched, unlisted ones are deleted (or kept with `prune: false`), and
  `positions: "keep"` keeps hand-moved positions.
- MCP `export_flow`: a canonical JSON of a flow and its subflows (no timestamps, sorted by id) with a
  sha256 hash. Equal hashes mean equal charts. Its output is valid `import_flow` input.
- MCP `layout_settings` reads or saves the layout settings, and `embed_subflow` copies a linked file
  into the project.
- **Outline specs**: `npm run outline:lint`, `outline:check` and `outline:build` compile a hand-written YAML spec (groups, features, steps) into a three-level `.flow` project, Mermaid diagrams and Markdown pages. The same spec always gives the same charts. See [Outline specs](README.md#outline-specs).

### Fixed

- Dragging an edge from the top handle of a subflow card to the top handle of a source card did not connect.
- The project picker window stayed blank. Settings there now leaves out the node kind colours, which belong to a project.
- Screen readers read each node kind twice in the kind list.

## [0.3.0] - 2026-12-22

Markdown in nodes, a visual editor for it, arrows on edges, and a colour mode setting.

**Project files are upgraded when 0.3.0 opens them** (schema version 2 adds edge arrows).
After that, 0.2.0 can no longer open them, so keep a copy of a `.flow` file if you need to go back.
Existing edges keep no arrows.

### Added

- Markdown in node bodies and in the labels of Input, Output and Default nodes. Line breaks,
  headings, lists, links, code, quotes and tables now show on the node. The text is still stored
  as plain Markdown. Raw HTML is shown as text, and links never open from a node.
- A visual (WYSIWYG) editor for those fields in the New and Edit node dialogs, with a formatting
  toolbar, a raw Markdown mode, and undo and redo for as long as the dialog is open. Text the
  editor cannot read opens as plain Markdown instead.
- Arrows on edges: none, at the target, at the source, or both. Set them per edge in the details
  panel, flip them with the reverse button, and choose the arrows for new edges. A new edge points
  at the node you dragged to, whichever handle the drag started on.
- Double-click an edge to edit its label.
- Colour mode setting (System, Light or Dark) under Settings → Appearance. System follows the
  operating system, as before.
- MCP: `connect_nodes` and `update_edge` take a `direction`, `get_flow` returns each edge's
  direction, and `list_node_types` lists the edge directions.

### Changed

- Nodes follow the colour mode: dark nodes with light text in dark mode. They were always white.
- Card, Source and SubFlow titles are drawn as the node's main heading. Headings in the body are
  always smaller than the title.
- Long bodies scroll inside the node instead of being cut off.
- The node dialogs are wider. Dropdowns in dialogs and in the editor have their own background,
  so they stand out from the dialog in both colour modes.
- Edges are easier to see in dark mode.
- Windows open with the background of the colour mode instead of flashing white.
- Mermaid output (`describe_flow`) draws arrows as the canvas does: `---`, `-->` or `<-->`.
  Mermaid output, search results and MCP node labels show Markdown labels as plain text.
- `list_node_types` reports body and label fields as `markdown` instead of `textarea`.

### Fixed

- <kbd>Ctrl</kbd>+<kbd>Z</kbd> inside a node dialog no longer undoes changes in the flow behind it.

## [0.2.0] - 2026-12-21

Flow Control is now a standalone Electron desktop app. The Python server and pywebview
shell are gone. **Data from 0.1.0 is not migrated:** 0.2.0 starts with an empty project list.

### Added

- Single-file downloads: a portable `.exe` for Windows (x64) and an AppImage for Linux (x64).
- Projects: each project is one `.flow` file (an SQLite database) that you can keep anywhere,
  for example in a synced folder. This replaces workspaces.
  - Several projects open at once, each in its own window. Opening a project that is already
    open focuses its window.
  - Project picker with recent projects, New project, Create as…, Open… and Save as….
  - Window positions and the last viewed flow are restored on the next start.
- Tray icon with New, Open, Recent, Show all windows and MCP controls. A setting keeps the app
  running in the tray when the last window closes (on by default where the desktop has a tray).
- Opening a `.flow` file from the command line, or launching a second copy, hands the file
  to the running instance.
- Built-in MCP server so AI clients such as Kiro and Claude Desktop can read and edit open flows.
  - Streamable HTTP at `/mcp` and the older HTTP+SSE transport at `/sse`, on `127.0.0.1` only.
  - Off until enabled in Settings. Optional bearer token. Requests that carry a browser `Origin`
    header or a non-loopback `Host` are always rejected.
  - 19 tools (list, read, describe as Mermaid or outline, search, create, update, move, connect,
    delete, auto-layout, undo, redo) and `flow://` resources. Tools carry read-only and
    destructive hints so a client can ask for approval.
  - Nodes changed by an AI client are highlighted briefly.
- Undo and redo for every change, including AI edits (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z, and buttons).
- Edge labels, an edge type editor, and a choice of type for new edges.
- Changing a node's type from the edit dialog.
- Auto layout for a flow.
- Settings dialog (tray behaviour, MCP server, port and token).
- Light and dark themes that follow the operating system, with one consistent style for the
  toolbar, controls, node actions and details panel, and an animated details panel.

### Changed

- Upgraded to React Flow 13 (`@xyflow/react`) and refreshed all dependencies.
  `npm audit` reports no vulnerabilities in the production dependencies.
- Dragging or resizing a node saves once when you let go, as a single undo step, instead of
  sending a request for every mouse move.
- Node and edge types are defined in code instead of database tables.
- Subflows are linked to their parent node, so breadcrumbs and deletes are exact.
- Navigation between flows is driven by one store instead of an effect that reloaded whenever
  its own state changed. This replaces the code behind the "update node loop" in the old TODO list.
- Data lives in the operating system's application data folder
  (`%APPDATA%\Flow Control` on Windows, `~/.config/Flow Control` on Linux).
  Set `FLOW_CONTROL_DATA_DIR` to use another folder.

### Fixed

- Rows created in the same session no longer share one default id and timestamp.
- Deleting a node that no longer exists reports an error instead of crashing.
- Deleting a subflow removes the flows nested inside it at every level.
- Node and edge data is stored as plain JSON instead of encoded strings, and nothing builds
  queries from user text any more, so names containing quotes work.

### Removed

- The Python GraphQL server, the pywebview window, PyInstaller packaging and the 7-second
  start-up wait.
- The workspace model and the old `data/application.db`. The Python app is still available
  at the [0.1.0 release](https://github.com/baebranch/flow_control/releases/tag/v0.1.0).

### Security

- The old local GraphQL endpoint had no authentication and allowed any web page to read and
  delete data. It no longer exists.
- Settings are stored as JSON instead of a pickle file.
- The window runs sandboxed with context isolation, a strict Content Security Policy,
  navigation and new-window blocking, and validated IPC.

## [0.1.0] - 2025-01-02

First release: a Python desktop app (aiohttp + GraphQL server in a pywebview window, built with
PyInstaller) for drawing nested flow diagrams with React Flow.

### Added

- Workspaces, each with a default flow.
- Card, source, input, output, default and subflow nodes, edges, and nested nodes.
- Subflow nodes that open a nested flow, with breadcrumb navigation.
- Edit and delete for nodes and edges, and a details panel for the selection.

[Unreleased]: https://github.com/baebranch/flow_control/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/baebranch/flow_control/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/baebranch/flow_control/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/baebranch/flow_control/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/baebranch/flow_control/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/baebranch/flow_control/releases/tag/v0.1.0
