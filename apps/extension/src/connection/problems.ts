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

const EXAMPLE = 'alex@203.0.113.10';

/** What the user can type in a terminal to do the same as SidePiper, where ssh can ask and explain. */
const sshCommand = ({ ssh, name }: ServerAddress) => (ssh ? `ssh ${ssh.port === null ? '' : `-p ${ssh.port} `}${ssh.destination}` : `ssh ${name}`);

export const addressMissing = (): Problem => ({
  summary: 'Enter the server address.',
  nextStep: `It is the name you sign in to the server with, an @, and its address, such as ${EXAMPLE}.`,
  field: 'address',
  actor: 'user',
  kind: 'addressMissing',
});

export const addressUnusable = (): Problem => ({
  summary: "SidePiper can't use that address.",
  nextStep: `Type it like ${EXAMPLE}. If SSH has a port of its own there, add it, such as ${EXAMPLE}:2222.`,
  field: 'address',
  actor: 'user',
  kind: 'addressUnusable',
});

export const addressOfWebsite = (): Problem => ({
  summary: 'SidePiper connects with SSH, not to a web address.',
  nextStep: `Type the name you sign in to the server with, an @, and its address, such as ${EXAMPLE}.`,
  field: 'address',
  actor: 'user',
  kind: 'addressOfWebsite',
});

export const addressWithPassword = (): Problem => ({
  summary: 'The address contains a password.',
  nextStep: 'Leave it out. SidePiper signs in with your SSH key.',
  field: 'address',
  actor: 'user',
  kind: 'addressWithPassword',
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

/** Only for a server on this computer. */
export const nothingListening = ({ name }: ServerAddress): Problem => ({
  summary: `SidePiper isn't running at ${name}.`,
  nextStep: 'Check that the server is started on this computer, and that the port at the end of the address is right.',
  field: 'address',
  actor: 'user',
  kind: 'nothingListening',
});

/** SSH got there, but nothing answered at SidePiper's port. */
export const notRunning = (server: ServerAddress): Problem => ({
  summary: `SidePiper isn't running on ${server.name}.`,
  nextStep: `Sign in there with "${sshCommand(server)}" in a terminal, and run "sidepiper restart".`,
  field: null,
  actor: 'owner',
  kind: 'notRunning',
});

export const notSetUp = (server: ServerAddress): Problem => ({
  summary: `SidePiper isn't set up in this account of the server, ${server.name}.`,
  nextStep: 'Use the account that SidePiper was installed for, or install it on the server first.',
  field: 'address',
  actor: 'user',
  kind: 'notSetUp',
});

export const otherAccount = ({ name }: ServerAddress): Problem => ({
  summary: `The SidePiper on this server belongs to another account than ${name}.`,
  nextStep: 'Use the account that SidePiper was installed for.',
  field: 'address',
  actor: 'user',
  kind: 'otherAccount',
});

export const sshMissing = (): Problem => ({
  summary: 'This computer has no SSH program, which SidePiper connects with.',
  nextStep: 'On Windows, open Settings, search for "Optional features", and add "OpenSSH Client". On other systems, install OpenSSH. Then connect again.',
  field: null,
  actor: 'user',
  kind: 'sshMissing',
  final: true,
});

export const sshRefused = ({ name }: ServerAddress): Problem => ({
  summary: `${name} doesn't accept SSH connections.`,
  nextStep: `Check the address, and that SSH is switched on there. If it has a port of its own, add it, such as ${EXAMPLE}:2222.`,
  field: 'address',
  actor: 'user',
  kind: 'sshRefused',
});

export const sshHostUnknown = (server: ServerAddress): Problem => ({
  summary: `This computer hasn't connected to ${server.name} before, so nobody has said yet that it is the right server.`,
  nextStep: `Open a terminal, run "${sshCommand(server)}" once, and answer yes if the server is yours. Then connect again.`,
  field: 'address',
  actor: 'user',
  kind: 'sshHostUnknown',
  final: true,
});

export const sshHostChanged = (server: ServerAddress): Problem => ({
  summary: `${server.name} isn't the same server as last time, or somebody is in between.`,
  nextStep: `If the server was installed again, that is why: run "${sshCommand(server)}" in a terminal, which says what to do. If not, don't connect, and ask whoever set it up.`,
  field: 'address',
  actor: 'user',
  kind: 'sshHostChanged',
  final: true,
});

/** Final, because a server that counts failed sign-ins locks out whoever goes on trying. */
export const sshSignInRefused = (server: ServerAddress): Problem => ({
  summary: `${server.name} didn't accept your SSH sign-in.`,
  nextStep: server.name.includes('@')
    ? `SidePiper needs an SSH key that works without typing a password. Run "${sshCommand(server)}" in a terminal: if that asks for one, the server guide says how to set up a key.`
    : `Put the name you sign in with in front, such as alex@${server.name}. SidePiper also needs an SSH key that works without typing a password.`,
  field: 'address',
  actor: 'user',
  kind: 'sshSignInRefused',
  final: true,
});

export const sshForbidsForwarding = ({ name }: ServerAddress): Problem => ({
  summary: `SSH on ${name} doesn't let SidePiper through.`,
  nextStep: 'Allow it in the settings of SSH on the server, with "AllowTcpForwarding local". The server guide says how, under "When something is wrong".',
  field: null,
  actor: 'owner',
  kind: 'sshForbidsForwarding',
});

export const sshFailed = (server: ServerAddress): Problem => ({
  summary: `SSH couldn't connect to ${server.name}.`,
  nextStep: `Open a terminal and run "${sshCommand(server)}", which says why. Once that works, connect again.`,
  field: 'address',
  actor: 'user',
  kind: 'sshFailed',
});

/** For a request while SSH isn't connected, or that was on its way when it ended. */
export const connectionLost = ({ name }: ServerAddress): Problem => ({
  summary: `SidePiper isn't connected to ${name} right now.`,
  nextStep: 'It connects again by itself. Wait until it says Connected, then try again.',
  field: null,
  actor: 'nobody',
  kind: 'connectionLost',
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

export const notSidePiper = ({ name }: ServerAddress): Problem => ({
  summary: `Something answered at ${name}, but it isn't SidePiper.`,
  nextStep: "Check the address. If it is right, another program has SidePiper's port there.",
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

export const noLiveEvents = ({ name }: ServerAddress): Problem => ({
  summary: `${name} answers, but live updates don't arrive.`,
  nextStep: 'Restart SidePiper on the server, then try again.',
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
