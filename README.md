# SidePiper

A VS Code side panel for chatting with Claude and letting it work on your project, through your own server. Unofficial: not made or endorsed by Anthropic.

**In progress.** So far the extension shows an empty panel, and the server prints its version and exits.

## Build it

You need Node.js 24 and VS Code 1.101 or newer.

| Command | Does |
|---|---|
| `npm ci` | Installs the exact packages in the lockfile |
| `npm run check` | Type check and lint |
| `npm test` | All tests |
| `npm run build` | Builds the server and the extension |
| `npm run package` | Builds both, then makes the installable `.vsix` |

`npm run package` leaves two files:

- **Extension:** `apps/extension/sidepiper-<version>.vsix`. In VS Code, open Extensions, then the `...` menu, then **Install from VSIX**.
- **Server:** `apps/server/dist/sidepiper-server.mjs`. Copy it anywhere and run it with `node`. It needs no other files.

## Documents

- [Design and decisions](_docs/DESIGN.md)
- [Tasks for version 0.1](_docs/v0.1/TASKS.md)
- [Rules for changing the code](CLAUDE.md)
