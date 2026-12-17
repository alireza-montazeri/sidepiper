#!/usr/bin/env node
'use strict';
/**
 * SidePiper server.
 *
 * Runs on your own always-on machine, next to an unmodified `claude` CLI that you signed in to yourself.
 * The VS Code extension connects to it with a URL and an access key.
 *
 *   VS Code extension  <-- HTTPS (events + posts) -->  this server  <-- stdio -->  claude
 *
 * In "code" conversations Claude has no file or shell tools on this machine. Its only workspace tools are
 * forwarded to the extension, which runs them in the folder the user has open and asks before running commands.
 *
 * No dependencies. Needs Node.js 18 or newer.
 */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { TOOLS } = require('./tools');

const VERSION = '0.1.0';
const PROTOCOL = 1;
const MAX_BODY = 25 * 1024 * 1024;
const MODELS = ['sonnet', 'opus', 'haiku'];
const ID = /^[0-9a-f-]{36}$/;

const CODE_PROMPT = (env) => `You are the assistant inside SidePiper, a side panel in the user's VS Code.
You run on a remote server, but the user's project is on their own computer (${env.os}, commands run in ${env.shell}). The folder is called "${env.folder}".
Only the mcp__workspace__ tools can see or change that project. Paths are relative to the project folder. The directory you were started in is an empty scratch folder on the server and is not the project.
- Use start_app for anything that keeps running, such as a development server, and run_command for things that finish.
- The user approves commands on their computer. If they decline one, do not retry it or work around it. Ask what they would prefer.
- The user may not be a programmer. Explain things in plain, short language and avoid jargon.
- When you finish, say what you changed and how they can see it. Only say that something works if a tool result showed it.`;

const CHAT_PROMPT = `You are the assistant inside SidePiper, a side panel in the user's VS Code. This is a general chat.
You cannot see or change the user's files here. If they want you to work on their project, tell them to switch to the Code tab.
The user may not be a programmer, so explain things in plain language.`;

// ---------------------------------------------------------------- options

