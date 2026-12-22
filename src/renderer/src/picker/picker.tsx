import './picker.css';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Col, Container, Form, Modal, Row } from 'react-bootstrap';
import type { RecentProject } from '../../../shared/types';
import { errorMessage, getApi } from '../api';
import SettingsModal from '../settings/settings_modal';

function NewProjectModal({ show, onClose, onError }: { show: boolean; onClose: () => void; onError: (message: string) => void }) {
  const api = getApi();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (show) {
      setName('');
      setDescription('');
    }
  }, [show]);

  async function submit(e: FormEvent, chooseLocation: boolean) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      if (chooseLocation) {
        if (await api.createProjectAs({ name, description })) onClose();
      } else {
        await api.createProject({ name, description });
        onClose();
      }
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal show={show} onHide={onClose}>
      <Form onSubmit={(e) => void submit(e, false)}>
        <Modal.Header closeButton>
          <Modal.Title>New project</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <Form.Group className="mb-3" controlId="newProject.name">
            <Form.Label>Name</Form.Label>
            <Form.Control type="text" placeholder="My project" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
          </Form.Group>
          <Form.Group className="mb-3" controlId="newProject.description">
            <Form.Label>Description</Form.Label>
            <Form.Control as="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Form.Group>
          <Form.Text muted>New projects are saved in your project library. Use &ldquo;Create as…&rdquo; to pick another folder, for example a synced one.</Form.Text>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="outline-primary" disabled={busy || !name.trim()} onClick={(e) => void submit(e, true)}>
            Create as…
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            Create
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}

export default function Picker() {
  const api = getApi();
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void api.listRecent().then(setRecent);
  }, [api]);

  useEffect(() => {
    document.title = 'Flow Control';
    refresh();
    window.addEventListener('focus', refresh);
    const off = api.onOpenSettings(() => setShowSettings(true));
    return () => {
      window.removeEventListener('focus', refresh);
      off();
    };
  }, [api, refresh]);

  async function open(filePath: string) {
    setError(null);
    try {
      await api.openProjectPath(filePath);
    } catch (err) {
      setError(errorMessage(err));
      refresh();
    }
  }

  return (
    <div className="picker">
      <NewProjectModal show={showNew} onClose={() => setShowNew(false)} onError={setError} />
      <SettingsModal show={showSettings} onClose={() => setShowSettings(false)} />
      <Container className="drop-box">
        <Row className="head-row align-items-center">
          <Col>
            <h1>Projects</h1>
          </Col>
          <Col className="text-end">
            <Button variant="outline-secondary" className="me-2" title="Settings" aria-label="Settings" onClick={() => setShowSettings(true)}>
              <i className="bi bi-gear"></i>
            </Button>
            <Button variant="outline-primary" className="me-2" onClick={() => void api.openProjectDialog().catch((err) => setError(errorMessage(err)))}>
              <i className="bi bi-folder2-open"></i> Open…
            </Button>
            <Button variant="primary" onClick={() => setShowNew(true)}>
              <i className="bi bi-plus-lg"></i> New project
            </Button>
          </Col>
        </Row>
        {error && (
          <Alert variant="danger" dismissible onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {recent && recent.length === 0 && <p className="text-muted">No recent projects. Create one or open a .flow file.</p>}
        <div className="project-grid">
          {recent?.map((p) => (
            <Card key={p.filePath} className={`project-card ${p.exists ? '' : 'missing'}`} data-testid="recent-project">
              <Card.Body onClick={() => p.exists && void open(p.filePath)} role="button" title={p.filePath}>
                <Card.Title>{p.name ?? p.filePath}</Card.Title>
                <Card.Text className="small text-muted text-truncate">{p.filePath}</Card.Text>
                {!p.exists && <Card.Text className="small text-danger">File not found</Card.Text>}
              </Card.Body>
              <Card.Footer className="text-end">
                <Button
                  variant="link"
                  size="sm"
                  className="text-muted"
                  onClick={() => {
                    void api.removeRecent(p.filePath).then(refresh);
                  }}
                >
                  Remove from list
                </Button>
              </Card.Footer>
            </Card>
          ))}
        </div>
      </Container>
    </div>
  );
}
