import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

const remarkPlugins = [remarkGfm, remarkBreaks];

// Raw HTML is never rendered (react-markdown escapes it) and unsafe URL schemes are stripped by its default urlTransform.
// Images are dropped because the CSP blocks remote ones anyway. Links never navigate the app window.
const components: Components = {
  a: ({ children, href }) => (
    <a href={href} className="nodrag" onClick={(e) => e.preventDefault()}>
      {children}
    </a>
  ),
  img: ({ alt }) => <span>{alt ?? ''}</span>,
};

/** Renders a node body as Markdown. The raw text stays the stored value. */
function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export default memo(MarkdownBody);