function parseArgs(argv) {
  const opts = {
    host: process.env.SIDEPIPER_HOST || '127.0.0.1',
    port: Number(process.env.SIDEPIPER_PORT || 8765),
    data: process.env.SIDEPIPER_DATA || path.join(os.homedir(), '.sidepiper'),
    claude: process.env.SIDEPIPER_CLAUDE || 'claude',
    showKey: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (name === '--show-key') opts.showKey = true;
    else if (name === '--help' || name === '-h') opts.help = true;
    else if (['--host', '--port', '--data', '--claude'].includes(name)) {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${name} needs a value`);
      opts[name.slice(2)] = name === '--port' ? Number(value) : value;
    } else throw new Error(`Unknown option: ${name}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('--port must be a number from 0 to 65535');
  return opts;
}

function loadKey(dataDir) {
  const file = path.join(dataDir, 'access-key');
  try {
    const key = fs.readFileSync(file, 'utf8').trim();
    if (key.length >= 32) return key;
  } catch { /* first run */ }
  const key = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(file, key + '\n', { mode: 0o600 });
  return key;
}

const sameSecret = (a, b) => {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
};

// ---------------------------------------------------------------- one conversation

class Session {
  constructor(server, meta, history = []) {
    this.server = server;
    this.meta = meta;
    this.history = history;
    this.rev = 0;
    this.partial = '';
    this.status = 'idle';
    this.proc = null;
    this.procModel = null;
    this.stderr = '';
    this.mcpToken = crypto.randomBytes(32).toString('base64url');
    this.calls = new Map();
    this.idleTimer = null;
  }

  get dir() { return path.join(this.server.sessionsDir, this.meta.id); }
  get summary() {
    const { id, title, mode, model, created, updated } = this.meta;
    return { id, title, mode, model, created, updated, status: this.status };
  }

  emit(event) {
    this.rev++;
    this.server.broadcast(this.meta.project, { ...event, sessionId: this.meta.id, rev: this.rev });
  }
  emitSummary() { this.emit({ type: 'session', session: this.summary }); }

  push(item) {
    this.history.push(item);
    this.emit({ type: 'item', index: this.history.length - 1, item });
  }
  save() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, 'session.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ meta: this.meta, history: this.history }), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  start() {
    fs.mkdirSync(path.join(this.dir, 'scratch'), { recursive: true, mode: 0o700 });
    const { id, mode, model, env, started } = this.meta;
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--model', model, '--setting-sources', '', '--strict-mcp-config', '--tools', 'WebSearch',
      started ? '--resume' : '--session-id', id];
    if (mode === 'code') {
      const config = path.join(this.dir, 'mcp.json');
      fs.writeFileSync(config, JSON.stringify({
        mcpServers: {
          workspace: {
            type: 'http', alwaysLoad: true, timeout: 24 * 3600 * 1000,
            url: `http://${this.server.ownAddress()}/mcp/${id}`, headers: { Authorization: `Bearer ${this.mcpToken}` },
          },
        },
      }), { mode: 0o600 });
      args.push('--mcp-config', config, '--allowedTools', 'mcp__workspace,WebSearch', '--append-system-prompt', CODE_PROMPT(env));
    } else {
      args.push('--allowedTools', 'WebSearch', '--append-system-prompt', CHAT_PROMPT);
    }
    const proc = spawn(this.server.opts.claude, args, {
      cwd: path.join(this.dir, 'scratch'), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      // A person can take a long time to answer an approval, so a quiet tool call must not time out.
      env: { ...process.env, CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: '0' },
    });
    this.proc = proc;
    this.procModel = model;
    this.stderr = '';
    let buffer = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (this.proc === proc) this.onClaude(event);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => { this.stderr = (this.stderr + chunk).slice(-4000); });
    proc.stdin.on('error', () => { /* reported by 'close' */ });
    proc.on('error', (error) => this.onExit(proc, error));
    proc.on('close', (code) => this.onExit(proc, null, code));
  }

  onClaude(event) {
    if (event.type === 'system' && event.subtype === 'init' && !this.meta.started) {
      this.meta.started = true;
      this.save();
    }
    if (event.type === 'stream_event' && !event.parent_tool_use_id) {
      const delta = event.event && event.event.delta;
      if (delta && delta.type === 'text_delta') {
        this.partial += delta.text;
        this.emit({ type: 'delta', text: delta.text });
      }
    }
    if (event.type === 'assistant' && !event.parent_tool_use_id) {
      const text = event.message.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
      if (text.trim()) {
        this.partial = '';
        this.push({ kind: 'assistant', text });
      }
    }
    if (event.type === 'result') {
      // Claude reports some failures (usage limit, expired login) as the result text.
      const last = this.history[this.history.length - 1];
      if (event.is_error && !(last && last.kind === 'assistant' && last.text === event.result)) {
        this.push({ kind: 'error', text: String(event.result || (event.errors || []).join('\n') || 'Claude could not finish this request.') });
      }
      this.finishTurn();
    }
  }

  onExit(proc, error, code) {
    if (this.proc !== proc) return;
    this.proc = null;
    if (this.status === 'working') {
      const missing = error && error.code === 'ENOENT';
      const detail = this.stderr.trim().split('\n').slice(-3).join('\n');
      this.push({
        kind: 'error',
        text: missing ? 'Claude Code was not found on the server. Install it there, then try again.'
          : `Claude stopped unexpectedly${code ? ` (code ${code})` : ''}.${detail ? `\n${detail}` : ''}`,
      });
      this.finishTurn();
    }
  }

  finishTurn() {
    this.partial = '';
    this.cancelCalls('The request ended.');
    this.status = 'idle';
    this.meta.updated = Date.now();
    this.save();
    this.emitSummary();
    clearTimeout(this.idleTimer);
    // The conversation is on disk, so an idle process can go. The next message resumes it.
    this.idleTimer = setTimeout(() => this.kill(), 10 * 60 * 1000);
    this.idleTimer.unref();
  }

  send(text, attachments, model) {
    if (this.status === 'working') throw httpError(409, 'Claude is still working on the last request.');
    if (this.server.working() >= 4) throw httpError(429, 'Four conversations are already working. Wait for one to finish.');
    if (model) this.meta.model = model;
    if (this.proc && this.procModel !== this.meta.model) this.kill();
    if (this.meta.title === '') this.meta.title = text.trim().split('\n')[0].slice(0, 60) || 'New conversation';
    const content = [];
    for (const a of attachments) {
      if (a.image) content.push({ type: 'image', source: { type: 'base64', media_type: a.image, data: a.data } });
      else content.push({ type: 'text', text: `Attached file "${a.name}":\n\n${a.data}` });
    }
    content.push({ type: 'text', text: text || 'See the attached file.' });
    clearTimeout(this.idleTimer);
    this.status = 'working';
    this.meta.updated = Date.now();
    this.push({ kind: 'user', text, attachments: attachments.map((a) => a.name) });
    this.save();
    this.emitSummary();
    if (!this.proc) this.start();
    this.proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  }

  stop() {
    if (this.status !== 'working') return;
    if (this.partial.trim()) this.push({ kind: 'assistant', text: this.partial });
    this.kill();
    this.push({ kind: 'note', text: 'Stopped.' });
    this.finishTurn();
  }

  kill() {
    const proc = this.proc;
    this.proc = null;
    clearTimeout(this.idleTimer);
    if (proc) proc.kill();
  }

  // ---- tool calls, forwarded to the user's computer

  callTool(name, args) {
    const callId = crypto.randomUUID();
    const index = this.history.length;
    this.push({ kind: 'tool', callId, name, detail: describe(name, args), status: 'running' });
    return new Promise((resolve) => {
      this.calls.set(callId, { callId, name, args, index, resolve });
      this.emit({ type: 'tool_call', callId, name, args });
    });
  }

  finishCall(callId, { text, isError, declined }) {
    const call = this.calls.get(callId);
    if (!call) return false;
    this.calls.delete(callId);
    const item = this.history[call.index];
    item.status = declined ? 'declined' : isError ? 'error' : 'ok';
    this.emit({ type: 'item', index: call.index, item });
    call.resolve({ content: [{ type: 'text', text: String(text) }], isError: Boolean(isError || declined) });
    return true;
  }

  cancelCalls(reason) {
    for (const callId of [...this.calls.keys()]) {
      this.emit({ type: 'tool_cancel', callId });
      this.finishCall(callId, { text: reason, isError: true });
    }
  }
}

