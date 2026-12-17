'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
const path = require('node:path');
const { Connection, parseServerUrl } = require('./lib/connection');
const { WorkspaceTools } = require('./lib/workspaceTools');
const { Changes } = require('./lib/changes');

const PROTOCOL = 1;
const URL_KEY = 'sidepiper.url';
const SECRET_KEY = 'sidepiper.accessKey';
const BEFORE = 'sidepiper-before';

class SidePiper {
  /** @param {vscode.ExtensionContext} context */
  constructor(context) {
    this.context = context;
    this.view = null;
    this.connection = null;
    this.status = 'disconnected';
    this.server = null;
    this.sessions = new Map();
    this.tab = 'code';
    this.model = 'sonnet';
    this.active = { chat: null, code: null };
    /** The conversation on screen. `queue` holds events that arrive while it is loading. */
    this.shown = { id: null, items: [], partial: '', rev: 0, queue: null };
    this.approvals = new Map();
    this.allowed = new Set();
    this.calls = new Map();
    this.notice = null;

    const folder = vscode.env.remoteName ? null : (vscode.workspace.workspaceFolders || []).find((f) => f.uri.scheme === 'file');
    this.folder = folder ? { name: folder.name, root: folder.uri.fsPath } : null;
    if (!this.folder) this.tab = 'chat';
    // Ties conversations to this computer and folder, so another window never carries out their file changes.
    this.project = crypto.createHash('sha256').update(`${vscode.env.machineId}\n${this.folder ? this.folder.root : ''}`).digest('hex').slice(0, 32);
    if (this.folder) {
      this.changes = new Changes((context.storageUri || context.globalStorageUri).fsPath);
      this.tools = new WorkspaceTools(this.folder.root, {
        approve: (request) => this.approve(request),
        askBeforeEdits: () => vscode.workspace.getConfiguration('sidepiper').get('askBeforeEdits', false),
        hasUnsavedChanges: (file) => vscode.workspace.textDocuments.some((d) => d.isDirty && d.uri.scheme === 'file' && samePath(d.uri.fsPath, file)),
        onChange: (sessionId, rel, before, after) => { this.changes.record(sessionId, rel, before, after); this.postState(); },
        onApps: () => this.postState(),
      });
    }
  }

  // ---- connection

  async restore() {
    const url = this.context.globalState.get(URL_KEY);
    const key = await this.context.secrets.get(SECRET_KEY);
    if (url && key) this.openConnection(url, key);
  }

  async connect(url, key) {
    this.setNotice(null);
    let target;
    try {
      target = parseServerUrl(url);
      if (!String(key || '').trim()) throw new Error('Enter the access key.');
      this.status = 'connecting';
      this.postState();
      const health = await new Connection({ url: target.href, key: key.trim(), project: this.project }).call('GET', '/v1/health');
      if (health.name !== 'sidepiper') throw new Error('That address answered, but it is not a SidePiper server.');
      if (health.protocol !== PROTOCOL) throw new Error('The server runs a different version of SidePiper. Update the server and this extension.');
    } catch (error) {
      this.status = 'disconnected';
      this.setNotice(error.message);
      return;
    }
    await this.context.globalState.update(URL_KEY, target.href);
    await this.context.secrets.store(SECRET_KEY, key.trim());
    this.openConnection(target.href, key.trim());
  }

  openConnection(url, key) {
    if (this.connection) this.connection.close();
    const connection = new Connection({ url, key, project: this.project });
    this.connection = connection;
    this.unencrypted = parseServerUrl(url).unencrypted;
    this.host = new URL(url).host;
    this.status = 'connecting';
    connection.on('status', (status) => {
      if (this.connection !== connection) return;
      if (status === 'refused') {
        this.disconnect('The server no longer accepts this access key. Enter the new one.');
        return;
      }
      this.status = status;
      if (status === 'connected') this.checkServer();
      this.postState();
    });
    connection.on('event', (event) => { if (this.connection === connection) this.onEvent(event); });
    connection.open();
    this.postState();
  }

  async checkServer() {
    try { this.server = await this.connection.call('GET', '/v1/health'); } catch { return; }
    this.postState();
  }

