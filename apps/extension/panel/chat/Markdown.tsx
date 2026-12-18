import type { MarkedToken, Tokens } from 'marked';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { tell } from '../host';
import { decodeEntities, readMarkdown } from './readMarkdown';

/**
 * Claude's Markdown, drawn as the panel's own elements. HTML that Claude writes shows as the text it is, and pictures
 * are never loaded: that would also contact another host.
 */
export const Markdown = memo(function Markdown({ text }: { readonly text: string }) {
  const tokens = useMemo(() => readMarkdown(text), [text]);
  if (!tokens) return <p className="plain-text">{text}</p>;
  return <div className="markdown">{draw(tokens)}</div>;
});

function draw(tokens: readonly MarkedToken[]): ReactNode[] {
  return tokens.map((token, index) => <Drawn key={index} token={token} />);
}

function Drawn({ token }: { readonly token: MarkedToken }): ReactNode {
  switch (token.type) {
    case 'paragraph':
      return <p>{draw(inner(token.tokens))}</p>;
    case 'heading':
      return <Heading depth={token.depth}>{draw(inner(token.tokens))}</Heading>;
    case 'list':
      return <List list={token} />;
    case 'list_item':
      return <li>{draw(inner(token.tokens))}</li>;
    case 'checkbox':
      return <input type="checkbox" checked={token.checked} disabled readOnly aria-label={token.checked ? 'Done' : 'To do'} />;
    case 'blockquote':
      return <blockquote>{draw(inner(token.tokens))}</blockquote>;
    case 'table':
      return <Table table={token} />;
    case 'code':
      return <CodeBlock code={token.text} />;
    case 'hr':
      return <hr />;
    case 'strong':
      return <strong>{draw(inner(token.tokens))}</strong>;
    case 'em':
      return <em>{draw(inner(token.tokens))}</em>;
    case 'del':
      return <del>{draw(inner(token.tokens))}</del>;
    case 'codespan':
      // Inside code, `&lt;` means those four characters.
      return <code>{token.text}</code>;
    case 'br':
      return <br />;
    case 'link':
      return <Link href={token.href}>{draw(inner(token.tokens))}</Link>;
    case 'image':
      return (
        <span className="image">
          Image: {decodeEntities(token.text) || 'no description'} <Link href={token.href}>{token.href}</Link>
        </span>
      );
    case 'text':
      return token.tokens ? <>{draw(inner(token.tokens))}</> : decodeEntities(token.text);
    case 'escape':
      return decodeEntities(token.text);
    case 'html':
      // Shown as written, never read as HTML.
      return token.block ? <p className="plain-text">{token.text}</p> : token.text;
    case 'space':
    case 'def':
      return null;
  }
}

function inner(tokens: readonly unknown[]): readonly MarkedToken[] {
  // Every token comes from readMarkdown, which uses no extensions.
  return tokens as MarkedToken[];
}

/** One level below the panel's own headings, so a reply never outranks them. */
function Heading({ depth, children }: { readonly depth: number; readonly children: ReactNode }) {
  if (depth <= 1) return <h3>{children}</h3>;
  if (depth === 2) return <h4>{children}</h4>;
  if (depth === 3) return <h5>{children}</h5>;
  return <h6>{children}</h6>;
}

function List({ list }: { readonly list: Tokens.List }) {
  const items = list.items.map((item, index) => (
    <li key={index} className={item.task ? 'task' : undefined}>
      {draw(inner(item.tokens))}
    </li>
  ));
  return list.ordered ? <ol start={list.start === '' ? undefined : list.start}>{items}</ol> : <ul>{items}</ul>;
}

function Table({ table }: { readonly table: Tokens.Table }) {
  const cell = ({ tokens, align }: Tokens.TableCell) => ({ className: align ? `align-${align}` : undefined, children: draw(inner(tokens)) });
  return (
    // Focusable, so that the keyboard can scroll a wide table.
    <div className="scroll-box" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {table.header.map((header, index) => (
              <th key={index} {...cell(header)} />
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((data, index) => (
                <td key={index} {...cell(data)} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Opened by the extension, which checks the address again, and VS Code shows it before it opens. Not an `<a>`:
 * VS Code opens those by itself, without asking, and the page would then open twice.
 */
function Link({ href, children }: { readonly href: string; readonly children: ReactNode }) {
  const address = webAddress(href);
  // Anything else, such as javascript:, command: or file:, is only text.
  if (!address) return <>{children}</>;
  const open = () => {
    tell({ type: 'openLink', url: address });
  };
  return (
    <span
      role="link"
      tabIndex={0}
      className="link"
      title={address}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        open();
      }}
    >
      {children}
    </span>
  );
}

function webAddress(href: string): string | null {
  try {
    const { protocol, href: address } = new URL(href);
    return protocol === 'http:' || protocol === 'https:' ? address : null;
  } catch {
    return null;
  }
}

const COPY_RESULT_SHOWN_MS = 4000;

function CodeBlock({ code }: { readonly code: string }) {
  const [result, setResult] = useState('');
  useEffect(() => {
    if (result === '') return;
    const timer = setTimeout(() => {
      setResult('');
    }, COPY_RESULT_SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [result]);
  const copy = () => {
    navigator.clipboard.writeText(code).then(
      () => {
        setResult('Copied.');
      },
      () => {
        setResult("Couldn't copy the code. Select it and press Ctrl+C.");
      },
    );
  };
  return (
    <div className="code">
      <div className="code-tools">
        <span role="status">{result}</span>
        <button type="button" className="secondary" aria-label="Copy code" onClick={copy}>
          Copy
        </button>
      </div>
      {/* Focusable, so that the keyboard can scroll a long line. */}
      <pre className="code-block" tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}
