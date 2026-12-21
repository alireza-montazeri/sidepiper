import { randomUUID } from 'node:crypto';
import { basename } from 'node:path/posix';
import * as vscode from 'vscode';
import type { ShownChange } from './changesControl';
import { urisOfTab } from './projectFolder';
import { visible } from './text/visible';
import { placeOf } from './workspace/projectFiles';

const SCHEME = 'sidepiper-change';

/**
 * Shows a change in VS Code's own before-and-after view. What isn't a file in the project comes from memory, as bytes, so
 * that pictures and any encoding work too. Nobody can edit it.
 */
export class ChangeView implements vscode.FileSystemProvider {
  readonly #held = new Map<string, Uint8Array>();
  readonly onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>().event;

  register(): vscode.Disposable {
    return vscode.Disposable.from(
      vscode.workspace.registerFileSystemProvider(SCHEME, this, { isCaseSensitive: true, isReadonly: true }),
      vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
        for (const uri of closed.flatMap(urisOfTab)) this.#held.delete(uri.toString());
      }),
    );
  }

  async show({ path, before, after, isText }: ShownChange): Promise<void> {
    const right = after instanceof Uint8Array || after === null ? this.#hold(path, after) : await this.#fileOrNothing(path, after.root);
    // VS Code shows a picture beside nothing as an error, so the side that is there shows alone.
    if (!isText && (before === null || after === null)) {
      await vscode.commands.executeCommand('vscode.open', before === null ? right : this.#hold(path, before));
      return;
    }
    await vscode.commands.executeCommand('vscode.diff', this.#hold(path, before), right, `${visible(basename(path))} (before and after Claude's change)`);
  }

  stat(uri: vscode.Uri): vscode.FileStat {
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: this.readFile(uri).length, permissions: vscode.FilePermission.Readonly };
  }

  readFile(uri: vscode.Uri): Uint8Array {
    const bytes = this.#held.get(uri.toString());
    // As when VS Code opens a view again after a restart.
    if (!bytes) throw vscode.FileSystemError.FileNotFound('This view is from before. Open it again from SidePiper.');
    return bytes;
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  readDirectory(): [string, vscode.FileType][] {
    return [];
  }

  createDirectory(): never {
    throw vscode.FileSystemError.NoPermissions();
  }

  writeFile(): never {
    throw vscode.FileSystemError.NoPermissions();
  }

  delete(): never {
    throw vscode.FileSystemError.NoPermissions();
  }

  rename(): never {
    throw vscode.FileSystemError.NoPermissions();
  }

  /** The name stays, because VS Code goes by it to choose colours, or its view for pictures. */
  #hold(path: string, bytes: Uint8Array | null): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${randomUUID()}/${path}` });
    this.#held.set(uri.toString(), bytes ?? new Uint8Array());
    return uri;
  }

  /** The user may have deleted the file since. */
  async #fileOrNothing(path: string, root: string): Promise<vscode.Uri> {
    const uri = vscode.Uri.file(placeOf(root, path));
    return vscode.workspace.fs.stat(uri).then(() => uri, () => this.#hold(path, null));
  }
}
