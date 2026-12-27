import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import { useReactFlow } from '@xyflow/react';
import { DEFAULT_KIND, DEFAULT_TEMPLATE, fieldsForSections, templateSections, type FieldKind, type NodeSections } from '../../../shared/registry';
import { NodeShapeFields } from './node_shape_fields';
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
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [sections, setSections] = useState<NodeSections>(templateSections(DEFAULT_TEMPLATE));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (show) setValues({});
  }, [show]);

  const fields = fieldsForSections(sections);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Forms inside the body editor's popups (e.g. the link dialog) bubble here through the portal; they are not ours.
    if (e.target !== e.currentTarget) return;
    if (!flow) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const [field, fieldKind] of Object.entries(fields)) {
        const raw = values[field] ?? '';
        data[field] = fieldKind === 'number' && raw !== '' ? Number(raw) : raw;
      }
      let position: { x: number; y: number };
      if (parent) {
        position = { x: 20, y: 50 };
      } else {
        const center = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
        position = { x: Math.round(center.x - 90), y: Math.round(center.y - 40) };
      }
      await api.createNode({ flowId: flow.id, kind, template, sections, data, x: position.x, y: position.y, parentId: parent?.id ?? null });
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
          {parent && <p className="text-muted small">Inside: {String(parent.data.fields.title ?? parent.id)}</p>}
          <NodeShapeFields
            idPrefix="NewNode"
            kind={kind}
            template={template}
            sections={sections}
            onKind={setKind}
            // A template brings its own sections; they can be changed afterwards.
            onTemplate={(t) => {
              setTemplate(t);
              setSections(templateSections(t));
            }}
            onSection={(name, on) => setSections((prev) => ({ ...prev, [name]: on, ...(name === 'subflow' && on ? { header: true } : {}) }))}
          />
          <NodeFields fields={fields} values={values} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} idPrefix="NewNode" />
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
