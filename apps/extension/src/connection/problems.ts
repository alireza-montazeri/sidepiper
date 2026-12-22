import type { Actor } from '@sidepiper/protocol';
import type { ServerAddress } from './serverAddress';

/** Something that went wrong, written for the user. A raw error code never belongs in it. */
export interface Problem {
  /** What happened. */
  readonly summary: string;
  /** What to do about it. */
  readonly nextStep: string;
  /** What to correct in the Connect form, when that could solve it. */
  readonly field: 'address' | 'key' | null;
  /** Who has to do something about it. */
  readonly actor: Actor;
  /** Names it in the details for support, which leave out the words because they can name the server. */
  readonly kind: string;
  /** Set when trying again can't help until somebody changes something. */
  readonly final?: true;
}

/** Carries a problem to where it is shown. */
export class ProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.summary);
  }
}

const EXAMPLES = 'my-server.com or 192.168.1.20:8765';

export const addressMissing = (): Problem => ({
  summary: 'Enter the server address.',
  nextStep: `It looks like ${EXAMPLES}.`,
  field: 'address',
  actor: 'user',
  kind: 'addressMissing',
});

export const addressUnusable = (): Problem => ({
  summary: "SidePiper can't use that address.",
  nextStep: `Type it like ${EXAMPLES}.`,
  field: 'address',
  actor: 'user',
  kind: 'addressUnusable',
});

export const addressOfAnotherKind = (): Problem => ({
  summary: "SidePiper can't use that kind of address.",
  nextStep: 'Type one that starts with https://.',
  field: 'address',
  actor: 'user',
  kind: 'addressOfAnotherKind',
});

export const addressMissesSlash = (): Problem => ({
  summary: 'A slash is missing near the start of the address.',
  nextStep: 'Type https:// with two slashes, then the rest.',
  field: 'address',
  actor: 'user',
  kind: 'addressMissesSlash',
});

export const addressWithSignIn = (): Problem => ({
  summary: 'The address contains a user name or password.',
  nextStep: 'Leave out everything up to the @. SidePiper only needs the address and the access key.',
  field: 'address',
  actor: 'user',
  kind: 'addressWithSignIn',
});

export const addressNotEncrypted = (url: URL): Problem => ({
  summary: "That address isn't encrypted, so others could read your access key on its way.",
  nextStep: `Use https://${url.host} instead.`,
  field: 'address',
  actor: 'user',
  kind: 'addressNotEncrypted',
});

export const addressMaybeLocal = (url: URL): Problem => ({
  summary: `SidePiper can't tell whether "${url.hostname}" is on your own network.`,
  nextStep: 'Type its IP address instead, such as 192.168.1.20:8765. If the server has a certificate, put https:// in front of the name.',
  field: 'address',
  actor: 'user',
  kind: 'addressMaybeLocal',
});

export const keyMissing = (): Problem => ({
  summary: 'Enter the access key.',
  nextStep: 'You get it from whoever set up the server.',
  field: 'key',
  actor: 'user',
  kind: 'keyMissing',
});

export const keyMalformed = (): Problem => ({
  summary: "That isn't a complete access key.",
  nextStep: 'Copy the whole key again. It has 43 letters, digits, dashes and underscores, without spaces.',
  field: 'key',
  actor: 'user',
  kind: 'keyMalformed',
});

export const keyRefused = (): Problem => ({
  summary: "The server didn't accept this access key.",
  nextStep: 'Check the key and enter it again. If it was changed on the server, ask for the new one.',
  field: 'key',
  actor: 'user',
  kind: 'keyRefused',
  final: true,
});

export const serverNotFound = ({ name }: ServerAddress): Problem => ({
  summary: `SidePiper couldn't find ${name}.`,
  nextStep: 'Check the spelling of the address, and your internet connection.',
  field: 'address',
  actor: 'user',
  kind: 'serverNotFound',
});