  async disconnect(reason = null) {
    if (this.connection) this.connection.close();
    this.connection = null;
    this.status = 'disconnected';
    this.server = null;
    this.sessions.clear();
    this.active = { chat: null, code: null };
    this.show(null);
    for (const id of [...this.approvals.keys()]) this.decide(id, 'no');
    await this.context.secrets.delete(SECRET_KEY);
    this.setNotice(reason);
  }

  // ---- events from the server

  onEvent(event) {
    switch (event.type) {
      case 'hello':
        this.sessions = new Map(event.sessions.map((s) => [s.id, s]));
        for (const tab of ['chat', 'code']) if (this.active[tab] && !this.sessions.has(this.active[tab])) this.active[tab] = null;
        this.load();
        this.postState();
        return;
      case 'session':
        this.sessions.set(event.session.id, event.session);
        this.onShown(event);
        this.postState();
        return;
      case 'session_deleted':
        this.sessions.delete(event.sessionId);
        for (const tab of ['chat', 'code']) if (this.active[tab] === event.sessionId) this.active[tab] = null;
        if (this.shown.id === event.sessionId) this.show(null);
        this.postState();
        return;
      case 'tool_call': this.onToolCall(event); return;
      case 'tool_cancel':
        this.decide(event.callId, 'no');
        if (this.tools) this.tools.cancel(event.callId);
        return;
      default: this.onShown(event);
    }
  }

  onShown(event) {
    const { shown } = this;
    if (event.sessionId !== shown.id) return;
    if (shown.queue) { shown.queue.push(event); return; }
    if (event.rev <= shown.rev) return;
    shown.rev = event.rev;
    if (event.type === 'item') {
      shown.items[event.index] = event.item;
      if (event.item.kind === 'assistant') shown.partial = '';
      this.post({ type: 'item', index: event.index, item: event.item });
    } else if (event.type === 'delta') {
      shown.partial += event.text;
      this.post({ type: 'delta', text: event.text });
    }
  }

  async onToolCall(event) {
    // The server offers unanswered calls again after a reconnect. Never carry one out twice.
    const known = this.calls.get(event.callId);
    if (known) { if (known.result) this.sendResult(event, known.result); return; }
    const entry = { result: null };
    this.calls.set(event.callId, entry);
    if (this.calls.size > 2000) this.calls.delete(this.calls.keys().next().value);
    entry.result = this.tools ? await this.tools.run(event) : { text: 'No project folder is open.', isError: true };
    this.sendResult(event, entry.result);
  }

  sendResult({ sessionId, callId }, result) {
    if (!this.connection) return;
    // If this fails the connection is down, and the server asks again when it is back.
    this.connection.call('POST', '/v1/tool-results', { sessionId, callId, ...result }).catch(() => {});
  }

  // ---- approvals

  approve(request) {
    if (request.kind === 'command' && this.allowed.has(`${request.sessionId}\n${request.detail}`)) return Promise.resolve(true);
    return new Promise((resolve) => {
      this.approvals.set(request.callId, { ...request, resolve });
      this.postState();
      if (!this.view || !this.view.visible) {
        vscode.window.showInformationMessage(`SidePiper needs your OK: ${request.title.toLowerCase()}.`, 'Review').then((choice) => {
          if (!choice || !this.sessions.has(request.sessionId)) return;
          this.openSession(request.sessionId);
          vscode.commands.executeCommand('sidepiper.panel.focus');
        });
      }
    });
  }

  decide(callId, answer) {
    const request = this.approvals.get(callId);
    if (!request) return;
    this.approvals.delete(callId);
    if (answer === 'always' && request.kind === 'command') this.allowed.add(`${request.sessionId}\n${request.detail}`);
    request.resolve(answer === 'yes' || answer === 'always');
    this.postState();
  }

  // ---- conversations

  show(id) {
    this.shown = { id, items: [], partial: '', rev: 0, queue: null };
    this.postItems();
  }

  /** Loads the conversation that the current tab should show. */
  async load() {
    const id = this.tab === 'agents' ? null : this.active[this.tab];
    if (!id) { if (this.shown.id) this.show(null); return; }
    if (this.shown.id !== id) this.show(id);
    const { shown } = this;
    shown.queue = [];
    try {
      const data = await this.connection.call('GET', `/v1/sessions/${id}?project=${this.project}`);
      if (this.shown !== shown) return;
      Object.assign(shown, { items: data.history, partial: data.partial, rev: data.rev });
      this.postItems();
    } catch (error) {
      if (this.shown === shown && this.status === 'connected') this.setNotice(error.message);
    }
    const queued = shown.queue || [];
    shown.queue = null;
    for (const event of queued) this.onShown(event);
  }

