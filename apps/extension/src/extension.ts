import { join } from 'node:path';
import { isFullModelName } from '@sidepiper/protocol';
import * as vscode from 'vscode';
import { ChangeView } from './changeView';
import type { ExtensionMessage } from './panel/messages';
import { PanelView } from './panel/panelView';
import { openProject } from './project';
import { askBeforeEveryChange, hasUnsavedChanges, onAskBeforeEveryChange, onProjectFolderChange, projectFolder, setAskBeforeEveryChange } from './projectFolder';
import { SavedConversation, savedGlobally, savedInWorkspace } from './savedConversation';
import { SavedServer } from './savedServer';
import { SidePiper } from './sidePiper';
import { visible } from './text/visible';
import { isThisComputer } from './thisComputer';
import { Changes } from './workspace/changes';
import { HandledCalls } from './workspace/handledCalls';

/** What the connection view is told of the conversations, which it doesn't show. */
const NO_CHANGES = { chat: { entries: null, draft: null }, code: { entries: null, draft: null }, agents: { draft: null } } satisfies Extract<ExtensionMessage, { type: 'state' }>['changes'];

/** VS Code makes a command that shows it for every view. */
const SHOW_CHAT = 'sidepiper.panel.focus';
const SHOW_CONNECTION = 'sidepiper.connection.focus';

/** The SidePiper of this window, once it has started. */
let running: SidePiper | null = null;

