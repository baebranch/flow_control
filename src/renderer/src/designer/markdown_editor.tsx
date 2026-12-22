import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Alert from 'react-bootstrap/Alert';
import Form from 'react-bootstrap/Form';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  CodeToggle,
  CreateLink,
  DiffSourceToggleWrapper,
  InsertCodeBlock,
  InsertTable,
  InsertThematicBreak,
  ListsToggle,
  MDXEditor,
  Separator,
  StrikeThroughSupSubToggles,
  UndoRedo,
  codeBlockPlugin,
  codeMirrorPlugin,
  diffSourcePlugin,
  headingsPlugin,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
  type RealmPlugin,
} from '@mdxeditor/editor';
import '@mdxeditor/editor/style.css';
import { currentTheme, onThemeChange } from '../theme';

const CODE_LANGUAGES: Record<string, string> = { '': 'Plain text', js: 'JavaScript', ts: 'TypeScript', json: 'JSON', bash: 'Shell', sql: 'SQL', python: 'Python', css: 'CSS', html: 'HTML' };

function Toolbar() {
  return (
    <DiffSourceToggleWrapper options={['rich-text', 'source']}>
      <UndoRedo />
      <Separator />
      <BoldItalicUnderlineToggles options={['Bold', 'Italic']} />
      <StrikeThroughSupSubToggles options={['Strikethrough']} />
      <CodeToggle />
      <Separator />
      <BlockTypeSelect />
      <ListsToggle />
      <Separator />
      <CreateLink />
      <InsertTable />
      <InsertThematicBreak />
      <InsertCodeBlock />
    </DiffSourceToggleWrapper>
  );
}

// Built once: the editor reads its plugins only when it mounts.
const PLUGINS: RealmPlugin[] = [
  headingsPlugin(),
  listsPlugin(),
  quotePlugin(),
  linkPlugin(),
  // Links never open from the editor; the app window must not navigate.
  linkDialogPlugin({ onClickLinkCallback: () => undefined }),
  tablePlugin(),
  thematicBreakPlugin(),
  codeBlockPlugin({ defaultCodeBlockLanguage: '' }),
  codeMirrorPlugin({ codeBlockLanguages: CODE_LANGUAGES }),
  markdownShortcutPlugin(),
  diffSourcePlugin({ viewMode: 'rich-text' }),
  toolbarPlugin({ toolbarContents: () => <Toolbar /> }),
];

function useTheme() {
  return useSyncExternalStore((cb) => onThemeChange(cb), () => currentTheme());
}

/**
 * WYSIWYG Markdown editor (MDXEditor). The stored value stays plain Markdown.
 * Undo and redo (toolbar, Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z) cover every edit for as long as the editor is mounted,
 * which is as long as its modal is open.
 */
export default function MarkdownEditor({ id, labelId, value, onChange }: { id: string; labelId: string; value: string; onChange: (value: string) => void }) {
  const theme = useTheme();
  const wrapper = useRef<HTMLDivElement>(null);
  // Popups (link dialog, dropdowns) render inside the modal, so the modal's focus trap allows them.
  const [overlay, setOverlay] = useState<HTMLElement | null | undefined>(undefined);
  const [parseError, setParseError] = useState<string | null>(null);

  useEffect(() => {
    setOverlay((wrapper.current?.closest('.modal') as HTMLElement | null) ?? document.body);
  }, []);

  // Label the editable area so the form label (and assistive tech) points at it. MDXEditor renders it
  // after mount and again when switching back from source mode, so watch for it.
  useEffect(() => {
    const root = wrapper.current;
    if (overlay === undefined || parseError || !root) return;
    const label = () => {
      const editable = root.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!editable || editable.getAttribute('aria-labelledby') === labelId) return;
      editable.id = id;
      editable.removeAttribute('aria-label');
      editable.setAttribute('aria-labelledby', labelId);
    };
    label();
    const observer = new MutationObserver(label);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [overlay, parseError, id, labelId]);

  if (parseError) {
    // Text the editor can't parse is still editable as plain Markdown, so nothing is lost.
    return (
      <div ref={wrapper}>
        <Alert variant="warning" className="py-1 px-2 small mb-1">
          This text can&apos;t be shown in the visual editor ({parseError}). You can edit it as plain Markdown.
        </Alert>
        <Form.Control id={id} aria-labelledby={labelId} as="textarea" rows={8} value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
    );
  }

  return (
    <div ref={wrapper} className="flow-md-editor">
      {overlay !== undefined && (
        <MDXEditor
          className={theme === 'dark' ? 'dark-theme' : ''}
          contentEditableClassName="markdown-body flow-md-content"
          markdown={value}
          overlayContainer={overlay}
          plugins={PLUGINS}
          suppressHtmlProcessing
          onChange={(markdown, initialMarkdownNormalize) => {
            // Ignore the editor's own reformatting on load, so opening and saving leaves the text untouched.
            if (!initialMarkdownNormalize) onChange(markdown);
          }}
          onError={({ error }) => setParseError(error)}
        />
      )}
    </div>
  );
}
