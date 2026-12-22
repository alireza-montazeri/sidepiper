/**
 * One spelling for every way a system may write the same name, so that a rule about names holds for all of them. Windows
 * and macOS ignore case, macOS the way Unicode does, so there "ſ" may count as "s" and the Kelvin sign as "k". macOS also
 * takes a letter with its accent built in either way for the same. Linux takes none of these for the same, so there the
 * rules are only stricter. Upper case first, because only that brings each such letter to the ordinary one. Neither step
 * depends on the computer's language. The panel uses this too, so nothing from Node.js or VS Code belongs here.
 */
export function spelling(path: string): string {
  return path.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}
