import { useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import Alert from 'react-bootstrap/Alert';
import { DEFAULT_KIND, DEFAULT_TEMPLATE, fieldsForSections, templateSections, type FieldKind, type NodeSections } from '../../../shared/registry';
import { NodeFields, NoContentWarning, hasContentSection } from './new_modal';
import { NodeShapeFields } from './node_shape_fields';
import { SubflowFileFields, type SubflowFileAction, type SubflowFileOption } from './subflow_file_fields';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';
import { IMPORT_HELP, IMPORT_REFRESH } from './subflow_text';

/** File choices for a node that is getting its subflow now. */
const NEW_SUBFLOW: SubflowFileOption[] = [
  { value: 'none', label: 'New flow', help: 'An empty flow inside this project.' },
  { value: 'link', label: 'Link to a file', help: "The other file's root flow. Changes made inside it are saved to that file." },
  { value: 'copy', label: 'Import a file', help: IMPORT_HELP },
];

/** File choices for a node that has a subflow in this project. */
const LOCAL_SUBFLOW: SubflowFileOption[] = [
  { value: 'none', label: 'Keep as it is', help: 'The subflow stays in this project.' },
  {
    value: 'copy',
    label: 'Import a file',
    help: `Adds the other file's content to this subflow, next to what is there. ${IMPORT_REFRESH}`,
  },
  { value: 'link', label: 'Link to a file instead', help: "Replaces this subflow with the other file's root flow. Changes made inside it are then saved to that file." },
];

/** File choices for a node whose subflow is another file. */
const LINKED_SUBFLOW: SubflowFileOption[] = [
  { value: 'none', label: 'Keep the link', help: 'The subflow stays the linked file.' },
  { value: 'link', label: 'Link a different file', help: 'The subflow becomes the root flow of the file you choose. Neither file is changed.' },
];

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
  const [fileAction, setFileAction] = useState<SubflowFileAction>('none');
  const [filePath, setFilePath] = useState<string | null>(null);

  useEffect(() => {
    if (!node) return;
    setFileAction('none');
    setFilePath(null);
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
  const hadSubflow = node.data.sections.subflow;
  const fileOptions = !hadSubflow ? NEW_SUBFLOW : link ? LINKED_SUBFLOW : LOCAL_SUBFLOW;
  const useFile = sections.subflow && fileAction !== 'none';
  const needsFile = useFile && !filePath;
  const replacingLocal = useFile && hadSubflow && !link && fileAction === 'link';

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

  async function detach(importId: string, removeContent: boolean) {
    if (!node) return;
    setBusy(true);
    try {
      await api.detachImport({ nodeId: node.id, importId, removeContent });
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
      if (useFile && filePath) {
        // The file sets the subflow, so the update must not create an empty child flow first.
        await api.updateNode({ id: node.id, kind, template, sections: { ...sections, subflow: hadSubflow }, data });
        await api.attachFile({ nodeId: node.id, filePath, mode: fileAction === 'link' ? 'link' : 'copy' });
      } else {
        await api.updateNode({ id: node.id, kind, template, sections, data });
      }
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
          {sections.subflow && node.data.imports.length > 0 && (
            <div className="mb-3" data-testid="subflow-imports">
              <div className="form-label">Imported files</div>
              {node.data.imports.map((imp) => (
                <div key={imp.id} className="d-flex align-items-center gap-2 mb-1">
                  <i className={`bi ${imp.found ? 'bi-file-earmark-arrow-down' : 'bi-exclamation-triangle text-warning'}`} aria-hidden="true"></i>
                  <span className="small text-truncate flex-grow-1" title={imp.absolutePath}>
                    {imp.path}
                    {!imp.found && ' (not found; the copy is kept as it was)'}
                  </span>
                  <Button variant="outline-secondary" size="sm" disabled={busy} onClick={() => void detach(imp.id, false)} title="Keep the copied nodes, but stop refreshing them from the file">
                    Stop refreshing
                  </Button>
                  <Button variant="outline-danger" size="sm" disabled={busy} onClick={() => void detach(imp.id, true)} title="Delete the nodes this file copied in">
                    Remove
                  </Button>
                </div>
              ))}
              <Form.Text muted>Refreshed from the files when the project opens and when you press Refresh.</Form.Text>
            </div>
          )}
          {sections.subflow && (
            <SubflowFileFields idPrefix="EditNode" options={fileOptions} action={fileAction} filePath={filePath} onAction={setFileAction} onFile={setFilePath} />
          )}
          {replacingLocal && (
            <Alert variant="warning" data-testid="subflow-replace-warning">
              Linking a file deletes this subflow&apos;s current content from the project. You can undo this afterwards.
            </Alert>
          )}
          {removingSubflow && (
            <Alert variant="warning" data-testid="subflow-removal-warning">
              {link
                ? 'Turning off the subflow removes the link. The linked file is not changed. You can undo this afterwards.'
                : node.data.imports.length > 0
                ? 'Turning off the subflow deletes its child flow, everything in it and its imports. The imported files are not changed. You can undo this afterwards.'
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
          <Button variant="primary" type="submit" disabled={busy || empty || needsFile}>
            Update
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
