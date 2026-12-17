/** Something that went wrong, written for the user. A raw error code never belongs in it. */
export interface Problem {
  /** What happened. */
  readonly summary: string;
  /** What to do about it. */
  readonly nextStep: string;
  /** What to correct in the Connect form, when that could solve it. */
  readonly field: 'address' | 'key' | null;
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
});

export const addressUnusable = (): Problem => ({
  summary: "SidePiper can't use that address.",
  nextStep: `Type it like ${EXAMPLES}.`,
  field: 'address',
});

export const addressOfAnotherKind = (): Problem => ({
  summary: "SidePiper can't use that kind of address.",
  nextStep: 'Type one that starts with https://.',
  field: 'address',
});

export const addressMissesSlash = (): Problem => ({
  summary: 'A slash is missing near the start of the address.',
  nextStep: 'Type https:// with two slashes, then the rest.',
  field: 'address',
});

export const addressWithSignIn = (): Problem => ({
  summary: 'The address contains a user name or password.',
  nextStep: 'Leave out everything up to the @. SidePiper only needs the address and the access key.',
  field: 'address',
});

export const addressNotEncrypted = (url: URL): Problem => ({
  summary: "That address isn't encrypted, so others could read your access key on its way.",
  nextStep: `Use https://${url.host} instead.`,
  field: 'address',
});

export const addressMaybeLocal = (url: URL): Problem => ({
  summary: `SidePiper can't tell whether "${url.hostname}" is on your own network.`,
  nextStep: 'Type its IP address instead, such as 192.168.1.20:8765. If the server has a certificate, put https:// in front of the name.',
  field: 'address',
});
