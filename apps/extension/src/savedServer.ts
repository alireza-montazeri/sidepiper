import { AccessKeySchema } from '@sidepiper/protocol';
import * as vscode from 'vscode';
import * as z from 'zod';
import type { Credentials, ServerStore } from './connectionControl';

const SERVER_SECRET = 'sidepiper.server';
const LAST_ADDRESS = 'sidepiper.lastAddress';

/** One secret for both, so that a key can never be used with an address it wasn't entered for. */
const CredentialsSchema = z.object({ address: z.string(), key: AccessKeySchema.nullable() });

/** The server this computer uses. Every open window shares it. */
export class SavedServer implements ServerStore {
  readonly #secrets: vscode.SecretStorage;
  readonly #globalState: vscode.Memento;

  constructor({ secrets, globalState }: vscode.ExtensionContext) {
    this.#secrets = secrets;
    this.#globalState = globalState;
  }

  get lastAddress(): string {
    return z.string().catch('').parse(this.#globalState.get(LAST_ADDRESS));
  }

  async load(): Promise<Credentials | null> {
    try {
      const saved: unknown = JSON.parse((await this.#secrets.get(SERVER_SECRET)) ?? 'null');
      return CredentialsSchema.safeParse(saved).data ?? null;
    } catch {
      // VS Code can't decrypt it any more, for example after the system's own key store was reset.
      return null;
    }
  }

  async save(credentials: Credentials): Promise<void> {
    await this.#globalState.update(LAST_ADDRESS, credentials.address);
    await this.#secrets.store(SERVER_SECRET, JSON.stringify(credentials));
  }

  async forgetKey(): Promise<void> {
    await this.#secrets.delete(SERVER_SECRET);
  }

  onChange(listener: () => void): vscode.Disposable {
    return this.#secrets.onDidChange(({ key }) => {
      if (key === SERVER_SECRET) listener();
    });
  }
}
