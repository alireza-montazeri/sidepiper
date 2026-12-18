/** Returns undefined for anything that isn't JSON. The error would quote the text, and that must not reach a log. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
