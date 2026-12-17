'use strict';
/**
 * Carries out Claude's workspace tools in the folder that is open in VS Code.
 * Requests arrive from the server, so treat every argument as untrusted: this file is what keeps them
 * inside the project folder and away from secrets, and what asks before anything runs.
 *
 * Does not import `vscode`, so it can be tested on its own.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', 'coverage',
  'venv', '.venv', '__pycache__', 'target', 'vendor', '.idea', '.gradle']);
const MAX_FILE = 5 * 1024 * 1024;
const MAX_OUTPUT = 30000;
const MAX_LOG = 100000;

/** An expected problem, worded for Claude to read. */
class ToolError extends Error {}
/** The user said no. */
class Declined extends Error {}

const isSecret = (rel) => {
  const name = path.basename(rel).toLowerCase();
  if (/^\.env(\.|$)/.test(name)) return !/\.(example|sample|template)$/.test(name);
  return /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name)
    || ['.npmrc', '.netrc', '.pypirc', '.git-credentials'].includes(name) || rel.split('/').some((p) => ['.ssh', '.aws', '.gnupg'].includes(p.toLowerCase()));
};
/** Files that make VS Code or git run something. Changing one always needs a yes. */
const canRunThings = (rel) => /^(\.vscode|\.devcontainer|\.husky|\.githooks)\//i.test(rel) || /\.code-workspace$/i.test(rel);

class WorkspaceTools {
  /**
   * @param {string} root
   * @param {object} hooks
   * @param {(request: {kind: string, title: string, detail: string, sessionId: string, callId: string}) => Promise<boolean>} hooks.approve
   * @param {() => boolean} hooks.askBeforeEdits
   * @param {(absolutePath: string) => boolean} hooks.hasUnsavedChanges
   * @param {(sessionId: string, rel: string, before: string|null, after: string|null) => void} hooks.onChange
   * @param {() => void} hooks.onApps
   */
  constructor(root, hooks) {
    this.root = fs.realpathSync(root);
    this.hooks = hooks;
    this.apps = new Map();
    this.running = new Map();
  }

  /** @returns {Promise<{text: string, isError?: boolean, declined?: boolean}>} */
  async run({ sessionId, callId, name, args }) {
    try {
      const handler = HANDLERS[name];
      if (!handler) throw new ToolError(`Unknown tool: ${name}`);
      return { text: await handler.call(this, args || {}, { sessionId, callId }) };
    } catch (error) {
      if (error instanceof Declined) return { text: 'The user declined this. Do not retry it.', declined: true };
      const known = error instanceof ToolError;
      const codes = { ENOENT: 'That file or folder does not exist.', EACCES: 'Permission denied.', EPERM: 'Permission denied.', EISDIR: 'That is a folder, not a file.', ENOTDIR: 'That is not a folder.' };
      return { text: `Error: ${known ? error.message : codes[error.code] || error.message}`, isError: true };
    }
  }

  /** Stops a command that is running for this call. */
  cancel(callId) {
    const child = this.running.get(callId);
    if (child) killTree(child);
  }

  /** Turns a path from Claude into a real path inside the project, or throws. Follows links before deciding. */
  async resolve(input) {
    if (typeof input !== 'string' || !input || input.includes('\0')) throw new ToolError('A file path is required.');
    const target = path.resolve(this.root, input);
    const rel = path.relative(this.root, target);
    if (process.platform === 'win32' && rel.includes(':')) throw new ToolError('That path is not allowed.');
    let existing = target;
    const missing = [];
    let real;
    for (;;) {
      try { real = await fsp.realpath(existing); break; } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        // A link whose target is missing would otherwise look like a file that does not exist yet.
        if (await fsp.lstat(existing).then((s) => s.isSymbolicLink(), () => false)) throw new ToolError('That path is a broken link.');
        const parent = path.dirname(existing);
        if (parent === existing) throw error;
        missing.unshift(path.basename(existing));
        existing = parent;
      }
    }
    const abs = path.join(real, ...missing);
    const inside = path.relative(this.root, abs);
    if (inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) throw new ToolError('That path is outside the project folder.');
    const slashed = inside.split(path.sep).join('/');
    if (slashed.split('/').some((p) => p.toLowerCase() === '.git')) throw new ToolError('The .git folder is off limits. Use git commands instead.');
    if (slashed && isSecret(slashed)) throw new ToolError('That file may hold passwords or keys, so it is off limits. Ask the user to change it themselves.');
    return { abs, rel: slashed || '.' };
  }

  async readText(abs) {
    const stat = await fsp.stat(abs);
    if (stat.isDirectory()) throw new ToolError('That is a folder, not a file.');
    if (stat.size > MAX_FILE) throw new ToolError('That file is too large to open.');
    const data = await fsp.readFile(abs);
    if (data.subarray(0, 8000).includes(0)) throw new ToolError('That is not a text file.');
    return data.toString('utf8');
  }

  async ask(kind, title, detail, ids) {
    if (!(await this.hooks.approve({ kind, title, detail, ...ids }))) throw new Declined();
  }

  async saveChange({ abs, rel }, before, after, ids) {
    if (this.hooks.hasUnsavedChanges(abs)) throw new ToolError(`The user has unsaved changes in ${rel}. Ask them to save or close it first.`);
    if (after === null) await this.ask('delete', 'Delete a file', rel, ids);
    else if (canRunThings(rel)) await this.ask('edit', 'Change a settings file that can run commands', rel, ids);
    else if (this.hooks.askBeforeEdits()) await this.ask('edit', before === null ? 'Create a file' : 'Change a file', rel, ids);
    // The answer can take a while. Do not overwrite something that changed in the meantime.
    const now = await this.readText(abs).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    if (now !== before) throw new ToolError(`${rel} changed while you were working. Read it again first.`);
    if (after === null) await fsp.unlink(abs);
    else {
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, after, 'utf8');
    }
    this.hooks.onChange(ids.sessionId, rel, before, after);
  }

  stopApp(id) {
    const app = this.apps.get(id);
    if (app && app.running) killTree(app.child);
  }
  dispose() {
    for (const app of this.apps.values()) if (app.running) killTree(app.child);
    for (const child of this.running.values()) killTree(child);
  }
}

