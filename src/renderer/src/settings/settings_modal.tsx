import { useEffect, useState } from 'react';
import { Alert, Button, Form, InputGroup, Modal } from 'react-bootstrap';
import type { AppSettingsView, ColorModeSetting, McpStatus } from '../../../shared/types';
import { NODE_KINDS } from '../../../shared/registry';
import { KindIcon } from '../custom/kind_icon';
import { useDesigner, useDesignerStore, useHasDesigner } from '../designer/store';
import { errorMessage, getApi } from '../api';

/** Colour per node kind. The colours are saved in the open project, so this needs a project window. */
function KindColorsSection() {
  const kindColors = useDesigner((s) => s.kindColors);
  const store = useDesignerStore();
  const setKindColors = (colors: Record<string, string>) => store.getState().setKindColors(colors);
  return (
    <>
      <h6>Node kinds</h6>
      <p className="small text-muted">
        The colour of each kind&apos;s border highlight and corner icon. These are saved in this project file, so they travel with it.
      </p>
      <div className="kind-colors" data-testid="kind-colors">
        {NODE_KINDS.map((k) => (
          <div className="kind-color-row" key={k.slug}>
            <KindIcon kind={k.slug} color={kindColors[k.slug]} size={22} />
            <Form.Label htmlFor={`settings-kind-${k.slug}`} className="kind-color-name mb-0">
              {k.name}
            </Form.Label>
            <Form.Control
              type="color"
              id={`settings-kind-${k.slug}`}
              aria-label={`${k.name} colour`}
              value={kindColors[k.slug] ?? k.color}
              onChange={(e) => void setKindColors({ [k.slug]: e.target.value })}
            />
            <Button variant="link" size="sm" disabled={(kindColors[k.slug] ?? k.color).toLowerCase() === k.color.toLowerCase()} onClick={() => void setKindColors({ [k.slug]: k.color })}>
              Reset
            </Button>
          </div>
        ))}
      </div>
      <hr />
    </>
  );
}

export default function SettingsModal({ show, onClose }: { show: boolean; onClose: () => void }) {
  const api = getApi();
  // The project picker shows Settings too, but has no project, so no kind colours.
  const inProject = useHasDesigner();
  const [settings, setSettings] = useState<AppSettingsView | null>(null);
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [port, setPort] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showToken, setShowToken] = useState(false);

  useEffect(() => {
    if (!show) return;
    setError(null);
    setCopied(false);
    void Promise.all([api.getSettings(), api.getMcpStatus()]).then(([s, st]) => {
      setSettings(s);
      setStatus(st);
      setPort(String(s.mcp.port));
    });
    return api.onMcpStatus(setStatus);
  }, [show, api]);

  async function update(patch: Parameters<typeof api.updateSettings>[0]) {
    setError(null);
    try {
      const next = await api.updateSettings(patch);
      setSettings(next);
      setStatus(await api.getMcpStatus());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function applyPort() {
    const value = Number(port);
    if (!Number.isInteger(value) || value < 1024 || value > 65535) {
      setError('Port must be a whole number from 1024 to 65535.');
      return;
    }
    await update({ mcp: { port: value } });
  }

  return (
    <Modal show={show} onHide={onClose} size="lg">
      <Modal.Header closeButton>
        <Modal.Title>Settings</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {error && <Alert variant="danger">{error}</Alert>}
        {settings && (
          <>
            <h6>Appearance</h6>
            <Form.Group controlId="settings-color-mode">
              <Form.Label>Colour mode</Form.Label>
              <Form.Select style={{ maxWidth: 260 }} value={settings.colorMode} onChange={(e) => void update({ colorMode: e.target.value as ColorModeSetting })}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </Form.Select>
              <Form.Text muted>System follows your operating system&apos;s light or dark setting.</Form.Text>
            </Form.Group>
            <hr />
            {inProject && <KindColorsSection />}
            <h6>Window behaviour</h6>
            <Form.Check
              type="switch"
              id="settings-keep-in-tray"
              label="Keep running in the tray when all windows close"
              checked={settings.keepInTray}
              disabled={!settings.traySupported}
              onChange={(e) => void update({ keepInTray: e.target.checked })}
            />
            {!settings.traySupported && <Form.Text muted>No system tray is available on this desktop, so closing the last window quits the app.</Form.Text>}
            <hr />
            <h6>MCP server (AI clients)</h6>
            <p className="small text-muted">
              Lets AI clients such as Kiro or Claude Desktop read and edit your open projects. It listens on 127.0.0.1 only and runs while the app runs. Requests from web pages
              (with a browser Origin) are always rejected.
            </p>
            <Form.Check type="switch" id="settings-mcp-enabled" label="Enable MCP server" checked={settings.mcp.enabled} onChange={(e) => void update({ mcp: { enabled: e.target.checked } })} />
            <div className="mt-2 small" data-testid="mcp-status">
              Status:{' '}
              {!status?.enabled ? 'off' : status.error ? <span className="text-danger">{status.error}</span> : status.running ? <span className="text-success">running at {status.url}</span> : 'starting…'}
            </div>
            <Form.Group className="mt-3" controlId="settings-mcp-port">
              <Form.Label>Port</Form.Label>
              <InputGroup style={{ maxWidth: 260 }}>
                <Form.Control type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
                <Button variant="outline-secondary" onClick={() => void applyPort()} disabled={port === String(settings.mcp.port)}>
                  Apply
                </Button>
              </InputGroup>
            </Form.Group>
            <Form.Check
              className="mt-3"
              type="switch"
              id="settings-mcp-auth"
              label="Require a bearer token"
              checked={settings.mcp.authEnabled}
              onChange={(e) => void update({ mcp: { authEnabled: e.target.checked } })}
            />
            <Form.Text muted>
              {settings.mcp.authEnabled
                ? 'Clients must send the token in an Authorization header.'
                : 'With the token off, any program running on this computer (under any user account) can use the server while it is enabled.'}
            </Form.Text>
            {settings.mcp.authEnabled && settings.mcp.token && (
              <InputGroup className="mt-2">
                <Form.Control readOnly type={showToken ? 'text' : 'password'} value={settings.mcp.token} aria-label="MCP token" />
                <Button variant="outline-secondary" onClick={() => setShowToken((v) => !v)}>
                  {showToken ? 'Hide' : 'Show'}
                </Button>
                <Button variant="outline-secondary" onClick={() => void update({ mcp: { regenerateToken: true } })}>
                  New token
                </Button>
              </InputGroup>
            )}
            <div className="mt-3">
              <Button
                variant="outline-primary"
                size="sm"
                onClick={() =>
                  void api.copyMcpConfig().then(() => {
                    setCopied(true);
                  })
                }
              >
                Copy mcp.json snippet
              </Button>
              {copied && <span className="ms-2 small text-success">Copied to clipboard.</span>}
            </div>
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