export const nothingListening = ({ url, name }: ServerAddress): Problem => ({
  summary: `SidePiper isn't running at ${name}.`,
  nextStep:
    url.startsWith('http:') && new URL(url).port === ''
      ? `The address may need the server's port at the end, such as ${new URL(url).host}:8765. If it does have one, check that the server is started.`
      : 'Check that the server is started, and that the address is right.',
  field: 'address',
  actor: 'user',
  kind: 'nothingListening',
});

export const noAnswer = ({ name }: ServerAddress): Problem => ({
  summary: `${name} didn't answer.`,
  nextStep: 'The server may be switched off, or a firewall may be blocking it. Check that it is on, and that the address is right.',
  field: 'address',
  actor: 'owner',
  kind: 'noAnswer',
});

export const unreachable = ({ name }: ServerAddress): Problem => ({
  summary: `SidePiper couldn't reach ${name}.`,
  nextStep: 'Check the address and your internet connection, then try again.',
  field: 'address',
  actor: 'user',
  kind: 'unreachable',
});

export const notSecure = ({ name }: ServerAddress): Problem => ({
  summary: `SidePiper couldn't connect securely to ${name}. Its certificate is missing or not valid.`,
  nextStep: "Ask whoever set up the server to fix it. Your access key wasn't sent.",
  field: null,
  actor: 'owner',
  kind: 'notSecure',
});

export const notEncrypted = ({ name }: ServerAddress): Problem => ({
  summary: `${name} doesn't offer an encrypted connection.`,
  nextStep: 'Check the address. If the server is on your own network, type its IP address and port without https://.',
  field: 'address',
  actor: 'user',
  kind: 'notEncrypted',
});

export const serverOff = ({ name }: ServerAddress): Problem => ({
  summary: `The SidePiper server at ${name} is off or can't be reached.`,
  nextStep: 'Check that it is started, and that its computer is on and has internet.',
  field: null,
  actor: 'owner',
  kind: 'serverOff',
});

export const notSidePiper = ({ name }: ServerAddress): Problem => ({
  summary: `Something answered at ${name}, but it isn't SidePiper.`,
  nextStep: 'Check the address. If it is right, a sign-in page or firewall in front of the server may be blocking SidePiper.',
  field: 'address',
  actor: 'user',
  kind: 'notSidePiper',
});

export const serverOutdated = (): Problem => ({
  summary: "The server and this extension are different versions, and can't work together.",
  nextStep: 'Update the server, then connect again.',
  field: null,
  actor: 'owner',
  kind: 'serverOutdated',
  final: true,
});

export const extensionOutdated = (): Problem => ({
  ...serverOutdated(),
  nextStep: 'Update the SidePiper extension in VS Code, then connect again.',
  actor: 'user',
  kind: 'extensionOutdated',
});

export const noLiveEvents = ({ name }: ServerAddress): Problem => ({
  summary: `${name} answers, but live updates don't arrive.`,
  nextStep: 'Something in between holds them back. A Cloudflare quick tunnel does this, so use a named tunnel or Caddy for the server.',
  field: null,
  actor: 'owner',
  kind: 'noLiveEvents',
});

export const notConnected = (): Problem => ({
  summary: "SidePiper isn't connected to a server.",
  nextStep: 'Connect to your server, then try again.',
  field: null,
  actor: 'user',
  kind: 'notConnected',
});

/** Node.js gives a whole request five minutes to arrive, and then answers 408 by itself. */
export const uploadTooSlow = (): Problem => ({
  summary: 'Your message took too long to reach the server, so the server stopped waiting for it.',
  nextStep: 'Remove some pictures, or send them in another message, then send it again.',
  field: null,
  actor: 'user',
  kind: 'uploadTooSlow',
});

export const serverFault = ({ name }: ServerAddress): Problem => ({
  summary: `The SidePiper server at ${name} ran into a problem.`,
  nextStep: 'Try again. If it keeps happening, restart the server and look at what it prints.',
  field: null,
  actor: 'user',
  kind: 'serverFault',
});