const HANDLERS = {
  async list_files({ path: input = '.' }) {
    const { abs } = await this.resolve(input);
    const lines = [];
    const walk = async (dir, depth) => {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (lines.length >= 600) return;
        const rel = path.relative(this.root, path.join(dir, entry.name)).split(path.sep).join('/');
        if (entry.isDirectory()) {
          if (entry.name === '.git') continue;
          const skip = SKIP.has(entry.name);
          lines.push(`${rel}/${skip ? '  (contents not shown)' : ''}`);
          if (!skip && depth < 12) await walk(path.join(dir, entry.name), depth + 1);
        } else lines.push(rel + (isSecret(rel) ? '  (off limits)' : ''));
      }
    };
    await walk(abs, 0);
    if (!lines.length) return 'This folder is empty.';
    return lines.join('\n') + (lines.length >= 600 ? '\n(The list stops here. Ask for a smaller folder to see more.)' : '');
  },

  async read_file({ path: input, start_line: start = 1, line_count: count = 2000 }) {
    const { abs, rel } = await this.resolve(input);
    const lines = (await this.readText(abs)).replace(/\r\n/g, '\n').split('\n');
    const from = Math.max(1, start) - 1;
    const part = lines.slice(from, from + Math.max(1, count)).join('\n').slice(0, 200000);
    const last = from + part.split('\n').length;
    const note = this.hooks.hasUnsavedChanges(abs) ? '(The user has newer, unsaved changes to this file.)\n' : '';
    return `${note}${part}${last < lines.length ? `\n(Lines ${from + 1} to ${last} of ${lines.length} in ${rel}.)` : ''}`;
  },

  async search_text({ text, path: input = '.' }) {
    if (typeof text !== 'string' || !text) throw new ToolError('Some text to search for is required.');
    const { abs } = await this.resolve(input);
    const needle = text.toLowerCase();
    const found = [];
    let seen = 0;
    const walk = async (dir) => {
      for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
        if (found.length >= 200 || seen >= 20000) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP.has(entry.name)) await walk(full); continue; }
        const rel = path.relative(this.root, full).split(path.sep).join('/');
        if (!entry.isFile() || isSecret(rel)) continue;
        seen++;
        const content = await this.readText(full).catch(() => '');
        if (!content.toLowerCase().includes(needle)) continue;
        content.split(/\r?\n/).forEach((line, i) => {
          if (found.length < 200 && line.toLowerCase().includes(needle)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 300)}`);
        });
      }
    };
    await walk(abs);
    return found.length ? found.join('\n') + (found.length >= 200 ? '\n(More matches were left out.)' : '') : 'No matches.';
  },

  async write_file({ path: input, content }, ids) {
    if (typeof content !== 'string') throw new ToolError('The new content is required.');
    const file = await this.resolve(input);
    if (file.rel === '.') throw new ToolError('That is a folder, not a file.');
    const before = await this.readText(file.abs).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    const after = before && before.includes('\r\n') ? content.replace(/\r?\n/g, '\r\n') : content;
    await this.saveChange(file, before, after, ids);
    return `${before === null ? 'Created' : 'Saved'} ${file.rel}.`;
  },

  async edit_file({ path: input, old_text: oldText, new_text: newText, replace_all: all }, ids) {
    if (typeof oldText !== 'string' || !oldText || typeof newText !== 'string') throw new ToolError('old_text and new_text are required.');
    const file = await this.resolve(input);
    const before = await this.readText(file.abs);
    // Claude sees \n line endings, so match on those and put the file's own endings back.
    const windows = before.includes('\r\n');
    const flat = windows ? before.replace(/\r\n/g, '\n') : before;
    const find = oldText.replace(/\r\n/g, '\n');
    const count = flat.split(find).length - 1;
    if (!count) throw new ToolError('old_text was not found in the file. Read the file again and copy the text exactly.');
    if (count > 1 && !all) throw new ToolError(`old_text occurs ${count} times. Include more of the surrounding text, or set replace_all.`);
    const changed = flat.split(find).join(newText.replace(/\r\n/g, '\n'));
    await this.saveChange(file, before, windows ? changed.replace(/\n/g, '\r\n') : changed, ids);
    return `Changed ${file.rel}${count > 1 ? ` in ${count} places` : ''}.`;
  },

  async delete_file({ path: input }, ids) {
    const file = await this.resolve(input);
    await this.saveChange(file, await this.readText(file.abs), null, ids);
    return `Deleted ${file.rel}.`;
  },

  async run_command({ command, timeout_seconds: seconds = 180 }, ids) {
    checkCommand(command);
    await this.ask('command', 'Run a command', command, ids);
    const child = launch(command, this.root);
    this.running.set(ids.callId, child);
    const limit = Math.min(Math.max(1, seconds), 900);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, limit * 1000);
    const output = collect(child, MAX_OUTPUT);
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    }).finally(() => { clearTimeout(timer); this.running.delete(ids.callId); });
    const ending = timedOut ? `Stopped after ${limit} seconds.` : code === 0 ? 'Finished.' : `Failed with exit code ${code}.`;
    return `${ending}\n${output.text() || '(no output)'}`;
  },

  async start_app({ command }, ids) {
    checkCommand(command);
    const same = [...this.apps.values()].find((a) => a.running && a.command === command);
    if (same) return `Already running with app_id ${same.id}${same.url ? ` at ${same.url}` : ''}.`;
    await this.ask('command', 'Start an app', command, ids);
    const child = launch(command, this.root);
    const app = { id: crypto.randomBytes(4).toString('hex'), command, child, url: null, running: true, sessionId: ids.sessionId, output: collect(child, MAX_LOG) };
    this.apps.set(app.id, app);
    child.on('error', () => { app.running = false; });
    child.on('close', () => { app.running = false; this.hooks.onApps(); });
    // Wait for a web address, for it to fail, or for a short while if it prints neither.
    const deadline = Date.now() + 25000;
    while (app.running && !app.url && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const match = stripAnsi(app.output.text()).match(/https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+[^\s"'<>]*/i);
      if (match) app.url = match[0].replace(/0\.0\.0\.0|\[::1?\]/, 'localhost');
    }
    this.hooks.onApps();
    const output = stripAnsi(app.output.text()).slice(-6000) || '(no output yet)';
    if (!app.running) return `The app stopped right after starting.\n${output}`;
    return `Running with app_id ${app.id}${app.url ? ` at ${app.url}` : ' (no web address seen yet)'}.\n${output}`;
  },

  async read_app_output({ app_id: id }) {
    const app = this.apps.get(id);
    if (!app) throw new ToolError('There is no app with that id.');
    return `${app.running ? 'Running' : 'Not running'}${app.url ? ` at ${app.url}` : ''}.\n${stripAnsi(app.output.text()).slice(-MAX_OUTPUT) || '(no output)'}`;
  },

  async stop_app({ app_id: id }) {
    const app = this.apps.get(id);
    if (!app) throw new ToolError('There is no app with that id.');
    this.stopApp(id);
    return 'Stopped.';
  },

  async check_url({ url }) {
    let target;
    try { target = new URL(url); } catch { throw new ToolError('That is not a web address.'); }
    // Only apps started from this panel: other local services can hold private data.
    const ports = [...this.apps.values()].filter((a) => a.running && a.url).map((a) => new URL(a.url).port);
    if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname)) throw new ToolError('Only http://localhost addresses can be checked.');
    if (!ports.includes(target.port)) throw new ToolError('Only an app started with start_app can be checked, on the port it printed.');
    return new Promise((resolve, reject) => {
      const request = http.get({ host: 'localhost', port: target.port, path: target.pathname + target.search, timeout: 15000, autoSelectFamily: true }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        const done = () => resolve(`Status ${res.statusCode}${res.headers.location ? `, redirects to ${res.headers.location}` : ''}\n${body.slice(0, 8000)}`);
        res.on('data', (chunk) => { body += chunk; if (body.length > 8000) { done(); request.destroy(); } });
        res.on('end', done);
      });
      request.on('timeout', () => request.destroy(new ToolError('The app did not answer within 15 seconds.')));
      request.on('error', (error) => reject(error instanceof ToolError ? error : new ToolError(`Could not reach the app (${error.code || error.message}).`)));
    });
  },
};

function checkCommand(command) {
  if (typeof command !== 'string' || !command.trim()) throw new ToolError('A command is required.');
  if (command.length > 4000) throw new ToolError('That command is too long.');
}

function launch(command, cwd) {
  const env = { ...process.env, FORCE_COLOR: '0', BROWSER: 'none' };
  // VS Code's own variables would make child Node programs behave like part of VS Code.
  for (const name of Object.keys(env)) if (/^(ELECTRON_|VSCODE_)/i.test(name) || name === 'NODE_OPTIONS') delete env[name];
  return spawn(command, { shell: true, cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
}

function collect(child, limit) {
  let text = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { text = (text + chunk).slice(-limit); });
  }
  return { text: () => text };
}

function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } }
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

module.exports = { WorkspaceTools, ToolError, isSecret };
