import { useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import Alert from 'react-bootstrap/Alert';
import { DEFAULT_KIND, DEFAULT_TEMPLATE, fieldsForSections, templateSections, type FieldKind, type NodeSections } from '../../../shared/registry';
import { NodeFields, NoContentWarning, hasContentSection } from './new_modal';
import { NodeShapeFields } from './node_shape_fields';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';

/** Edits a node's kind, template, sections and the fields those sections show. */
export default function EditNodeModal({ nodeId, onClose }: { nodeId: string | null; onClose: () => void }) {
  const api = useFlowApi();
  const node = useDesigner((s) => (nodeId ? s.nodes.find((n) => n.id === nodeId) ?? null : null));
  const setError = useDesigner((s) => s.setError);
  const [kind, setKind] = useState(DEFAULT_KIND);
  const [template, setTemplate] = useState(DEFAULT_TEMPLATE);
  const [sections, setSections] = useState<NodeSections>(templateSections(DEFAULT_TEMPLATE));
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!node) return;
    setKind(node.data.kind);
    setTemplate(node.data.template);
    setSections(node.data.sections);
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(node.data.fields)) {
      if (key !== 'flowId' && (typeof value === 'string' || typeof value === 'number')) next[key] = String(value);
    }
    setValues(next);
    // Only reset the form when a different node is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  if (!node) return null;
  const link = node.data.link;
  const removingSubflow = node.data.sections.subflow && !sections.subflow;

  async function embed() {
    if (!node) return;
    setBusy(true);
    try {
      await api.embedLink(node.id);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  // The fields of the visible sections, plus any other text fields already on the node.
  const fields: Record<string, FieldKind> = fieldsForSections(sections);
  for (const key of Object.keys(values)) if (!(key in fields) && key !== 'title' && key !== 'body') fields[key] = 'text';
  const empty = !hasContentSection(sections);
  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Forms inside the body editor's popups (e.g. the link dialog) bubble here through the portal; they are not ours.
    if (e.target !== e.currentTarget) return;
    if (!node || empty) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const [field, fieldKind] of Object.entries(fields)) {
        const raw = values[field] ?? '';
        data[field] = fieldKind === 'number' && raw !== '' ? Number(raw) : raw;
      }
      // Hidden sections are not sent, so their content stays on the node.
      await api.updateNode({ id: node.id, kind, template, sections, data });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal show onHide={onClose} size="lg">
      <Form name="EditNode" onSubmit={(e) => void handleSubmit(e)}>
        <Modal.Header closeButton>
          <Modal.Title>Edit node</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <NodeShapeFields
            idPrefix="EditNode"
            kind={kind}
            template={template}
            sections={sections}
            onKind={setKind}
            // Changing the template only changes the styling; the sections stay as they are.
            onTemplate={setTemplate}
            onSection={(name, on) => setSections((prev) => ({ ...prev, [name]: on, ...(name === 'subflow' && on ? { header: true } : {}) }))}
          />
          {sections.subflow && !link && <Form.Text muted className="d-block mb-3">The title is also the child flow&apos;s name.</Form.Text>}
          {link && sections.subflow && (
            <Alert variant={link.error ? 'warning' : 'light'} data-testid="subflow-link-info" className="d-flex align-items-center gap-2">
              <div className="flex-grow-1 small text-break">
                {link.error ? <>The linked file cannot be opened: {link.error}</> : <>The subflow is the file <strong>{link.path}</strong>. Changes made inside it are saved to that file.</>}
              </div>
              {!link.error && (
                <Button variant="outline-secondary" size="sm" disabled={busy} onClick={() => void embed()}>
                  Copy into this project
                </Button>
              )}
            </Alert>
          )}
          {removingSubflow && (
            <Alert variant="warning" data-testid="subflow-removal-warning">
              {link
                ? 'Turning off the subflow removes the link. The linked file is not changed. You can undo this afterwards.'
                : 'Turning off the subflow deletes its child flow and everything in it. You can undo this afterwards.'}
            </Alert>
          )}
          {empty && <NoContentWarning />}
          <NodeFields fields={fields} values={values} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} idPrefix="EditNode" />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" type="submit" disabled={busy || empty}>
            Update
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