function describe(name, args) {
  const value = args.command || args.path || args.text || args.url || args.app_id || '';
  return String(value).split('\n')[0].slice(0, 200);
}

// ---------------------------------------------------------------- server

const httpError = (status, message) => Object.assign(new Error(message), { status });

class SidePiperServer {
  constructor(opts) {
    this.opts = opts;
    fs.mkdirSync(opts.data, { recursive: true, mode: 0o700 });
    this.sessionsDir = path.join(opts.data, 'sessions');
    fs.mkdirSync(this.sessionsDir, { recursive: true, mode: 0o700 });
    this.key = loadKey(opts.data);
    this.sessions = new Map();
    this.streams = new Set();
    this.claudeInfo = null;
    for (const id of fs.readdirSync(this.sessionsDir)) {
      if (!ID.test(id)) continue;
      try {
        const saved = JSON.parse(fs.readFileSync(path.join(this.sessionsDir, id, 'session.json'), 'utf8'));
        for (const item of saved.history) if (item.status === 'running') item.status = 'error';
        this.sessions.set(id, new Session(this, saved.meta, saved.history));
      } catch { /* unreadable conversation: leave it on disk, skip it */ }
    }
  }

  /** Where the claude process on this same machine can reach this server. */
  ownAddress() {
    const { host } = this.opts;
    const local = ['0.0.0.0', '::', 'localhost'].includes(host) ? '127.0.0.1' : host;
    return `${local.includes(':') ? `[${local}]` : local}:${this.port}`;
  }

  working() { return [...this.sessions.values()].filter((s) => s.status === 'working').length; }

