import {
  Panel,
  MiniMap,
  Controls,
  Position,
  ReactFlow,
  Background,
  NodeToolbar,
  useReactFlow,
  ControlButton,
  type Connection,
  type NodeTypes,
} from "@xyflow/react";
import { Alert, Breadcrumb, Form } from "react-bootstrap";
import "@xyflow/react/style.css";
import "bootstrap-icons/font/bootstrap-icons.css";
import { useCallback, useEffect, useRef, useState } from "react";

import "./designer.css";
import NewNodeModal from "./new_modal";
import EditNodeModal from "./edit_modal";
import { DetailsIcon } from "./icons";
import Input from "../custom/input";
import CardNode from "../custom/card";
import Source from "../custom/source";
import Output from "../custom/output";
import Default from "../custom/default";
import SubFlowNode from "../custom/subflow";
import SettingsModal from "../settings/settings_modal";
import { EDGE_DIRECTIONS, EDGE_TYPES, getNodeType, isEdgeDirection, type EdgeDirection } from "../../../shared/registry";
import { useDesigner, useDesignerStore, useFlowApi } from "./store";
import { edgeDirection, type FlowEdge, type FlowNode } from "./convert";

/** Swapping the arrow is the fix when a drag connected the ends the wrong way round (card handles overlap). */
const REVERSED: Record<EdgeDirection, EdgeDirection> = { none: 'none', forward: 'backward', backward: 'forward', both: 'both' };
import { errorMessage } from "../api";

const nodeTypes: NodeTypes = {
  source: Source, card: CardNode, output: Output, input: Input, default: Default, subflow: SubFlowNode,
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return true;
  // Inside an open dialog (e.g. on the body editor's toolbar), Ctrl+Z belongs to the dialog, never to the flow behind it.
  return target.closest('.modal, [role="dialog"]') !== null;
}

