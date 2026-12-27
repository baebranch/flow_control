// The typed window.flow API. Methods map 1:1 to IPC channels "flow:<method>".
// Project methods act on the project of the calling window; the main process
// resolves it from the sender, so a window can only reach its own project.
import type {
  AttachFileInput,
  CreateEdgeInput,
  CreateNodeInput,
  CreateProjectInput,
  DetachImportInput,
  ExportOptions,
  FileSubflowInput,
  ImportFlowInput,
  KindColorsInput,
  LayoutSettingsInput,
  MoveNodesInput,
  UpdateEdgeInput,
  UpdateFlowInput,
  UpdateMetaInput,
  UpdateNodeInput,
} from './schemas';
import type {
  AppSettingsView,
  ChangeEvent,
  ColorModeSetting,
  EdgeRecord,
  ExportResult,
  FlowContents,
  FlowRecord,
  HistoryState,
  ImportSummary,
  KindColors,
  LayoutSettings,
  McpStatus,
  NodeRecord,
  ProjectMeta,
  RecentProject,
  RefreshSummary,
  SearchHit,
  Viewport,
  WindowContext,
} from './types';

export interface SettingsPatch {
  colorMode?: ColorModeSetting;
  keepInTray?: boolean;
  mcp?: { enabled?: boolean; port?: number; authEnabled?: boolean; regenerateToken?: boolean; allowedOrigins?: string[] };
}

export interface FlowApi {
  getContext(): Promise<WindowContext>;

  // Project picker
  listRecent(): Promise<RecentProject[]>;
  createProject(input: CreateProjectInput): Promise<void>;
  /** Shows a save dialog and creates the project at the chosen path. Resolves false if cancelled. */
  createProjectAs(input: CreateProjectInput): Promise<boolean>;
  openProjectDialog(): Promise<boolean>;
  openProjectPath(filePath: string): Promise<void>;
  removeRecent(filePath: string): Promise<void>;
  showPicker(): Promise<void>;

  // Current project
  getMeta(): Promise<ProjectMeta>;
  updateMeta(input: UpdateMetaInput): Promise<ProjectMeta>;
  saveProjectAs(): Promise<boolean>;
  listFlows(): Promise<FlowRecord[]>;
  getRootFlow(): Promise<FlowRecord>;
  getFlow(flowId: string): Promise<FlowContents>;
  getFlowPath(flowId: string): Promise<FlowRecord[]>;
  updateFlow(input: UpdateFlowInput): Promise<FlowRecord>;
  setViewport(flowId: string, viewport: Viewport): Promise<void>;
  setLastFlow(flowId: string): Promise<void>;
  createNode(input: CreateNodeInput): Promise<NodeRecord>;
  updateNode(input: UpdateNodeInput): Promise<NodeRecord>;
  moveNodes(input: MoveNodesInput): Promise<NodeRecord[]>;
  deleteNodes(ids: string[]): Promise<{ nodeIds: string[]; edgeIds: string[]; flowIds: string[] }>;
  createEdge(input: CreateEdgeInput): Promise<EdgeRecord>;
  updateEdge(input: UpdateEdgeInput): Promise<EdgeRecord>;
  deleteEdges(ids: string[]): Promise<string[]>;
  applyLayout(flowId: string): Promise<void>;
  /** Auto-layout inputs stored in the project that owns the flow. */
  getLayoutSettings(flowId?: string): Promise<LayoutSettings>;
  setLayoutSettings(input: LayoutSettingsInput, flowId?: string): Promise<LayoutSettings>;
  /** Makes a flow match the given content by id, in one undo step. */
  importFlow(input: ImportFlowInput): Promise<ImportSummary>;
  /** Canonical content of a flow (no timestamps) and its hash. */
  exportFlow(flowId?: string, options?: ExportOptions): Promise<ExportResult>;
  /** Shows an open dialog for a .flow file. Resolves null if cancelled. */
  chooseFlowFile(): Promise<string | null>;
  /** Creates a node whose subflow is the root flow of another project file. Edits inside it are written to that file. */
  linkSubflow(input: FileSubflowInput): Promise<NodeRecord>;
  /** Creates a node holding a copy of another project file's content. */
  copyFileAsSubflow(input: FileSubflowInput): Promise<NodeRecord>;
  /** Replaces a linked node's link with a copy of the linked file's content. */
  embedLink(nodeId: string): Promise<NodeRecord>;
  /** Sets an existing node's subflow from another project file: a link to it, or a copy of its content. */
  attachFile(input: AttachFileInput): Promise<NodeRecord>;
  /** Re-reads every imported file and syncs its copy (removals included). */
  refreshImports(): Promise<RefreshSummary>;
  /** Stops refreshing an import; removeContent also deletes what it copied in. */
  detachImport(input: DetachImportInput): Promise<NodeRecord>;
  search(query: string): Promise<SearchHit[]>;
  /** Highlight colour per node kind for this project (defaults filled in). */
  getKindColors(): Promise<KindColors>;
  /** Saves colour overrides in the project file. Returns the full, merged set. */
  setKindColors(colors: KindColorsInput): Promise<KindColors>;
  getHistoryState(): Promise<HistoryState>;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;

  // Settings and MCP
  getSettings(): Promise<AppSettingsView>;
  updateSettings(patch: SettingsPatch): Promise<AppSettingsView>;
  getMcpStatus(): Promise<McpStatus>;
  copyMcpConfig(): Promise<string>;

  // Events (main -> renderer)
  onChanged(listener: (event: ChangeEvent) => void): () => void;
  onMcpStatus(listener: (status: McpStatus) => void): () => void;
  onOpenSettings(listener: () => void): () => void;
}

export type InvokeMethod = Exclude<keyof FlowApi, 'onChanged' | 'onMcpStatus' | 'onOpenSettings'>;

export const INVOKE_METHODS = [
  'getContext',
  'listRecent',
  'createProject',
  'createProjectAs',
  'openProjectDialog',
  'openProjectPath',
  'removeRecent',
  'showPicker',
  'getMeta',
  'updateMeta',
  'saveProjectAs',
  'listFlows',
  'getRootFlow',
  'getFlow',
  'getFlowPath',
  'updateFlow',
  'setViewport',
  'setLastFlow',
  'createNode',
  'updateNode',
  'moveNodes',
  'deleteNodes',
  'createEdge',
  'updateEdge',
  'deleteEdges',
  'applyLayout',
  'getLayoutSettings',
  'setLayoutSettings',
  'importFlow',
  'exportFlow',
  'chooseFlowFile',
  'linkSubflow',
  'copyFileAsSubflow',
  'embedLink',
  'attachFile',
  'refreshImports',
  'detachImport',
  'search',
  'getKindColors',
  'setKindColors',
  'getHistoryState',
  'undo',
  'redo',
  'getSettings',
  'updateSettings',
  'getMcpStatus',
  'copyMcpConfig',
] as const satisfies readonly InvokeMethod[];

// Compile-time check that INVOKE_METHODS lists every invoke method.
type Missing = Exclude<InvokeMethod, (typeof INVOKE_METHODS)[number]>;
export const _allMethodsListed: Missing extends never ? true : Missing = true;

export const EVENTS = {
  changed: 'flow:event:changed',
  mcpStatus: 'flow:event:mcp-status',
  openSettings: 'flow:event:open-settings',
} as const;

export const channelFor = (method: InvokeMethod): string => `flow:${method}`;
