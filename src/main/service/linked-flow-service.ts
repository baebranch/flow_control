// LinkedFlowService: a FlowService whose nodes can link to other project files.
//
// A linked node shows the root flow of another .flow file as its subflow. Everything inside that flow is read from
// and written to the linked file; everything else stays in this file. Ids from a linked file are prefixed with the
// owner node's id and "::" (for example "owner::node1"), so the two files can use the same ids and a file can be
// linked more than once. Links nest: a linked file is itself a LinkedFlowService, so its own links resolve the same way.
//
// Undo: there is one undo order across this file and its linked files, but each step undoes exactly one file.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Database } from '../db/database';
import { PROJECT_EXTENSION } from '../paths';
import {
  derivedFlowId,
  FlowError,
  FlowService,
  parse,
  SCOPE_SEPARATOR as SEP,
  storedLinkPath,
  type ActivityEntry,
  type ImportRow,
  type InitializeOptions,
  type LinkRow,
} from './flow-service';
import { attachFileSchema, fileSubflowSchema } from '../../shared/schemas';
import type {
  AttachFileInput,
  CreateEdgeInput,
  DetachImportInput,
  CreateNodeInput,
  ExportOptions,
  FileSubflowInput,
  ImportFlowInput,
  LayoutSettingsInput,
  MoveNodesInput,
  UpdateEdgeInput,
  UpdateFlowInput,
  UpdateNodeInput,
} from '../../shared/schemas';
import type {
  Actor,
  ChangeEvent,
  EdgeRecord,
  ExportedEdge,
  ExportedFlow,
  ExportedNode,
  ExportResult,
  FlowContents,
  FlowRecord,
  HistoryState,
  ImportSummary,
  LayoutSettings,
  NodeImport,
  NodeLink,
  NodeRecord,
  RefreshSummary,
  SearchHit,
  Viewport,
} from '../../shared/types';

/** What a service needs from the app to open the files it links to. Implemented by ProjectManager. */
export interface LinkHost {
  /** Opens the project file (or reuses the open one). `owner` is the file that links to it. Throws FlowError if it cannot be used. */
  acquire(filePath: string, owner: string): FlowService;
  /** True if linking `target` from `owner` would make a loop: same file, or `target` already links back to `owner`. */
  wouldCycle(owner: string, target: string): boolean;
  /**
   * Runs fn on a project file without holding it open afterwards (unless something else has it open), so the file
   * can still be moved or replaced. Throws FlowError if it cannot be opened.
   */
  read<T>(filePath: string, fn: (service: FlowService) => T): T;
}

const MAX_TRACKED_STEPS = 500;

const ns = (scope: string, id: string): string => `${scope}${SEP}${id}`;

type FileLink = NonNullable<ExportedNode['link']>;

/** A copy of an exported flow with every id prefixed, so it cannot collide with ids already in the file. */
function remapFlow(flow: ExportedFlow, prefix: string, rebase: (link: FileLink) => FileLink): ExportedFlow {
  const p = (id: string) => `${prefix}.${id}`;
  return {
    ...flow,
    id: p(flow.id),
    nodes: flow.nodes.map((n) => {
      const { link, flow: child, ...rest } = n;
      const out: ExportedNode = { ...rest, id: p(n.id), parentId: n.parentId ? p(n.parentId) : null };
      if (link) out.link = rebase(link);
      else if (child) out.flow = remapFlow(child, prefix, rebase);
      return out;
    }),
    edges: flow.edges.map((e): ExportedEdge => ({ ...e, id: p(e.id), source: p(e.source), target: p(e.target) })),
  };
}

export class LinkedFlowService extends FlowService {
  /** Linked services by owner node id, with the file they were opened from. */
  private readonly opened = new Map<string, { target: string; service: FlowService }>();
  private readonly subscriptions = new Map<FlowService, () => void>();
  private undoStack: FlowService[] = [];
  private redoStack: FlowService[] = [];
  private visiting = false;
  private relaying = false;

