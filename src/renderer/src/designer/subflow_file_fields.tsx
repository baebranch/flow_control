import Form from 'react-bootstrap/Form';
import Button from 'react-bootstrap/Button';
import { useDesigner, useFlowApi } from './store';
import { errorMessage } from '../api';

/** What fills a subflow: nothing new ("none"), a link to another .flow file, or a copy of one. */
export type SubflowFileAction = 'none' | 'link' | 'copy';

export interface SubflowFileOption {
  value: SubflowFileAction;
  label: string;
  help: string;
}

/** The subflow content choice shared by the create and edit dialogs, with the file picker for link and copy. */
export function SubflowFileFields({
  idPrefix,
  options,
  action,
  filePath,
  onAction,
  onFile,
}: {
  idPrefix: string;
  options: SubflowFileOption[];
  action: SubflowFileAction;
  filePath: string | null;
  onAction: (action: SubflowFileAction) => void;
  onFile: (filePath: string) => void;
}) {
  const api = useFlowApi();
  const setError = useDesigner((s) => s.setError);
  const help = options.find((o) => o.value === action)?.help;

  async function choose() {
    try {
      const chosen = await api.chooseFlowFile();
      if (chosen) onFile(chosen);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Form.Group className="mb-3" controlId={`${idPrefix}.subflowSource`}>
      <Form.Label>Subflow content</Form.Label>
      <div className="d-flex flex-wrap gap-4">
        {options.map((o) => (
          <Form.Check key={o.value} type="radio" name={`${idPrefix}.subflowSource`} id={`${idPrefix}.subflowSource.${o.value}`} label={o.label} checked={action === o.value} onChange={() => onAction(o.value)} />
        ))}
      </div>
      {help && <Form.Text muted className="d-block">{help}</Form.Text>}
      {action !== 'none' && (
        <div className="d-flex align-items-center gap-2 mt-2">
          <Button variant="outline-secondary" size="sm" onClick={() => void choose()}>
            Choose file…
          </Button>
          <span className="small text-truncate" data-testid="subflow-file">
            {filePath ?? 'No file chosen'}
          </span>
        </div>
      )}
    </Form.Group>
  );
}
