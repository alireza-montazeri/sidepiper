'use strict';
/**
 * Remembers what each file looked like before Claude touched it, so the user can compare and undo.
 * Kept on the user's computer, in VS Code's own storage for this workspace.
 */
const fs = require('node:fs');
const path = require('node:path');

class Changes {
  /** @param {string} dir storage folder */
  constructor(dir) {
    this.file = path.join(dir, 'changes.json');
    fs.mkdirSync(dir, { recursive: true });
    /** sessionId -> { relPath -> { before: string|null, after: string|null } } */
    this.data = {};
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* nothing saved yet */ }
  }

  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  record(sessionId, rel, before, after) {
    const files = (this.data[sessionId] ||= {});
    if (Object.hasOwn(files, rel)) files[rel].after = after;
    else files[rel] = { before, after };
    if (files[rel].before === files[rel].after) delete files[rel];
    this.save();
  }

  before(sessionId, rel) {
    const entry = (this.data[sessionId] || {})[rel];
    return entry ? entry.before : undefined;
  }

  list(sessionId) {
    return Object.entries(this.data[sessionId] || {}).map(([rel, { before, after }]) => ({
      path: rel, kind: before === null ? 'new' : after === null ? 'deleted' : 'changed', ...countLines(before || '', after || ''),
    }));
  }

  /** Files that someone changed after Claude did. Undoing would lose that work. */
  editedSince(sessionId, root) {
    return Object.entries(this.data[sessionId] || {}).filter(([rel, { after }]) => read(path.join(root, rel)) !== after).map(([rel]) => rel);
  }

  undo(sessionId, root) {
    for (const [rel, { before }] of Object.entries(this.data[sessionId] || {})) {
      const file = path.join(root, rel);
      if (before === null) fs.rmSync(file, { force: true });
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, before, 'utf8');
      }
    }
    this.keep(sessionId);
  }

  /** Accepts the changes: forgets the originals. */
  keep(sessionId) {
    delete this.data[sessionId];
    this.save();
  }
}

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/** Lines added and removed, from the longest common subsequence. Very large changes fall back to an estimate. */
function countLines(before, after) {
  const split = (s) => (s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  let a = split(before);
  let b = split(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  if (a.length * b.length > 4_000_000) return { added: b.length, removed: a.length };
  let row = new Uint32Array(b.length + 1);
  for (const line of a) {
    const next = new Uint32Array(b.length + 1);
    for (let j = 0; j < b.length; j++) next[j + 1] = line === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]);
    row = next;
  }
  const same = row[b.length];
  return { added: b.length - same, removed: a.length - same };
}

module.exports = { Changes, countLines };