  constructor(
    db: Database,
    private readonly host: LinkHost,
  ) {
    super(db);
  }

  static createInitialized(db: Database, host: LinkHost, options: InitializeOptions): LinkedFlowService {
    FlowService.writeInitialData(db, options);
    return new LinkedFlowService(db, host);
  }

  override dispose(): void {
    for (const off of this.subscriptions.values()) off();
    this.subscriptions.clear();
    this.opened.clear();
    super.dispose();
  }

  // ----- resolving ids and files ---------------------------------------------------

  /** Splits an id that belongs to a linked file. Null for ids of this file. */
  private locate(id: unknown): { scope: string; local: string } | null {
    if (typeof id !== 'string' || !id.includes(SEP)) return null;
    let best: string | null = null;
    for (const row of this.db.all<{ id: string }>('SELECT id FROM links')) {
      if (id.startsWith(row.id + SEP) && (best === null || row.id.length > best.length)) best = row.id;
    }
    return best === null ? null : { scope: best, local: id.slice(best.length + SEP.length) };
  }

  /** The service of the file a node links to. Throws a FlowError that says why when the file cannot be used. */
  private backend(scope: string): FlowService {
    const row = this.db.get<LinkRow>('SELECT id, path, absolute_path FROM links WHERE id = ?', scope);
    if (!row) throw new FlowError(`Node ${scope} is not linked to a file.`);
    const target = this.resolveLinkPath(row);
    if (!target) throw new FlowError(`Linked file not found: ${path.resolve(path.dirname(this.db.filePath), row.path)}`);
    const cached = this.opened.get(scope);
    if (cached && cached.target === target) return cached.service;
    const service = this.host.acquire(target, this.db.filePath);
    this.subscribe(service);
    this.opened.set(scope, { target, service });
    return service;
  }

  private scopesOf(service: FlowService): string[] {
    return [...this.opened].filter(([, entry]) => entry.service === service).map(([scope]) => scope);
  }

  private ownerIds(): string[] {
    return this.db.all<{ id: string }>('SELECT id FROM links ORDER BY rowid').map((r) => r.id);
  }

  /** Same-file check: every id must belong to the same file as the others. Returns the ids as that file knows them. */
  private sameScope(ids: string[]): { scope: string | null; locals: string[] } {
    const located = ids.map((id) => this.locate(id));
    const scopes = new Set(located.map((l) => l?.scope ?? null));
    if (scopes.size > 1) throw new FlowError('These items are in different files. Work on one flow at a time.');
    return { scope: [...scopes][0] ?? null, locals: located.map((l, i) => (l ? l.local : ids[i])) };
  }

  private inScope(id: string, scope: string): string {
    const loc = this.locate(id);
    if (!loc || loc.scope !== scope) throw new FlowError(`${id} is not in the same file as the flow it is used in.`);
    return loc.local;
  }

  // ----- mapping records from a linked file ---------------------------------------

  private mapFlow(scope: string, f: FlowRecord): FlowRecord {
    if (f.parentNodeId === null) {
      // The linked file's root flow hangs off the owner node in this file.
      const owner = this.db.get<{ flow_id: string }>('SELECT flow_id FROM nodes WHERE id = ?', scope);
      return { ...f, id: ns(scope, f.id), parentNodeId: scope, parentFlowId: owner?.flow_id ?? null, isRoot: false };
    }
    return {
      ...f,
      id: ns(scope, f.id),
      parentNodeId: ns(scope, f.parentNodeId),
      parentFlowId: f.parentFlowId ? ns(scope, f.parentFlowId) : null,
      isRoot: false,
    };
  }

  private mapNode(scope: string, n: NodeRecord): NodeRecord {
    return {
      ...n,
      id: ns(scope, n.id),
      flowId: ns(scope, n.flowId),
      parentId: n.parentId ? ns(scope, n.parentId) : null,
      data: typeof n.data.flowId === 'string' ? { ...n.data, flowId: ns(scope, n.data.flowId) } : n.data,
      link: n.link ? { ...n.link, flowId: n.link.flowId ? ns(scope, n.link.flowId) : null } : null,
    };
  }

