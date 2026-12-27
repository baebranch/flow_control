import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import Alert from 'react-bootstrap/Alert';
import { useReactFlow } from '@xyflow/react';
import { DEFAULT_KIND, DEFAULT_TEMPLATE, fieldsForSections, templateSections, type FieldKind, type NodeSections } from '../../../shared/registry';
import { NodeShapeFields } from './node_shape_fields';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';
// The WYSIWYG editor is large (MDXEditor + CodeMirror), so it loads the first time a node modal opens.
const MarkdownEditor = lazy(() => import('./markdown_editor'));

/** A node needs a header or a body (a subflow always has its header), or it would be an empty shape. */
export function hasContentSection(sections: NodeSections): boolean {
  return sections.header || sections.body || sections.subflow;
}

export function NoContentWarning() {
  return (
    <Alert variant="warning" role="alert" data-testid="no-content-warning">
      A node needs a header or a body. Turn on at least one of them to continue.
    </Alert>
  );
}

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

/** Where a new subflow's content comes from: a new flow in this project, a link to another file, or a copy of one. */
export type SubflowSource = 'new' | 'link' | 'copy';

const SOURCE_HELP: Record<SubflowSource, string> = {
  new: 'An empty flow inside this project.',
  link: "The other file's root flow. Changes made inside it are saved to that file.",
  copy: "A copy of the other file's content, saved in this project. The other file is not changed.",
};

function SubflowSourceFields({ source, filePath, onSource, onChoose }: { source: SubflowSource; filePath: string | null; onSource: (s: SubflowSource) => void; onChoose: () => void }) {
  return (
    <Form.Group className="mb-3" controlId="NewNode.subflowSource">
      <Form.Label>Subflow content</Form.Label>
      <div className="d-flex flex-wrap gap-4">
        {(
          [
            ['new', 'New flow'],
            ['link', 'Link to a file'],
            ['copy', 'Copy a file'],
          ] as const
        ).map(([value, label]) => (
          <Form.Check key={value} type="radio" name="NewNode.subflowSource" id={`NewNode.subflowSource.${value}`} label={label} checked={source === value} onChange={() => onSource(value)} />
        ))}
      </div>
      <Form.Text muted className="d-block">{SOURCE_HELP[source]}</Form.Text>
      {source !== 'new' && (
        <div className="d-flex align-items-center gap-2 mt-2">
          <Button variant="outline-secondary" size="sm" onClick={onChoose}>
            Choose file…
          </Button>
          <span className="small text-truncate" data-testid="subflow-file">{filePath ?? 'No file chosen'}</span>
        </div>
      )}
    </Form.Group>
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
  const [source, setSource] = useState<SubflowSource>('new');
  const [filePath, setFilePath] = useState<string | null>(null);

  useEffect(() => {
    if (show) {
      setValues({});
      setSource('new');
      setFilePath(null);
    }
  }, [show]);

  const fromFile = sections.subflow && source !== 'new';
  const needsFile = fromFile && !filePath;

  const fields = fieldsForSections(sections);
  const empty = !hasContentSection(sections);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Forms inside the body editor's popups (e.g. the link dialog) bubble here through the portal; they are not ours.
    if (e.target !== e.currentTarget) return;
    if (!flow || empty) return;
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
      if (fromFile && filePath) {
        // An empty title takes the other file's name.
        const title = typeof data.title === 'string' && data.title.trim() !== '' ? data.title : undefined;
        const body = typeof data.body === 'string' && data.body !== '' ? data.body : undefined;
        const input = { flowId: flow.id, filePath, title, body, x: position.x, y: position.y, parentId: parent?.id ?? null };
        const withShape = { ...input, kind, template };
        await (source === 'link' ? api.linkSubflow(withShape) : api.copyFileAsSubflow(withShape));
      } else {
        await api.createNode({ flowId: flow.id, kind, template, sections, data, x: position.x, y: position.y, parentId: parent?.id ?? null });
      }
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
          {empty && <NoContentWarning />}
          {sections.subflow && (
            <SubflowSourceFields
              source={source}
              filePath={filePath}
              onSource={setSource}
              onChoose={async () => {
                try {
                  const chosen = await api.chooseFlowFile();
                  if (chosen) setFilePath(chosen);
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            />
          )}
          <NodeFields fields={fields} values={values} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} idPrefix="NewNode" />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !flow || empty || needsFile}>
            Create
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
