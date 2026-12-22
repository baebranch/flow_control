import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import { useReactFlow } from '@xyflow/react';
import { NODE_TYPES, getNodeType, type FieldKind } from '../../../shared/registry';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';
// The WYSIWYG editor is large (MDXEditor + CodeMirror), so it loads the first time a node modal opens.
const MarkdownEditor = lazy(() => import('./markdown_editor'));

export function NodeFields({ fields, values, onChange, idPrefix }: { fields: Record<string, FieldKind>; values: Record<string, string>; onChange: (key: string, value: string) => void; idPrefix: string }) {
  return (
    <>
      {Object.entries(fields).map(([field, kind], index) =>
        kind === 'markdown' ? (
          // The WYSIWYG editor isn't a form control, so it is labelled by id rather than by controlId.
          <div className="mb-3" key={field}>
            <Form.Label id={`${idPrefix}.${field}-label`}>{field}</Form.Label>
            <Suspense fallback={<div className="flow-md-editor flow-md-loading">Loading editor…</div>}>
              <MarkdownEditor id={`${idPrefix}.${field}`} labelId={`${idPrefix}.${field}-label`} value={values[field] ?? ''} onChange={(v) => onChange(field, v)} />
            </Suspense>
          </div>
        ) : (
          <Form.Group className="mb-3" controlId={`${idPrefix}.${field}`} key={field}>
            <Form.Label>{field}</Form.Label>
            {kind === 'textarea' ? (
              <Form.Control as="textarea" rows={3} value={values[field] ?? ''} autoFocus={index === 0} onChange={(e) => onChange(field, e.target.value)} />
            ) : (
              <Form.Control type={kind === 'number' ? 'number' : 'text'} value={values[field] ?? ''} autoFocus={index === 0} onChange={(e) => onChange(field, e.target.value)} />
            )}
          </Form.Group>
        ),
      )}
    </>
  );
}

/** Creates a node in the current flow, or a nested node when parentId is set. */
export default function NewNodeModal({ show, onClose, parentId }: { show: boolean; onClose: () => void; parentId: string | null }) {
  const api = useFlowApi();
  const flow = useDesigner((s) => s.path.at(-1) ?? null);
  const parent = useDesigner((s) => (parentId ? s.nodes.find((n) => n.id === parentId) ?? null : null));
  const setError = useDesigner((s) => s.setError);
  const { screenToFlowPosition } = useReactFlow();
  const [type, setType] = useState('card');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (show) setValues({});
  }, [show]);

  const def = getNodeType(type) ?? NODE_TYPES[0];

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Forms inside the body editor's popups (e.g. the link dialog) bubble here through the portal; they are not ours.
    if (e.target !== e.currentTarget) return;
    if (!flow) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const [field, kind] of Object.entries(def.fields)) {
        const raw = values[field] ?? '';
        data[field] = kind === 'number' && raw !== '' ? Number(raw) : raw;
      }
      let position: { x: number; y: number };
      if (parent) {
        position = { x: 20, y: 50 };
      } else {
        const center = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
        position = { x: Math.round(center.x - 90), y: Math.round(center.y - 40) };
      }
      await api.createNode({ flowId: flow.id, type: def.slug, data, x: position.x, y: position.y, parentId: parent?.id ?? null });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal show={show} onHide={onClose} size="lg">
      <Form name="NewNode" onSubmit={(e) => void handleSubmit(e)}>
        <Modal.Header closeButton>
          <Modal.Title>{parent ? 'Create nested node' : 'Create node'}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {parent && <p className="text-muted small">Inside: {String(parent.data.title ?? parent.data.label ?? parent.id)}</p>}
          <Form.Group className="mb-3" controlId="NewNode.type">
            <Form.Label>Node type</Form.Label>
            <Form.Select value={type} onChange={(e) => setType(e.target.value)}>
              {NODE_TYPES.map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name}
                </option>
              ))}
            </Form.Select>
            <Form.Text muted>{def.description}</Form.Text>
          </Form.Group>
          <NodeFields fields={def.fields} values={values} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} idPrefix="NewNode" />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !flow}>
            Create
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
