import type { MarkedToken, Tokens } from 'marked';
import { memo, useMemo, type ReactNode } from 'react';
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
      // Focusable, so that the keyboard can scroll a long line.
      return (
        <pre className="code-block" tabIndex={0}>
          <code>{token.text}</code>
        </pre>
      );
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
      return <>{draw(inner(token.tokens))}</>;
    case 'image':
      return (
        <span className="image">
          Image: {decodeEntities(token.text) || 'no description'} <span className="address">{token.href}</span>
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
