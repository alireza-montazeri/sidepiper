import { createHash } from 'node:crypto';

/** How a picture shows in what the fake Claude remembers: enough to tell which one it was. */
export function describePicture(type: string, bytes: Uint8Array): string {
  return `[picture ${type}, ${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}]`;
}
