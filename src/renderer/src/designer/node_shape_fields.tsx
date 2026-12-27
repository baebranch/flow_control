import Dropdown from 'react-bootstrap/Dropdown';
import Form from 'react-bootstrap/Form';
import { NODE_KINDS, NODE_TEMPLATES, getNodeKind, getNodeTemplate, type NodeSections } from '../../../shared/registry';
import { KindIcon } from '../custom/kind_icon';
import { useDesigner } from './store';

const SECTION_LABELS: { name: keyof NodeSections; label: string }[] = [
  { name: 'header', label: 'Header' },
  { name: 'body', label: 'Body' },
  { name: 'subflow', label: 'Subflow' },
];

/** Kind, template and section choices shared by the create and edit modals. */
export function NodeShapeFields({
  idPrefix,
  kind,
  template,
  sections,
  onKind,
  onTemplate,
  onSection,
}: {
  idPrefix: string;
  kind: string;
  template: string;
  sections: NodeSections;
  onKind: (kind: string) => void;
  onTemplate: (template: string) => void;
  onSection: (name: keyof NodeSections, on: boolean) => void;
}) {
  const colors = useDesigner((s) => s.kindColors);
  return (
    <>
      <div className="row">
        <Form.Group className="mb-3 col-sm-6" controlId={`${idPrefix}.kind`}>
          <Form.Label>Kind</Form.Label>
          {/* A custom dropdown, because a native select list cannot show the shape beside each name. */}
          <Dropdown onSelect={(key) => key && onKind(key)} className="kind-dropdown">
            <Dropdown.Toggle id={`${idPrefix}.kind`} variant="outline-secondary" className="kind-dropdown-toggle w-100 d-flex align-items-center gap-2 text-start">
              <KindIcon kind={kind} color={colors[kind]} size={20} decorative />
              <span className="flex-grow-1">{getNodeKind(kind)?.name ?? kind}</span>
            </Dropdown.Toggle>
            <Dropdown.Menu className="w-100 kind-dropdown-menu" role="listbox">
              {NODE_KINDS.map((k) => (
                <Dropdown.Item key={k.slug} eventKey={k.slug} active={k.slug === kind} role="option" aria-selected={k.slug === kind} className="d-flex align-items-center gap-2">
                  <KindIcon kind={k.slug} color={colors[k.slug]} size={20} decorative />
                  {k.name}
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </Dropdown>
          <Form.Text muted>{getNodeKind(kind)?.description}</Form.Text>
        </Form.Group>
        <Form.Group className="mb-3 col-sm-6" controlId={`${idPrefix}.template`}>
          <Form.Label>Template</Form.Label>
          <Form.Select value={template} onChange={(e) => onTemplate(e.target.value)}>
            {NODE_TEMPLATES.map((t) => (
              <option key={t.slug} value={t.slug}>
                {t.name}
              </option>
            ))}
          </Form.Select>
          <Form.Text muted>{getNodeTemplate(template)?.description}</Form.Text>
        </Form.Group>
      </div>
      <Form.Group className="mb-3" controlId={`${idPrefix}.sections`}>
        <Form.Label>Sections</Form.Label>
        <div className="d-flex flex-wrap gap-4">
          {SECTION_LABELS.map(({ name, label }) => (
            <Form.Check
              key={name}
              type="switch"
              id={`${idPrefix}.section.${name}`}
              label={label}
              checked={sections[name]}
              // A subflow's title is the child flow's name, so it keeps its header.
              disabled={name === 'header' && sections.subflow}
              onChange={(e) => onSection(name, e.target.checked)}
            />
          ))}
        </div>
      </Form.Group>
    </>
  );
}