function EdgeEditor({ edge }: { edge: FlowEdge }) {
  const api = useFlowApi();
  const setError = useDesigner((s) => s.setError);
  const [label, setLabel] = useState(String(edge.label ?? ''));
  useEffect(() => setLabel(String(edge.label ?? '')), [edge.id, edge.label]);

  const direction = edgeDirection(edge);

  const save = (patch: { label?: string | null; type?: string; direction?: EdgeDirection }) =>
    void api.updateEdge({ id: edge.id, ...patch }).catch((err) => setError(errorMessage(err)));

  return (
    <div className="edge-editor">
      <Form.Group className="mb-2" controlId="edge-type">
        <Form.Label>Edge type</Form.Label>
        <Form.Select value={edge.type ?? 'default'} onChange={(e) => save({ type: e.target.value })}>
          {EDGE_TYPES.map((t) => <option key={t.slug} value={t.slug}>{t.name}</option>)}
        </Form.Select>
      </Form.Group>
      <Form.Group className="mb-2" controlId="edge-direction">
        <Form.Label>Arrows</Form.Label>
        <div className="edge-direction-row">
          <Form.Select value={direction} onChange={(e) => isEdgeDirection(e.target.value) && save({ direction: e.target.value })}>
            {EDGE_DIRECTIONS.map((d) => <option key={d.slug} value={d.slug}>{d.name}</option>)}
          </Form.Select>
          <button
            type="button"
            className="island-btn icon filled"
            title="Reverse arrow"
            aria-label="Reverse arrow"
            disabled={direction === 'none' || direction === 'both'}
            onClick={() => save({ direction: REVERSED[direction] })}
          >
            <i className="bi bi-arrow-left-right" aria-hidden="true"></i>
          </button>
        </div>
      </Form.Group>
      <Form.Group className="mb-2" controlId="edge-label">
        <Form.Label>Label</Form.Label>
        <Form.Control
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => { if (label !== String(edge.label ?? '')) save({ label: label || null }); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </Form.Group>
    </div>
  );
}

export default function Designer() {
  const api = useFlowApi();
  const store = useDesignerStore();
  const project = useDesigner((s) => s.project);
  const path = useDesigner((s) => s.path);
  const nodes = useDesigner((s) => s.nodes);
  const edges = useDesigner((s) => s.edges);
  const history = useDesigner((s) => s.history);
  const error = useDesigner((s) => s.error);
  const flowVersion = useDesigner((s) => s.flowVersion);
  const visited = useDesigner((s) => s.visited);
  const newEdgeType = useDesigner((s) => s.newEdgeType);
  const newEdgeDirection = useDesigner((s) => s.newEdgeDirection);
  const { deleteElements, setViewport, fitView } = useReactFlow();
  const reconnectOk = useRef(true);
  const connectStartType = useRef<'source' | 'target' | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [newParentId, setNewParentId] = useState<string | null>(null);
  const [editNodeId, setEditNodeId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);

  const flow = path.at(-1) ?? null;
  const selectedNodes = nodes.filter((n) => n.selected);
  const selectedEdges = edges.filter((e) => e.selected);
  const selectedNode = selectedNodes.length === 1 ? selectedNodes[0] : null;
  const selectedEdge = selectedEdges.length === 1 && selectedNodes.length === 0 ? selectedEdges[0] : null;

  // Restore the saved viewport whenever a different flow is shown.
  useEffect(() => {
    if (!flow) return;
    if (flow.viewport) void setViewport(flow.viewport);
    else setTimeout(() => void fitView({ padding: 40, maxZoom: 1 }), 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowVersion]);

  useEffect(() => {
    if (project) document.title = `${flow && !flow.isRoot ? `${flow.name} · ` : ''}${project.name} – Flow Control`;
  }, [project, flow]);

  useEffect(() => api.onChanged((event) => void store.getState().handleChange(event)), [api, store]);
  useEffect(() => api.onOpenSettings(() => setShowSettings(true)), [api]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || isEditableTarget(e.target)) return;
      // Bootstrap marks the body while any modal is open.
      if (document.body.classList.contains('modal-open')) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        void store.getState().undo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        void store.getState().redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);

  const onConnect = useCallback((connection: Connection) => {
    const current = store.getState().currentFlow();
    if (!current) return;
    // Cards have a source and a target handle at the same spot. A drag that starts on a target handle is
    // stored the other way round (source = the node dropped on), so flip the arrow to point where the user dragged.
    const chosen = store.getState().newEdgeDirection;
    const direction = connectStartType.current === 'target' ? REVERSED[chosen] : chosen;
    void api.createEdge({
      flowId: current.id,
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle ?? null,
      targetHandle: connection.targetHandle ?? null,
      type: store.getState().newEdgeType,
      direction,
    }).catch((err) => store.getState().setError(errorMessage(err)));
  }, [api, store]);

  const onReconnect = useCallback((oldEdge: FlowEdge, connection: Connection) => {
    reconnectOk.current = true;
    void api.updateEdge({
      id: oldEdge.id,
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle ?? null,
      targetHandle: connection.targetHandle ?? null,
    }).catch((err) => store.getState().setError(errorMessage(err)));
  }, [api, store]);

  const onDelete = useCallback(({ nodes: n, edges: e }: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
    void store.getState().deleteElements(n.map((x) => x.id), e.map((x) => x.id));
  }, [store]);

  const crumbs = path;

  return (
    <div className="react-flow-parent">
      <ReactFlow<FlowNode, FlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={(changes) => store.getState().applyNodeChanges(changes)}
        onEdgesChange={(changes) => store.getState().applyEdgeChanges(changes)}
        onNodeDragStop={(_event, _node, dragged) => void store.getState().persistDrag(dragged)}
        onConnectStart={(_event, params) => { connectStartType.current = params.handleType; }}
        onConnect={onConnect}
        onReconnectStart={() => { reconnectOk.current = false; }}
        onReconnect={onReconnect}
        onReconnectEnd={(_event, edge) => {
          // Dropping an edge end on empty canvas deletes the edge.
          if (!reconnectOk.current) void store.getState().deleteElements([], [edge.id]);
          reconnectOk.current = true;
        }}
        onDelete={onDelete}
        onEdgeDoubleClick={() => {
          // The click already selected the edge; open the panel and jump to its label.
          setPanelOpen(true);
          setTimeout(() => document.getElementById('edge-label')?.focus(), 50);
        }}
        onMoveEnd={(_event, viewport) => store.getState().persistViewport(viewport)}
        deleteKeyCode={['Delete', 'Backspace']}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        minZoom={0.1}
        defaultMarkerColor={null}
      >
        <Background />

        {showNew && <NewNodeModal show={showNew} parentId={newParentId} onClose={() => { setShowNew(false); setNewParentId(null); }} />}
        {editNodeId && <EditNodeModal nodeId={editNodeId} onClose={() => setEditNodeId(null)} />}
        <SettingsModal show={showSettings} onClose={() => setShowSettings(false)} />

        <NodeToolbar nodeId={selectedNode?.id} isVisible={!!selectedNode} position={Position.Top} offset={10} align="start">
          <div className="island" role="toolbar" aria-label="Node actions">
            <button type="button" className="island-btn" onClick={() => selectedNode && setEditNodeId(selectedNode.id)}>
              <i className="bi bi-pencil" aria-hidden="true"></i> Edit
            </button>
            <button type="button" className="island-btn" onClick={() => selectedNode && void deleteElements({ nodes: [{ id: selectedNode.id }] })}>
              <i className="bi bi-trash" aria-hidden="true"></i> Delete
            </button>
            <button type="button" className="island-btn" onClick={() => { if (selectedNode) { setNewParentId(selectedNode.id); setShowNew(true); } }}>
              <i className="bi bi-node-plus" aria-hidden="true"></i> Nested node
            </button>
          </div>
        </NodeToolbar>

        {error && (
          <Panel position="top-center">
            <Alert variant="danger" dismissible onClose={() => store.getState().setError(null)} className="py-2" data-testid="designer-error">
              {error}
            </Alert>
          </Panel>
        )}

        <Panel position="top-right">
          <div className="island island-panel">
            <button
              type="button"
              className="island-btn island-panel-header"
              aria-expanded={panelOpen}
              aria-label="Details panel"
              title={panelOpen ? 'Collapse details' : 'Expand details'}
              onClick={() => setPanelOpen((v) => !v)}
            >
              <DetailsIcon className="grip" />
              <i className="bi bi-chevron-up chevron" aria-hidden="true"></i>
            </button>
            <div className={`island-panel-collapse${panelOpen ? ' open' : ''}`}>
              <div className="island-panel-collapse-inner">
              <div className="island-panel-body">
                {selectedEdge ? (
                  <div>
                    <p className="panel-muted">Edge {selectedEdge.id.slice(0, 8)}</p>
                    <EdgeEditor edge={selectedEdge} />
                    <button type="button" className="island-btn filled danger" onClick={() => void deleteElements({ edges: [{ id: selectedEdge.id }] })}>
                      <i className="bi bi-trash" aria-hidden="true"></i> Delete edge
                    </button>
                  </div>
                ) : selectedNode ? (
                  <div>
                    <p className="panel-muted">Node {selectedNode.id.slice(0, 8)}</p>
                    <p>Type: {getNodeType(selectedNode.type ?? '')?.name ?? selectedNode.type}</p>
                    <button type="button" className="island-btn filled danger" onClick={() => void deleteElements({ nodes: [{ id: selectedNode.id }] })}>
                      <i className="bi bi-trash" aria-hidden="true"></i> Delete node
                    </button>
                  </div>
                ) : selectedNodes.length + selectedEdges.length > 1 ? (
                  <p>{selectedNodes.length} nodes, {selectedEdges.length} edges selected</p>
                ) : (
                  <p className="panel-muted">Nothing selected</p>
                )}
                <hr />
                <Form.Group controlId="new-edge-type">
                  <Form.Label>New edges</Form.Label>
                  <Form.Select value={newEdgeType} onChange={(e) => store.getState().setNewEdgeType(e.target.value)}>
                    {EDGE_TYPES.map((t) => <option key={t.slug} value={t.slug}>{t.name}</option>)}
                  </Form.Select>
                </Form.Group>
                <Form.Group controlId="new-edge-direction">
                  <Form.Label>New edge arrows</Form.Label>
                  <Form.Select value={newEdgeDirection} onChange={(e) => isEdgeDirection(e.target.value) && store.getState().setNewEdgeDirection(e.target.value)}>
                    {EDGE_DIRECTIONS.map((d) => <option key={d.slug} value={d.slug}>{d.name}</option>)}
                  </Form.Select>
                </Form.Group>
                <button type="button" className="island-btn filled" disabled={!flow || nodes.length === 0} onClick={() => flow && void api.applyLayout(flow.id).catch((err) => store.getState().setError(errorMessage(err)))}>
                  <i className="bi bi-diagram-3" aria-hidden="true"></i> Auto layout
                </button>
              </div>
              </div>
            </div>
          </div>
        </Panel>

        <Panel position="top-left">
          <div className="designer-toolbar" role="toolbar" aria-label="Project toolbar">
            <div className="island">
              <button type="button" className="island-btn icon" onClick={() => void api.showPicker()} title="Projects" aria-label="Projects">
                <i className="bi bi-grid"></i>
              </button>
              <button type="button" className="island-btn icon" onClick={() => void api.saveProjectAs().catch((err) => store.getState().setError(errorMessage(err)))} title="Save as…" aria-label="Save as…">
                <i className="bi bi-save"></i>
              </button>
              <button type="button" className="island-btn icon" onClick={() => setShowSettings(true)} title="Settings" aria-label="Settings">
                <i className="bi bi-gear"></i>
              </button>
            </div>

            <div className="island">
              <button type="button" className="island-btn icon" onClick={() => void store.getState().back()} disabled={visited.length === 0 && path.length < 2} title="Back" aria-label="Back">
                <i className="bi bi-arrow-left"></i>
              </button>
              <button type="button" className="island-btn icon" onClick={() => void store.getState().reload()} title="Refresh" aria-label="Refresh">
                <i className="bi bi-arrow-clockwise"></i>
              </button>
            </div>

            <div className="island">
              <Breadcrumb>
                {crumbs.map((f, index) => (
                  <Breadcrumb.Item
                    key={f.id}
                    href="#"
                    active={index === crumbs.length - 1}
                    onClick={(e) => {
                      e.preventDefault();
                      void store.getState().openFlow(f.id);
                    }}
                  >
                    {f.name}
                  </Breadcrumb.Item>
                ))}
              </Breadcrumb>
            </div>
          </div>
        </Panel>

        <Controls>
          <ControlButton onClick={() => { setNewParentId(null); setShowNew(true); }} title="New Node" aria-label="New Node" className="n-node">
            <i className="bi bi-card-heading"></i>
          </ControlButton>
          <ControlButton onClick={() => void store.getState().undo()} disabled={!history.canUndo} title={history.undoLabel ? `Undo ${history.undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'} aria-label="Undo" className="n-undo">
            <i className="bi bi-arrow-counterclockwise"></i>
          </ControlButton>
          <ControlButton onClick={() => void store.getState().redo()} disabled={!history.canRedo} title={history.redoLabel ? `Redo ${history.redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)'} aria-label="Redo" className="n-redo">
            <i className="bi bi-arrow-clockwise"></i>
          </ControlButton>
        </Controls>

        {/* Colours come from the island palette in designer.css. */}
        <MiniMap pannable={true} />
      </ReactFlow>
    </div>
  );
}
