// Types shared by the main process, preload and renderer.
import type { EdgeDirection, KindColors, NodeSections } from './registry';

export type { EdgeDirection, KindColors, NodeSections };

export type Actor = 'user' | 'ai' | 'connector';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ProjectMeta {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  schemaVersion: number;
}

export interface ProjectInfo extends ProjectMeta {
  filePath: string;
}

export interface FlowRecord {
  id: string;
  /** The subflow node that owns this flow. Null for the root flow. */
  parentNodeId: string | null;
  /** The flow containing parentNodeId. Null for the root flow. */
  parentFlowId: string | null;
  name: string;
  description: string;
  viewport: Viewport | null;
  isRoot: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A node's link to another project file. The linked file's root flow is the node's subflow. */
export interface NodeLink {
  /** As stored: relative to this project file when possible. */
  path: string;
  /** Absolute path as last recorded. Used when the relative path no longer finds the file. */
  absolutePath: string;
  /** The flow to open: the linked file's root flow. Null when the file cannot be opened. */
  flowId: string | null;
  /** Why the file cannot be opened, or null. */
  error: string | null;
}

/** A file whose content was copied into a node's subflow. The copy is refreshed from the file. */
export interface NodeImport {
  /** Prefix of the imported rows' ids. Also identifies the import. */
  id: string;
  /** As stored: relative to this project file when possible. */
  path: string;
  absolutePath: string;
  /** False when the file is at neither path; the copy then stays as it was. */
  found: boolean;
}

export interface NodeRecord {
  id: string;
  flowId: string;
  /** Parent node for nested (sub) nodes inside the same flow. */
  parentId: string | null;
  /** What the node is: process, decision, input, output, resource, start or stop. */
  kind: string;
  /** Layout and styling preset: card or compact. */
  template: string;
  /** Which parts the node shows. */
  sections: NodeSections;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  data: Record<string, unknown>;
  /** Set when the node's subflow lives in another file. */
  link: NodeLink | null;
  /** Files copied into the node's subflow, refreshed from those files. */
  imports: NodeImport[];
  createdAt: string;
  updatedAt: string;
}

export interface EdgeRecord {
  id: string;
  flowId: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  type: string;
  label: string | null;
  /** Arrowheads: none, forward (at target), backward (at source) or both. */
  direction: EdgeDirection;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface FlowContents {
  flow: FlowRecord;
  nodes: NodeRecord[];
  edges: EdgeRecord[];
}

// ----- layout, export and import ---------------------------------------------

/** Everything auto-layout reads, stored in the project file (meta key "layout"). */
export interface LayoutSettings {
  direction: 'TB' | 'LR';
  nodeSep: number;
  rankSep: number;
  margin: number;
  /** Size used for a node that has no stored width. */
  defaultWidth: number;
  /** Size used for a node that has no stored height. */
  defaultHeight: number;
}

/** Canonical form of a flow: no timestamps, sorted by id, keys in a fixed order. Also accepted by import. */
export interface ExportedEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
  type: string;
  label: string | null;
  direction: EdgeDirection;
  data: Record<string, unknown>;
}

export interface ExportedNode {
  id: string;
  kind: string;
  template: string;
  sections: NodeSections;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  parentId: string | null;
  data: Record<string, unknown>;
  /** Set when the subflow lives in another file. */
  link?: { path: string; absolutePath?: string };
  /** The subflow's content (a local subflow, or a linked one when links are followed). */
  flow?: ExportedFlow;
}

export interface ExportedFlow {
  id: string;
  name: string;
  description: string;
  nodes: ExportedNode[];
  edges: ExportedEdge[];
}

export interface ExportResult {
  /** sha256 of the canonical JSON of `flow`. Equal hashes mean equal charts. */
  hash: string;
  flow: ExportedFlow;
}

export interface ImportCounts {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
}

/** What refreshing the imported files did. */
export interface RefreshSummary {
  /** Imports whose file was read (whether or not anything changed). */
  refreshed: number;
  /** Imports that could not be refreshed; their copies stay as they were. */
  errors: { nodeId: string; path: string; error: string }[];
}

export interface ImportSummary {
  flowId: string;
  nodes: ImportCounts;
  edges: ImportCounts;
  flows: { created: number; deleted: number };
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface ChangeEvent {
  projectId: string;
  actor: Actor;
  op: string;
  flowIds: string[];
  nodeIds: string[];
  edgeIds: string[];
  history: HistoryState;
}

export interface SearchHit {
  nodeId: string;
  flowId: string;
  flowName: string;
  kind: string;
  text: string;
}

export interface RecentProject {
  filePath: string;
  name: string | null;
  exists: boolean;
}

export interface McpStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  authEnabled: boolean;
  error: string | null;
}

/** The user's colour mode choice. "system" follows the OS. */
export type ColorModeSetting = 'system' | 'light' | 'dark';

export interface AppSettingsView {
  colorMode: ColorModeSetting;
  keepInTray: boolean;
  traySupported: boolean;
  mcp: {
    enabled: boolean;
    port: number;
    authEnabled: boolean;
    token: string | null;
    allowedOrigins: string[];
  };
}

export type WindowContext =
  | { view: 'picker' }
  | { view: 'project'; project: ProjectInfo; lastFlowId: string | null };
