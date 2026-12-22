import { useEffect, useState, type FormEvent } from 'react';
import Form from 'react-bootstrap/Form';
import Modal from 'react-bootstrap/Modal';
import Button from 'react-bootstrap/Button';
import { NODE_TYPES, getNodeType, type FieldKind } from '../../../shared/registry';
import { NodeFields } from './new_modal';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';

/** Edits a node's fields and (except for subflows) its type. */
export default function EditNodeModal({ nodeId, onClose }: { nodeId: string | null; onClose: () => void }) {
  const api = useFlowApi();
  const node = useDesigner((s) => (nodeId ? s.nodes.find((n) => n.id === nodeId) ?? null : null));
  const setError = useDesigner((s) => s.setError);
  const [type, setType] = useState('card');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!node) return;
    setType(node.type ?? 'default');
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(node.data)) {
      if (key !== 'flowId' && (typeof value === 'string' || typeof value === 'number')) next[key] = String(value);
    }
    setValues(next);
    // Only reset the form when a different node is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  if (!node) return null;
  const isSubflow = node.type === 'subflow';
  const def = getNodeType(type) ?? NODE_TYPES[0];
  // The type's fields, plus any other text fields already on the node.
  const fields: Record<string, FieldKind> = { ...def.fields };
  for (const key of Object.keys(values)) if (!(key in fields)) fields[key] = 'text';

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    // Forms inside the body editor's popups (e.g. the link dialog) bubble here through the portal; they are not ours.
    if (e.target !== e.currentTarget) return;
    if (!node) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const [field, kind] of Object.entries(fields)) {
        const raw = values[field] ?? '';
        data[field] = kind === 'number' && raw !== '' ? Number(raw) : raw;
      }
      await api.updateNode({ id: node.id, data, ...(type !== node.type ? { type } : {}) });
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
          <Form.Group className="mb-3" controlId="EditNode.type">
            <Form.Label>Node type</Form.Label>
            <Form.Select value={type} disabled={isSubflow} onChange={(e) => setType(e.target.value)}>
              {NODE_TYPES.filter((t) => isSubflow || t.slug !== 'subflow').map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name}
                </option>
              ))}
            </Form.Select>
            {isSubflow && <Form.Text muted>The subflow title is also the child flow&apos;s name.</Form.Text>}
          </Form.Group>
          <NodeFields fields={fields} values={values} onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))} idPrefix="EditNode" />
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            Update
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
