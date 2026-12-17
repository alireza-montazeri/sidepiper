import * as z from 'zod';
import { loadDraft, saveDraft } from '../host';

/**
 * Keeps the address while the panel is hidden, for example while the user looks up the key elsewhere. It belongs to the
 * address the form started with, so it doesn't come back after another server was used.
 */
const TypedAddressSchema = z.object({ startedWith: z.string(), typed: z.string() });

/** A name and password in front of the address, as in "https://me:secret@my-server.com". It isn't accepted anyway. */
const SIGN_IN = /^([a-z][a-z\d+.-]*:\/\/)?[^/]*@/i;

export function saveTypedAddress(startedWith: string, typed: string): void {
  // This ends up in a file, where a password has no place.
  saveDraft('address', { startedWith, typed: typed.replace(SIGN_IN, '$1') } satisfies z.infer<typeof TypedAddressSchema>);
}

export function loadTypedAddress(startedWith: string): string | undefined {
  const { data } = TypedAddressSchema.safeParse(loadDraft('address'));
  return data?.startedWith === startedWith ? data.typed : undefined;
}