  listen() {
    this.http = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        if (!error.status) console.error(error);
        if (res.headersSent) return res.end();
        sendJson(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong on the server.' });
      });
    });
    this.http.keepAliveTimeout = 65000;
    this.heartbeat = setInterval(() => { for (const s of this.streams) s.res.write(': keep-alive\n\n'); }, 15000);
    return new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(this.opts.port, this.opts.host, () => { this.port = this.http.address().port; resolve(this.port); });
    });
  }

  close() {
    clearInterval(this.heartbeat);
    for (const s of this.sessions.values()) {
      if (s.status === 'working') s.save();
      s.kill();
    }
    for (const s of this.streams) s.res.end();
    this.http.close();
    this.http.closeAllConnections();
  }

  broadcast(project, event) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const stream of this.streams) if (stream.project === project) stream.res.write(data);
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');

    if (parts[0] === 'mcp' && parts.length === 2) {
      const session = this.sessions.get(parts[1]);
      if (!session || !sameSecret(token, session.mcpToken)) throw httpError(401, 'Not allowed');
      if (req.method === 'POST') return this.mcp(session, await readJson(req), res);
      return sendJson(res, req.method === 'DELETE' ? 200 : 405, {});
    }

    if (parts[0] !== 'v1') throw httpError(404, 'Not found');
    if (!sameSecret(token, this.key)) throw httpError(401, 'The access key is not correct.');
    const route = `${req.method} ${parts.slice(1).map((p) => (ID.test(p) ? ':id' : p)).join('/')}`;

    if (route === 'GET health') {
      return sendJson(res, 200, { name: 'sidepiper', version: VERSION, protocol: PROTOCOL, models: MODELS, claude: await this.claude() });
    }
    if (route === 'GET events') return this.openStream(requireProject(url), req, res);
    if (route === 'POST sessions') {
      const body = await readJson(req);
      return sendJson(res, 200, { session: this.createSession(body).summary });
    }
    if (route === 'POST tool-results') {
      const body = await readJson(req);
      const session = this.sessions.get(body.sessionId);
      const accepted = Boolean(session) && session.finishCall(body.callId, { text: body.text || '', isError: body.isError, declined: body.declined });
      return sendJson(res, 200, { accepted });
    }

    const session = parts[1] === 'sessions' && this.sessions.get(parts[2]);
    if (!session || session.meta.project !== requireProject(url)) throw httpError(404, 'That conversation was not found.');
    if (route === 'GET sessions/:id') {
      return sendJson(res, 200, { session: session.summary, history: session.history, partial: session.partial, rev: session.rev });
    }
    if (route === 'POST sessions/:id/messages') {
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text : '';
      const attachments = checkAttachments(body.attachments);
      if (!text.trim() && !attachments.length) throw httpError(400, 'The message is empty.');
      session.send(text, attachments, MODELS.includes(body.model) ? body.model : undefined);
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'POST sessions/:id/stop') {
      session.stop();
      return sendJson(res, 200, { ok: true });
    }
    if (route === 'DELETE sessions/:id') {
      session.stop();
      session.kill();
      this.sessions.delete(session.meta.id);
      fs.rmSync(session.dir, { recursive: true, force: true, maxRetries: 5 });
      this.broadcast(session.meta.project, { type: 'session_deleted', sessionId: session.meta.id });
      return sendJson(res, 200, { ok: true });
    }
    throw httpError(404, 'Not found');
  }

  createSession(body) {
    if (typeof body.project !== 'string' || !/^[\w-]{8,80}$/.test(body.project)) throw httpError(400, 'Missing project');
    const clean = (value, fallback) => String(value || fallback).replace(/[^\w .()/-]/g, ' ').slice(0, 80);
    const env = body.env || {};
    const now = Date.now();
    const session = new Session(this, {
      id: crypto.randomUUID(), project: body.project, title: '', started: false, created: now, updated: now,
      mode: body.mode === 'code' ? 'code' : 'chat',
      model: MODELS.includes(body.model) ? body.model : MODELS[0],
      env: { os: clean(env.os, 'unknown system'), shell: clean(env.shell, 'the default shell'), folder: clean(env.folder, 'project') },
    });
    this.sessions.set(session.meta.id, session);
    session.emitSummary();
    return session;
  }

  openStream(project, req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    const mine = [...this.sessions.values()].filter((s) => s.meta.project === project);
    res.write(`data: ${JSON.stringify({ type: 'hello', sessions: mine.map((s) => s.summary) })}\n\n`);
    // Tool calls wait here while the user's computer is away. Offer them again; the extension ignores repeats.
    for (const s of mine) {
      for (const { callId, name, args } of s.calls.values()) {
        res.write(`data: ${JSON.stringify({ type: 'tool_call', sessionId: s.meta.id, callId, name, args, rev: s.rev })}\n\n`);
      }
    }
    const stream = { project, res };
    this.streams.add(stream);
    req.on('close', () => this.streams.delete(stream));
    res.on('error', () => this.streams.delete(stream));
  }

  async mcp(session, message, res) {
    if (message.id === undefined) { res.writeHead(202); return res.end(); }
    const reply = (result) => sendJson(res, 200, { jsonrpc: '2.0', id: message.id, result });
    switch (message.method) {
      case 'initialize':
        return reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'sidepiper', version: VERSION } });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const { name, arguments: args = {} } = message.params;
        if (!TOOLS.some((t) => t.name === name)) return reply({ content: [{ type: 'text', text: 'Unknown tool' }], isError: true });
        return reply(await session.callTool(name, args));
      }
      default:
        return sendJson(res, 200, { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  }

  /** Whether the CLI is installed and signed in. Never forwards the account's email or organisation. */
  claude() {
    if (this.claudeInfo && Date.now() - this.claudeInfo.at < 30000) return this.claudeInfo.value;
    const run = (args) => new Promise((resolve) => {
      execFile(this.opts.claude, args, { timeout: 20000, windowsHide: true }, (error, stdout) => resolve({ error, stdout: String(stdout || '') }));
    });
    const value = Promise.all([run(['--version']), run(['auth', 'status'])]).then(([version, auth]) => {
      const info = { installed: !version.error, version: version.stdout.trim().split(' ')[0], signedIn: false, method: 'none', plan: null };
      try {
        const status = JSON.parse(auth.stdout);
        info.signedIn = Boolean(status.loggedIn);
        info.method = status.authMethod || 'unknown';
        info.plan = status.subscriptionType || null;
      } catch { /* not signed in, or an older CLI */ }
      return info;
    });
    this.claudeInfo = { at: Date.now(), value };
    return value;
  }
}

