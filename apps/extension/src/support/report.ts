import type { LastRequest } from '@sidepiper/protocol';
import type { ClaudeState } from '../connection/connection';
import type { AddressKind } from '../connection/serverAddress';
import type { ConnectionView } from '../panel/messages';
import type { LoggedProblem, ProblemPlace } from './problemLog';

/**
 * Only what helps to find a fault. Left out on purpose: the access key, the server's address, the folder's name and
 * path, messages, files, account details, and every text from a problem or from Claude, because those can hold any of
 * the others. Whoever helps can ask for what they need.
 */
export interface SupportDetails {
  /** Milliseconds since 1970. */
  readonly made: number;
  readonly extension: string;
  readonly server: string | null;
  readonly protocol: number;
  readonly vsCode: string;
  /** Such as "win32 10.0.26300 x64". */
  readonly system: string;
  readonly connection: ConnectionView['status'];
  readonly address: AddressKind | null;
  readonly claude: ClaudeState | null;
  readonly conversations: readonly { readonly tab: 'Chat' | 'Code'; readonly id: string; readonly lastRequest: LastRequest | null }[];
  readonly problems: readonly LoggedProblem[];
}

const CONNECTION: Record<ConnectionView['status'], string> = {
  notConnected: 'not connected',
  connecting: 'connecting',
  connected: 'connected',
  reconnecting: 'reconnecting',
  stopped: 'stopped trying',
};

const CLAUDE: Record<ClaudeState['state'], string> = {
  notInstalled: 'not installed',
  signedOut: 'not signed in',
  signedIn: 'signed in',
  unknown: "the server couldn't check",
  unchecked: "SidePiper couldn't check",
};

const PLACES: Record<ProblemPlace, string> = {
  connection: 'the connection',
  connectForm: 'the Connect form',
  chat: 'Chat',
  code: 'Code',
  agents: 'Agents',
  reply: 'a reply',
};

/** Plain text, so that the user can read all of it before passing it on. */
export function supportReport(details: SupportDetails): string {
  const { claude } = details;
  const lines = [
    'SidePiper details for support',
    `Made: ${new Date(details.made).toISOString()}`,
    `Extension: ${details.extension}`,
    `Server: ${versionOf(details.server)}`,
    `Protocol: ${String(details.protocol)}`,
    `Claude Code: ${versionOf(claude && 'version' in claude ? claude.version : null)}`,
    `VS Code: ${details.vsCode}`,
    `System: ${details.system}`,
    `Connection: ${CONNECTION[details.connection]}`,
    `Address: ${details.address ?? 'none'}`,
    `Claude: ${claude ? CLAUDE[claude.state] : 'unknown'}`,
  ];
  if (claude?.state === 'signedIn') {
    lines.push(`Billing: ${claude.billing}`);
    const ends = claude.signInEnds;
    lines.push(`Sign-in ends: ${ends ? `between ${day(ends.earliest)} and ${day(ends.latest)}` : 'not given'}`);
  }
  for (const { tab, id, lastRequest } of details.conversations) lines.push(`${tab}: ${id}, last request ${lastRequest ?? 'unknown'}`);
  if (details.problems.length === 0) lines.push('Problems: none');
  else {
    lines.push('Problems, newest first:');
    for (const { at, kind, actor, place, fault } of details.problems) {
      const about = fault ? ` (${fault.tool ?? "a tool SidePiper doesn't have"}, ${fault.code ?? 'no code'})` : '';
      lines.push(`  ${new Date(at).toISOString()}  ${kind}, ${actor}, in ${PLACES[place]}${about}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Numbers with dots, and perhaps a label such as "-beta.2". Both come from the server, which could put an address, a name
 * or a part of its own into the text the user passes on.
 */
const VERSION = /^\d{1,9}(\.\d{1,9}){1,3}([-+][0-9A-Za-z.-]{1,40})?$/;

function versionOf(version: string | null): string {
  return version !== null && VERSION.test(version) ? version : 'unknown';
}

function day(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}