  openSession(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.tab = session.mode;
    this.active[session.mode] = id;
    this.model = session.model;
    this.load();
    this.postState();
  }

  async send(text, attachments) {
    this.setNotice(null);
    const background = this.tab === 'agents';
    const mode = background ? 'code' : this.tab;
    if (mode === 'code' && !this.folder) { this.setNotice('Open a folder first (File > Open Folder), so there is a project to work on.'); return false; }
    try {
      let id = background ? null : this.active[mode];
      if (!id) {
        const { session } = await this.connection.call('POST', '/v1/sessions', {
          project: this.project, mode, model: this.model,
          env: { os: { win32: 'Windows', darwin: 'macOS' }[process.platform] || 'Linux', shell: process.platform === 'win32' ? 'cmd.exe' : 'sh', folder: this.folder ? this.folder.name : '' },
        });
        id = session.id;
        this.sessions.set(id, session);
        if (!background) {
          this.active[mode] = id;
          await this.load();
        }
      }
      await this.connection.call('POST', `/v1/sessions/${id}/messages?project=${this.project}`, { text, attachments, model: this.model });
      return true;
    } catch (error) {
      this.setNotice(error.message);
      return false;
    }
  }

  newConversation() {
    if (this.tab === 'agents') this.tab = 'code';
    this.active[this.tab] = null;
    this.show(null);
    this.postState();
  }

  async request(method, route) {
    try { await this.connection.call(method, `${route}?project=${this.project}`); } catch (error) { this.setNotice(error.message); }
  }

  async remove(id) {
    const session = this.sessions.get(id);
    const answer = await vscode.window.showWarningMessage(`Delete "${session ? session.title || 'New conversation' : 'this conversation'}"?`,
      { modal: true, detail: 'This removes the conversation from your server. Your project files stay as they are.' }, 'Delete');
    if (answer !== 'Delete') return;
    await this.request('DELETE', `/v1/sessions/${id}`);
    if (this.changes) this.changes.keep(id);
  }

  // ---- file changes

  async compare(rel) {
    const id = this.shown.id;
    const before = this.changes && this.changes.before(id, rel);
    if (before === undefined) return;
    const old = vscode.Uri.from({ scheme: BEFORE, path: `/${rel}`, query: id });
    const entry = this.changes.list(id).find((c) => c.path === rel);
    const now = entry.kind === 'deleted' ? vscode.Uri.from({ scheme: BEFORE, path: `/${rel}`, query: '' }) : vscode.Uri.file(path.join(this.folder.root, rel));
    await vscode.commands.executeCommand('vscode.diff', old, now, `${path.basename(rel)} (before and after)`, { preview: true });
  }

  async undo() {
    const id = this.shown.id;
    const files = this.changes ? this.changes.list(id) : [];
    if (!files.length) return;
    const edited = this.changes.editedSince(id, this.folder.root);
    const detail = edited.length
      ? `These files were changed again after Claude edited them, and those later changes will be lost too:\n${edited.join('\n')}`
      : 'Every file goes back to how it was before this conversation changed it.';
    const answer = await vscode.window.showWarningMessage(`Undo Claude's changes to ${files.length === 1 ? '1 file' : `${files.length} files`}?`, { modal: true, detail }, 'Undo');
    if (answer !== 'Undo') return;
    this.changes.undo(id, this.folder.root);
    this.postState();
  }

  // ---- the panel

  /** @param {vscode.WebviewView} view */
  resolveWebviewView(view) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = crypto.randomBytes(16).toString('base64');
    const uri = (name) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, name));
    view.webview.onDidReceiveMessage((message) => this.onMessage(message));
    view.onDidDispose(() => { this.view = null; });
    view.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${uri('panel.css')}">