// ---------------------------------------------------------------- helpers

function requireProject(url) {
  const project = url.searchParams.get('project') || '';
  if (!/^[\w-]{8,80}$/.test(project)) throw httpError(400, 'Missing project');
  return project;
}

function checkAttachments(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > 10) throw httpError(400, 'Attach at most 10 files.');
  return list.map((a) => {
    if (typeof a.data !== 'string' || typeof a.name !== 'string') throw httpError(400, 'An attachment could not be read.');
    if (a.image && !/^image\/(png|jpeg|gif|webp)$/.test(a.image)) throw httpError(400, 'Images must be PNG, JPEG, GIF or WebP.');
    return { name: a.name.slice(0, 120), image: a.image || null, data: a.data };
  });
}

function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(httpError(413, 'That is too large to send.')); req.destroy(); } else chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(httpError(400, 'Not valid JSON')); }
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------- start

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`SidePiper server ${VERSION}

  --host <address>   Address to listen on (default 127.0.0.1)
  --port <number>    Port to listen on (default 8765)
  --data <folder>    Where conversations and the access key are kept (default ~/.sidepiper)
  --claude <path>    The claude program to run (default: claude on the PATH)
  --show-key         Print the access key and exit`);
    return;
  }
  const server = new SidePiperServer(opts);
  if (opts.showKey) { console.log(server.key); return; }
  await server.listen();
  const claude = await server.claude();
  console.log(`SidePiper server ${VERSION} is listening on http://${opts.host}:${server.port}`);
  console.log(`Claude Code: ${claude.installed ? claude.version : 'NOT FOUND'}${claude.installed ? (claude.signedIn ? `, signed in (${claude.method})` : ', NOT SIGNED IN: run "claude" and sign in') : ''}`);
  console.log('Show the access key with: sidepiper-server --show-key');
  if (!['127.0.0.1', '::1', 'localhost'].includes(opts.host)) {
    console.log('Warning: this address can be reached by other machines without encryption. Put HTTPS in front of it (see the README).');
  }
  const stop = () => { server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });
module.exports = { SidePiperServer, parseArgs };