/** Returns at once. VS Code waits for this while it starts, so nothing slow may hold it up. */
export function activate(context: vscode.ExtensionContext): void {
  const connectionView = new PanelView({
    extensionUri: context.extensionUri,
    shows: 'connection',
    onMessage: (message) => running?.receive(message, 'connection'),
  });
  const panel = new PanelView({
    extensionUri: context.extensionUri,
    shows: 'chat',
    // Until SidePiper has started, the panel shows that it is starting.
    onMessage: (message) => running?.receive(message),
    onHidden: () => running?.panelHidden(),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('sidepiper.panel', panel),
    vscode.window.registerWebviewViewProvider('sidepiper.connection', connectionView),
    vscode.commands.registerCommand('sidepiper.open', () => vscode.commands.executeCommand(SHOW_CHAT)),
    vscode.commands.registerCommand('sidepiper.openConnection', () => vscode.commands.executeCommand(SHOW_CONNECTION)),
    vscode.commands.registerCommand('sidepiper.disconnect', () => running && disconnect(running)),
    vscode.commands.registerCommand('sidepiper.copyDetails', () => {
      if (running) running.copyDetails();
      else void vscode.window.showInformationMessage('SidePiper is still starting. Try again in a moment.');
    }),
  );

  start(context, panel, connectionView).then(
    (started) => {
      running = started;
      started.showAll();
    },
    () => {
      void vscode.window.showErrorMessage('SidePiper couldn\'t start. Run "Developer: Reload Window" to try again.');
    },
  );
}

async function start(context: vscode.ExtensionContext, panel: PanelView, connectionView: PanelView): Promise<SidePiper> {
  const project = await openProject(context);
  // VS Code has no folder of its own for a window without a project, but then Claude can't change anything either.
  const storage = (context.storageUri ?? context.globalStorageUri).fsPath;
  const handledCalls = await HandledCalls.open(join(storage, 'handled-calls.json'));
  if (handledCalls.wasDamaged) {
    void vscode.window.showWarningMessage(
      "SidePiper couldn't read its note of what Claude did in this folder, so it set the note aside. If Claude was in the middle of a change or a command, it is told that the result is unknown. Check your files before you go on.",
    );
  }
  const changeView = new ChangeView();
  context.subscriptions.push(changeView.register());
  const sidePiper = new SidePiper({
    project,
    folder: projectFolder,
    hasUnsavedChanges,
    askBeforeEveryChange,
    setAskBeforeEveryChange: (asks) => {
      setAskBeforeEveryChange(asks).catch(() => {
        void vscode.window
          .showErrorMessage("VS Code couldn't save your choice, so nothing changed. Its settings file may have a mistake in it, or be write-protected. Correct that, then choose again.", 'Open settings file')
          .then((choice) => choice && vscode.commands.executeCommand('workbench.action.openSettingsJson'));
      });
    },
    changes: await Changes.open(join(storage, 'changes')),
    handledCalls,
    servers: new SavedServer(context),
    kept: {
      chat: { conversation: new SavedConversation(context, 'sidepiper.lastConversation'), drafts: savedInWorkspace(context, 'sidepiper.drafts', {}) },
      code: {
        conversation: new SavedConversation(context, 'sidepiper.lastCodeConversation'),
        drafts: savedInWorkspace(context, 'sidepiper.codeDrafts', {}),
      },
      agents: {
        conversation: new SavedConversation(context, 'sidepiper.agentsPending'),
        drafts: savedInWorkspace(context, 'sidepiper.agentsDrafts', {}),
      },
    },
    openRequests: savedInWorkspace(context, 'sidepiper.openRequests', null),
    lastChoice: { model: savedGlobally(context, 'sidepiper.lastModel', null), effort: savedGlobally(context, 'sidepiper.lastEffort', null) },
    billingSeen: savedGlobally<unknown>(context, 'sidepiper.billingSeen', null),
    post: (message) => {
      panel.post(message);
      if (message.type === 'state') connectionView.post({ ...message, changes: NO_CHANGES });
    },
    openLink: (url) => {
      void openLink(url);
    },
    openAddress: (url) => {
      void vscode.env.openExternal(vscode.Uri.parse(url, true));
    },
    openFolder: () => {
      void vscode.commands.executeCommand('vscode.openFolder');
    },
    manageTrust: () => {
      void vscode.commands.executeCommand('workbench.trust.manage');
    },
    showConnection: () => {
      void vscode.commands.executeCommand(SHOW_CONNECTION);
    },
    openChat: () => {
      void vscode.commands.executeCommand(SHOW_CHAT);
    },
    openSettings: () => {
      void vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`);
    },
    askToDisconnect: () => {
      void disconnect(sidePiper);
    },
    onServerChange: () => {
      void vscode.commands.executeCommand('setContext', 'sidepiper.hasServer', sidePiper.serverName !== null);
    },
    confirm: async ({ message, detail, action }) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action,
    askModelName: async () => {
      const typed = await vscode.window.showInputBox({
        title: 'Another model for Claude',
        prompt: "The model's full name, as Anthropic writes it. Some models cost extra.",
        placeHolder: 'claude-opus-4-8',
        validateInput: (name) => (name.trim() === '' || isFullModelName(name.trim()) ? null : 'A full name starts with "claude-" and has only small letters, numbers and dashes, such as claude-opus-4-8.'),
      });
      const name = (typed ?? '').trim();
      return name === '' ? null : name;
    },
    choose: async ({ message, detail, actions }) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, ...actions)) ?? null,
    showWaiting: (count) => {
      panel.setWaiting(count);
      // Its icon is always on screen, and the side bar with the chat may be closed.
      connectionView.setWaiting(count);
    },
    tellWaiting: (conversation) => {
      void vscode.window.showInformationMessage('Claude is waiting for your answer in SidePiper.', 'Show').then((choice) => {
        if (choice !== 'Show') return;
        sidePiper.reveal(conversation);
        void vscode.commands.executeCommand(SHOW_CHAT);
      });
    },
    vsCodeVersion: vscode.version,
    copyDetails: (report) => {
      void copyDetails(report);
    },
    showChange: (change) => {
      changeView.show(change).catch(() => {
        void vscode.window.showErrorMessage("VS Code couldn't show this change. Open the file itself to look at it.");
      });
    },
  });
  context.subscriptions.push(
    new vscode.Disposable(() => {
      void sidePiper.close();
    }),
    onProjectFolderChange(() => {
      sidePiper.folderChanged();
    }),
    onAskBeforeEveryChange(() => {
      sidePiper.acceptChanged();
    }),
  );
  await sidePiper.start();
  return sidePiper;
}

/**
 * VS Code waits for this as the window closes or reloads, for a few seconds, so that no command or app that SidePiper
 * started is left running.
 */
export async function deactivate(): Promise<void> {
  await running?.close();
}

/**
 * VS Code shows the whole address and asks before it opens a web page, except one on this computer, which it trusts. A
 * reply can hide such an address behind harmless words, so SidePiper asks about those itself (D-26).
 */
async function openLink(url: string): Promise<void> {
  if (isThisComputer(new URL(url).hostname)) {
    const answer = await vscode.window.showWarningMessage(
      `Open ${visible(url)}?`,
      { modal: true, detail: 'This address is on your own computer. Open it only if you expected Claude to link to it.' },
      'Open',
    );
    if (answer !== 'Open') return;
  }
  await vscode.env.openExternal(vscode.Uri.parse(url, true));
}

/** Asks first, because the user may not have the key any more. */
async function disconnect(sidePiper: SidePiper): Promise<void> {
  if (sidePiper.serverName === null) return;
  const answer = await vscode.window.showWarningMessage(
    `Disconnect from ${sidePiper.serverName}?`,
    { modal: true, detail: 'SidePiper forgets this server in every VS Code window. Nothing on the server changes.' },
    'Disconnect',
  );
  if (answer !== 'Disconnect') return;
  try {
    await sidePiper.disconnect();
  } catch {
    void vscode.window.showErrorMessage("VS Code couldn't forget the server, so SidePiper is still connected. Try Disconnect again.");
  }
}

/** Only to the clipboard: the user decides where it goes, after reading it. */
async function copyDetails(report: string): Promise<void> {
  try {
    await vscode.env.clipboard.writeText(report);
  } catch {
    void vscode.window.showErrorMessage("SidePiper couldn't copy the details. Try again, or reload the window.");
    return;
  }
  void vscode.window.showInformationMessage(
    'Details for support copied. Paste them where you ask for help. They leave out your access key, the server address, your folder, your messages and files, and your account.',
  );
}