<title>SidePiper</title>
</head>
<body><div id="app"></div><script nonce="${nonce}" src="${uri('panel.js')}"></script></body>
</html>`;
  }

  onMessage(m) {
    switch (m.type) {
      case 'ready': this.postState(); this.postItems(); break;
      case 'connect': this.connect(m.url, m.key); break;
      case 'tab':
        if (!['chat', 'code', 'agents'].includes(m.tab)) break;
        this.tab = m.tab;
        this.notice = null;
        if (this.sessions.has(this.active[this.tab])) this.model = this.sessions.get(this.active[this.tab]).model;
        this.load();
        this.postState();
        break;
      case 'model': this.model = m.model; this.postState(); break;
      case 'send': this.send(String(m.text || ''), m.attachments || []).then((ok) => this.post({ type: 'sent', ok })); break;
      case 'stop': if (this.shown.id) this.request('POST', `/v1/sessions/${this.shown.id}/stop`); break;
      case 'new': this.newConversation(); break;
      case 'open': this.openSession(m.id); break;
      case 'delete': this.remove(m.id); break;
      case 'decide': this.decide(m.id, m.answer); break;
      case 'compare': this.compare(m.path); break;
      case 'undo': this.undo(); break;
      case 'keep': if (this.changes) { this.changes.keep(this.shown.id); this.postState(); } break;
      case 'openApp': {
        const app = this.tools && this.tools.apps.get(m.id);
        if (app && app.url) vscode.env.openExternal(vscode.Uri.parse(app.url));
        break;
      }
      case 'stopApp': if (this.tools) this.tools.stopApp(m.id); break;
      case 'openFolder': vscode.commands.executeCommand('workbench.action.files.openFolder'); break;
      case 'link': if (/^https?:\/\//.test(m.url)) vscode.env.openExternal(vscode.Uri.parse(m.url)); break;
    }
  }

  setNotice(text) { this.notice = text; this.postState(); }
  post(message) { if (this.view) this.view.webview.postMessage(message); }
  postItems() { this.post({ type: 'items', id: this.shown.id, items: this.shown.items, partial: this.shown.partial }); }

  snapshot() {
    const waiting = new Set([...this.approvals.values()].map((a) => a.sessionId));
    const id = this.shown.id;
    return {
      type: 'state', status: this.status, host: this.host, unencrypted: Boolean(this.unencrypted), notice: this.notice,
      savedUrl: this.context.globalState.get(URL_KEY) || '', server: this.server && { claude: this.server.claude, models: this.server.models },
      folder: this.folder && this.folder.name, tab: this.tab, model: this.model, shown: id,
      sessions: [...this.sessions.values()].filter((s) => s.title).sort((a, b) => b.updated - a.updated).map((s) => ({ ...s, waiting: waiting.has(s.id) })),
      working: Boolean(id && this.sessions.get(id) && this.sessions.get(id).status === 'working'),
      approvals: [...this.approvals.values()].filter((a) => a.sessionId === id).map(({ callId, kind, title, detail }) => ({ id: callId, kind, title, detail })),
      changes: id && this.changes ? this.changes.list(id) : [],
      apps: this.tools ? [...this.tools.apps.values()].filter((a) => a.running).map(({ id: appId, command, url }) => ({ id: appId, command, url })) : [],
    };
  }

  postState() {
    vscode.commands.executeCommand('setContext', 'sidepiper.connected', Boolean(this.connection));
    if (this.view) {
      const count = this.approvals.size;
      this.view.badge = count ? { value: count, tooltip: `${count} waiting for your OK` } : undefined;
    }
    this.post(this.snapshot());
  }

  dispose() {
    if (this.connection) this.connection.close();
    if (this.tools) this.tools.dispose();
  }
}

const samePath = (a, b) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());

function activate(context) {
  const app = new SidePiper(context);
  context.subscriptions.push(
    app,
    vscode.window.registerWebviewViewProvider('sidepiper.panel', app, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(BEFORE, {
      provideTextDocumentContent: (uri) => (uri.query && app.changes && app.changes.before(uri.query, uri.path.slice(1))) || '',
    }),
    vscode.commands.registerCommand('sidepiper.open', () => vscode.commands.executeCommand('sidepiper.panel.focus')),
    vscode.commands.registerCommand('sidepiper.newConversation', () => app.newConversation()),
    vscode.commands.registerCommand('sidepiper.disconnect', () => app.disconnect()),
  );
  app.restore();
  return context.extensionMode === vscode.ExtensionMode.Test ? app : undefined;
}

module.exports = { activate, deactivate() {} };