  private mapEdge(scope: string, e: EdgeRecord): EdgeRecord {
    return { ...e, id: ns(scope, e.id), flowId: ns(scope, e.flowId), source: ns(scope, e.source), target: ns(scope, e.target) };
  }

  private mapContents(scope: string, c: FlowContents): FlowContents {
    return { flow: this.mapFlow(scope, c.flow), nodes: c.nodes.map((n) => this.mapNode(scope, n)), edges: c.edges.map((e) => this.mapEdge(scope, e)) };
  }

  private describeLink(row: LinkRow): NodeLink {
    try {
      const root = this.backend(row.id).getRootFlow();
      return { path: row.path, absolutePath: row.absolute_path, flowId: ns(row.id, root.id), error: null };
    } catch (err) {
      return { path: row.path, absolutePath: row.absolute_path, flowId: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Adds link and import information to the nodes of this file that link to or import another file. */
  private decorate(nodes: NodeRecord[]): NodeRecord[] {
    const rows = new Map(this.listLinks().map((r) => [r.id, r]));
    const imports = new Map<string, NodeImport[]>();
    for (const row of this.listImports()) {
      const entry: NodeImport = { id: row.id, path: row.path, absolutePath: row.absolute_path, found: this.resolveLinkPath(row) !== null };
      imports.set(row.node_id, [...(imports.get(row.node_id) ?? []), entry]);
    }
    if (rows.size === 0 && imports.size === 0) return nodes;
    return nodes.map((n) => {
      const row = rows.get(n.id);
      const list = imports.get(n.id);
      if (!row && !list) return n;
      return { ...n, ...(row ? { link: this.describeLink(row) } : {}), ...(list ? { imports: list } : {}) };
    });
  }

  private decorateOne(node: NodeRecord): NodeRecord {
    return this.decorate([node])[0];
  }

  // ----- reads --------------------------------------------------------------------

  /**
   * Runs fn unless this service is already inside it further up the stack. Links that loop (made outside the app,
   * for example by moving files) would otherwise recurse forever; the inner call sees only this file.
   */
  private once<T>(fn: () => T, fallback: () => T): T {
    if (this.visiting) return fallback();
    this.visiting = true;
    try {
      return fn();
    } finally {
      this.visiting = false;
    }
  }

  override listFlows(): FlowRecord[] {
    return this.once(
      () => this.listFlowsAcross(),
      () => super.listFlows(),
    );
  }

  private listFlowsAcross(): FlowRecord[] {
    const flows = super.listFlows();
    for (const owner of this.ownerIds()) {
      try {
        flows.push(...this.backend(owner).listFlows().map((f) => this.mapFlow(owner, f)));
      } catch {
        // A link whose file is missing has no flows to list.
      }
    }
    return flows;
  }

  override getFlowRecord(flowId: string): FlowRecord {
    const loc = this.locate(flowId);
    if (!loc) return super.getFlowRecord(flowId);
    return this.mapFlow(loc.scope, this.backend(loc.scope).getFlowRecord(loc.local));
  }

  override getFlow(flowId: string): FlowContents {
    const loc = this.locate(flowId);
    if (!loc) {
      const contents = super.getFlow(flowId);
      return { ...contents, nodes: this.decorate(contents.nodes) };
    }
    return this.mapContents(loc.scope, this.backend(loc.scope).getFlow(loc.local));
  }

  override getFlowPath(flowId: string): FlowRecord[] {
    const loc = this.locate(flowId);
    if (!loc) return super.getFlowPath(flowId);
    const owner = this.db.get<{ flow_id: string }>('SELECT flow_id FROM nodes WHERE id = ?', loc.scope);
    const head = owner ? super.getFlowPath(owner.flow_id) : [];
    return [...head, ...this.backend(loc.scope).getFlowPath(loc.local).map((f) => this.mapFlow(loc.scope, f))];
  }

  override getNode(nodeId: string): NodeRecord {
    const loc = this.locate(nodeId);
    if (!loc) return this.decorateOne(super.getNode(nodeId));
    return this.mapNode(loc.scope, this.backend(loc.scope).getNode(loc.local));
  }

  override getEdge(edgeId: string): EdgeRecord {
    const loc = this.locate(edgeId);
    if (!loc) return super.getEdge(edgeId);
    return this.mapEdge(loc.scope, this.backend(loc.scope).getEdge(loc.local));
  }

  override search(query: string, limit = 50): SearchHit[] {
    return this.once(
      () => this.searchAcross(query, limit),
      () => super.search(query, limit),
    );
  }

  private searchAcross(query: string, limit: number): SearchHit[] {
    const hits = super.search(query, limit);
    for (const owner of this.ownerIds()) {
      try {
        for (const hit of this.backend(owner).search(query, limit)) hits.push({ ...hit, nodeId: ns(owner, hit.nodeId), flowId: ns(owner, hit.flowId) });
      } catch {
        // skip links that cannot be opened
      }
    }
    return hits.slice(0, limit);
  }

  override getLayoutSettings(flowId?: string): LayoutSettings {
    const loc = this.locate(flowId);
    return loc ? this.backend(loc.scope).getLayoutSettings(loc.local) : super.getLayoutSettings();
  }

  override setLayoutSettings(input: LayoutSettingsInput, flowId?: string): LayoutSettings {
    const loc = this.locate(flowId);
    return loc ? this.backend(loc.scope).setLayoutSettings(input, loc.local) : super.setLayoutSettings(input);
  }

  // ----- writes -------------------------------------------------------------------

  override updateFlow(input: UpdateFlowInput, actor: Actor = 'user'): FlowRecord {
    const loc = this.locate(input?.id);
    if (!loc) return super.updateFlow(input, actor);
    return this.mapFlow(loc.scope, this.backend(loc.scope).updateFlow({ ...input, id: loc.local }, actor));
  }

  override setViewport(flowId: string, viewport: Viewport): void {
    const loc = this.locate(flowId);
    if (!loc) return super.setViewport(flowId, viewport);
    this.backend(loc.scope).setViewport(loc.local, viewport);
  }

  override createNode(input: CreateNodeInput, actor: Actor = 'user'): NodeRecord {
    const loc = this.locate(input?.flowId);
    if (!loc) return this.decorateOne(super.createNode(input, actor));
    const parentId = typeof input.parentId === 'string' ? this.inScope(input.parentId, loc.scope) : input.parentId;
    return this.mapNode(loc.scope, this.backend(loc.scope).createNode({ ...input, flowId: loc.local, parentId }, actor));
  }

  override updateNode(input: UpdateNodeInput, actor: Actor = 'user'): NodeRecord {
    const loc = this.locate(input?.id);
    if (!loc) return this.decorateOne(super.updateNode(input, actor));
    const parentId = typeof input.parentId === 'string' ? this.inScope(input.parentId, loc.scope) : input.parentId;
    return this.mapNode(loc.scope, this.backend(loc.scope).updateNode({ ...input, id: loc.local, parentId }, actor));
  }

  override moveNodes(input: MoveNodesInput, actor: Actor = 'user', op = 'move_nodes'): NodeRecord[] {
    if (!Array.isArray(input)) return super.moveNodes(input, actor, op);
    const { scope, locals } = this.sameScope(input.map((m) => m.id));
    if (scope === null) return super.moveNodes(input, actor, op).map((n) => this.decorateOne(n));
    const moves = input.map((m, i) => ({ ...m, id: locals[i] }));
    return this.backend(scope).moveNodes(moves, actor, op).map((n) => this.mapNode(scope, n));
  }

  override deleteNodes(ids: string[], actor: Actor = 'user'): { nodeIds: string[]; edgeIds: string[]; flowIds: string[] } {
    if (!Array.isArray(ids)) return super.deleteNodes(ids, actor);
    const { scope, locals } = this.sameScope(ids);
    if (scope === null) return super.deleteNodes(ids, actor);
    const result = this.backend(scope).deleteNodes(locals, actor);
    return { nodeIds: result.nodeIds.map((id) => ns(scope, id)), edgeIds: result.edgeIds.map((id) => ns(scope, id)), flowIds: result.flowIds.map((id) => ns(scope, id)) };
  }

  override createEdge(input: CreateEdgeInput, actor: Actor = 'user'): EdgeRecord {
    const loc = this.locate(input?.flowId);
    if (!loc) return super.createEdge(input, actor);
    const edge = { ...input, flowId: loc.local, source: this.inScope(input.source, loc.scope), target: this.inScope(input.target, loc.scope) };
    return this.mapEdge(loc.scope, this.backend(loc.scope).createEdge(edge, actor));
  }

  override updateEdge(input: UpdateEdgeInput, actor: Actor = 'user'): EdgeRecord {
    const loc = this.locate(input?.id);
    if (!loc) return super.updateEdge(input, actor);
    const edge = {
      ...input,
      id: loc.local,
      source: typeof input.source === 'string' ? this.inScope(input.source, loc.scope) : input.source,
      target: typeof input.target === 'string' ? this.inScope(input.target, loc.scope) : input.target,
    };
    return this.mapEdge(loc.scope, this.backend(loc.scope).updateEdge(edge, actor));
  }

  override deleteEdges(ids: string[], actor: Actor = 'user'): string[] {
    if (!Array.isArray(ids)) return super.deleteEdges(ids, actor);
    const { scope, locals } = this.sameScope(ids);
    if (scope === null) return super.deleteEdges(ids, actor);
    return this.backend(scope).deleteEdges(locals, actor).map((id) => ns(scope, id));
  }

  override importFlow(input: ImportFlowInput, actor: Actor = 'user', op = 'import_flow'): ImportSummary {
    const loc = this.locate(input?.flowId);
    if (!loc) return super.importFlow(input, actor, op);
    const summary = this.backend(loc.scope).importFlow({ ...input, flowId: loc.local }, actor, op);
    return { ...summary, flowId: ns(loc.scope, summary.flowId) };
  }

  protected override exportLinked(nodeId: string): ExportedFlow | null {
    try {
      return this.backend(nodeId).exportFlow(undefined, { followLinks: true }).flow;
    } catch {
      return null;
    }
  }

  override exportFlow(flowId?: string, options: ExportOptions = {}): ExportResult {
    const loc = this.locate(flowId);
    // An export is a document of its own: ids stay as the linked file knows them.
    if (loc) return this.backend(loc.scope).exportFlow(loc.local, options);
    return this.once(
      () => super.exportFlow(flowId, options),
      () => super.exportFlow(flowId, { ...options, followLinks: false }),
    );
  }

  // ----- links ---------------------------------------------------------------------

  /** Checks that filePath is a project file that exists. Returns its absolute path. */
  private projectFile(filePath: string): string {
    const abs = path.resolve(filePath);
    if (path.extname(abs).toLowerCase() !== PROJECT_EXTENSION) throw new FlowError(`Only ${PROJECT_EXTENSION} project files can be used here: ${abs}`);
    if (!fs.existsSync(abs)) throw new FlowError(`File not found: ${abs}`);
    return abs;
  }

  protected override validateLink(absolutePath: string): void {
    if (fs.existsSync(absolutePath) && this.host.wouldCycle(this.db.filePath, absolutePath)) {
      throw new FlowError(`Linking ${path.basename(absolutePath)} would make a loop: it is this project or already links back to it.`);
    }
  }

  override linkSubflow(input: FileSubflowInput, actor: Actor = 'user'): NodeRecord {
    const value = parse(fileSubflowSchema, input);
    const loc = this.locate(value.flowId);
    if (loc) {
      const parentId = typeof value.parentId === 'string' ? this.inScope(value.parentId, loc.scope) : value.parentId;
      return this.mapNode(loc.scope, this.backend(loc.scope).linkSubflow({ ...value, flowId: loc.local, parentId }, actor));
    }
    const target = this.projectFile(value.filePath);
    this.validateLink(target);
    const root = this.host.acquire(target, this.db.filePath).getRootFlow();
    const node = this.insertLinkedNode(
      {
        id: value.id,
        flowId: value.flowId,
        parentId: value.parentId,
        x: value.x ?? 0,
        y: value.y ?? 0,
        width: value.width,
        height: value.height,
        kind: value.kind,
        template: value.template,
        sections: { header: true, body: true, subflow: true },
        data: { title: value.title ?? root.name, body: value.body ?? root.description },
      },
      { path: storedLinkPath(this.db.filePath, target), absolutePath: target },
      actor,
    );
    return this.decorateOne(node);
  }

  /** Makes the ids and links of a copied flow belong to this file. */
  private rebaser(): (link: FileLink) => FileLink {
    return (link) => {
      const absolutePath = link.absolutePath ?? path.resolve(path.dirname(this.db.filePath), link.path);
      return { path: storedLinkPath(this.db.filePath, absolutePath), absolutePath };
    };
  }

  override copyFileAsSubflow(input: FileSubflowInput, actor: Actor = 'user'): NodeRecord {
    const value = parse(fileSubflowSchema, input);
    const loc = this.locate(value.flowId);
    if (loc) {
      const parentId = typeof value.parentId === 'string' ? this.inScope(value.parentId, loc.scope) : value.parentId;
      return this.mapNode(loc.scope, this.backend(loc.scope).copyFileAsSubflow({ ...value, flowId: loc.local, parentId }, actor));
    }
    const target = this.projectFile(value.filePath);
    this.validateLink(target);
    const nodeId = value.id ?? randomUUID();
    const source = this.readSource(target, nodeId);
    const node = this.insertImportedNode(
      {
        id: nodeId,
        flowId: value.flowId,
        kind: value.kind,
        template: value.template,
        sections: { header: true, body: true, subflow: true },
        data: { title: value.title ?? source.name, body: value.body ?? source.description },
        x: value.x ?? 0,
        y: value.y ?? 0,
        width: value.width,
        height: value.height,
        parentId: value.parentId,
      },
      { id: source.projectId, path: storedLinkPath(this.db.filePath, target), absolutePath: target },
      source.content,
      actor,
    );
    return this.decorateOne(node);
  }

  /**
   * Reads another file's content for importing into node `nodeId`. Every id is prefixed with
   * "<node id>.<that file's project id>", so two files never clash, and the same file always maps to the same ids.
   */
  private readSource(target: string, nodeId: string): { projectId: string; prefix: string; name: string; description: string; content: ExportedFlow } {
    // Imports only need the file while it is read, so it is not kept open (it can still be replaced or regenerated).
    const { projectId, flow } = this.host.read(target, (service) => ({
      projectId: service.getMeta().id,
      flow: service.exportFlow(undefined, { absolutePaths: true }).flow,
    }));
    const prefix = `${nodeId}.${projectId}`;
    return { projectId, prefix, name: flow.name, description: flow.description, content: remapFlow(flow, prefix, this.rebaser()) };
  }

  override attachFile(input: AttachFileInput, actor: Actor = 'user'): NodeRecord {
    const value = parse(attachFileSchema, input);
    const loc = this.locate(value.nodeId);
    if (loc) return this.mapNode(loc.scope, this.backend(loc.scope).attachFile({ ...value, nodeId: loc.local }, actor));
    this.readNode(value.nodeId); // a clear error before the file is opened
    const target = this.projectFile(value.filePath);
    this.validateLink(target);
    if (value.mode === 'link') {
      const root = this.host.acquire(target, this.db.filePath).getRootFlow();
      const node = this.attachLink(value.nodeId, { link: { path: storedLinkPath(this.db.filePath, target), absolutePath: target } }, root.name, actor);
      return this.decorateOne(node);
    }
    const source = this.readSource(target, value.nodeId);
    const node = this.applyImport(value.nodeId, { id: source.prefix, path: storedLinkPath(this.db.filePath, target), absolutePath: target }, source.content, source.name, actor);
    return this.decorateOne(node);
  }

  override detachImport(input: DetachImportInput, actor: Actor = 'user'): NodeRecord {
    const loc = this.locate(input?.nodeId);
    if (loc) return this.mapNode(loc.scope, this.backend(loc.scope).detachImport({ ...input, nodeId: loc.local }, actor));
    return this.decorateOne(super.detachImport(input, actor));
  }

  /**
   * Re-reads every file imported into this project and syncs its copy, removals included: the file is the source.
   * Files imported into linked files are refreshed too. A file that cannot be read keeps its copy as it was.
   */
  override refreshImports(actor: Actor = 'user'): RefreshSummary {
    return this.once(
      () => this.refreshAcross(actor),
      () => ({ refreshed: 0, errors: [] }),
    );
  }

  private refreshAcross(actor: Actor): RefreshSummary {
    const summary: RefreshSummary = { refreshed: 0, errors: [] };
    const updates: { row: ImportRow; content: ExportedFlow }[] = [];
    for (const row of this.listImports()) {
      const target = this.resolveLinkPath(row);
      if (!target) {
        summary.errors.push({ nodeId: row.node_id, path: row.path, error: `File not found: ${path.resolve(path.dirname(this.db.filePath), row.path)}` });
        continue;
      }
      try {
        const source = this.readSource(target, row.node_id);
        // A file can be replaced by another project; its rows would get other ids. Keep the import as it was then.
        if (source.prefix !== row.id) throw new FlowError(`${path.basename(target)} is now a different project. Import it again to use it.`);
        updates.push({ row: { ...row, path: storedLinkPath(this.db.filePath, target), absolute_path: target }, content: source.content });
        summary.refreshed++;
      } catch (err) {
        summary.errors.push({ nodeId: row.node_id, path: row.path, error: err instanceof Error ? err.message : String(err) });
      }
    }
    this.applyRefresh(updates, actor);
    // Linked files may hold imports of their own.
    for (const owner of this.ownerIds()) {
      try {
        const inner = this.backend(owner).refreshImports(actor);
        summary.refreshed += inner.refreshed;
        summary.errors.push(...inner.errors.map((e) => ({ ...e, nodeId: ns(owner, e.nodeId) })));
      } catch {
        // a missing linked file already shows as a broken link
      }
    }
    return summary;
  }

  override embedLink(nodeId: string, actor: Actor = 'user'): NodeRecord {
    const loc = this.locate(nodeId);
    if (loc) return this.mapNode(loc.scope, this.backend(loc.scope).embedLink(loc.local, actor));
    if (!this.listLinks().some((l) => l.id === nodeId)) throw new FlowError(`Node ${nodeId} is not linked to a file.`);
    const content = this.backend(nodeId).exportFlow(undefined, { absolutePaths: true }).flow;
    const copy = { ...remapFlow(content, nodeId, this.rebaser()), id: derivedFlowId(nodeId) };
    const node = this.replaceLinkWithFlow(nodeId, copy, actor);
    this.opened.delete(nodeId);
    return this.decorateOne(node);
  }

  // ----- one undo order across files -------------------------------------------------

  private subscribe(service: FlowService): void {
    if (this.subscriptions.has(service)) return;
    this.subscriptions.set(
      service,
      service.onChange((event) => this.relay(service, event)),
    );
  }

  /** Passes a change in a linked file on as a change of this project, with the ids this project uses. */
  private relay(service: FlowService, event: ChangeEvent): void {
    // A change that comes back around a loop of links has already been passed on.
    if (this.relaying) return;
    const scopes = this.scopesOf(service);
    if (scopes.length === 0) return;
    this.relaying = true;
    try {
      this.relayScoped(service, event, scopes);
    } finally {
      this.relaying = false;
    }
  }

  private relayScoped(service: FlowService, event: ChangeEvent, scopes: string[]): void {
    if (event.op !== 'undo' && event.op !== 'redo') this.track(service);
    const prefixed = (ids: string[]) => scopes.flatMap((scope) => ids.map((id) => ns(scope, id)));
    this.publish({
      projectId: this.getMeta().id,
      actor: event.actor,
      op: event.op,
      flowIds: prefixed(event.flowIds),
      nodeIds: prefixed(event.nodeIds),
      edgeIds: prefixed(event.edgeIds),
      history: this.getHistoryState(),
    });
  }

  private track(service: FlowService): void {
    this.undoStack.push(service);
    if (this.undoStack.length > MAX_TRACKED_STEPS) this.undoStack.shift();
    this.redoStack = [];
  }

  protected override noteChange(change: Omit<ChangeEvent, 'projectId' | 'history'>): void {
    if (change.op !== 'undo' && change.op !== 'redo') this.track(this);
  }

  /** The file whose latest step the next undo (or redo) will act on. */
  private nextFile(stack: FlowService[], field: 'canUndo' | 'canRedo', own: HistoryState): FlowService {
    for (let i = stack.length - 1; i >= 0; i--) {
      const service = stack[i];
      if ((service === this ? own : service.getHistoryState())[field]) return service;
    }
    return this;
  }

  private fileLabel(service: FlowService, label: string | null): string | null {
    if (!label || service === this) return label;
    const scope = this.scopesOf(service)[0];
    const target = scope ? this.opened.get(scope)?.target : undefined;
    return target ? `${label} in ${path.basename(target, PROJECT_EXTENSION)}` : label;
  }

  override getHistoryState(): HistoryState {
    return this.once(
      () => this.historyAcross(),
      () => super.getHistoryState(),
    );
  }

  private historyAcross(): HistoryState {
    const own = super.getHistoryState();
    const undoFile = this.nextFile(this.undoStack, 'canUndo', own);
    const redoFile = this.nextFile(this.redoStack, 'canRedo', own);
    const undo = undoFile === this ? own : undoFile.getHistoryState();
    const redo = redoFile === this ? own : redoFile.getHistoryState();
    return { canUndo: undo.canUndo, undoLabel: this.fileLabel(undoFile, undo.undoLabel), canRedo: redo.canRedo, redoLabel: this.fileLabel(redoFile, redo.redoLabel) };
  }

  override undo(actor: Actor = 'user'): ActivityEntry | null {
    return this.stepAcross('undo', actor);
  }

  override redo(actor: Actor = 'user'): ActivityEntry | null {
    return this.stepAcross('redo', actor);
  }

  /** Undoes (or redoes) the latest step of one file: the one edited last. A step never spans two files. */
  private stepAcross(direction: 'undo' | 'redo', actor: Actor): ActivityEntry | null {
    const from = direction === 'undo' ? this.undoStack : this.redoStack;
    const to = direction === 'undo' ? this.redoStack : this.undoStack;
    const run = (service: FlowService): ActivityEntry | null => {
      if (service === this) return direction === 'undo' ? super.undo(actor) : super.redo(actor);
      return direction === 'undo' ? service.undo(actor) : service.redo(actor);
    };
    const attempt = (service: FlowService): ActivityEntry | null => {
      // Move the step first so the history in the change event already points at the next one.
      to.push(service);
      const entry = run(service);
      if (!entry) to.pop();
      return entry;
    };
    while (from.length > 0) {
      const service = from.pop()!;
      const entry = attempt(service);
      if (entry) {
        const scopes = service === this ? [] : this.scopesOf(service);
        return scopes.length ? { ...entry, flowIds: scopes.flatMap((s) => entry.flowIds.map((id) => ns(s, id))) } : entry;
      }
    }
    // Nothing tracked this session (for example right after opening): fall back to this file's own log.
    return attempt(this);
  }
}
