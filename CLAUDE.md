# SidePiper: rules for anyone changing the code

SidePiper is a VS Code side panel for chatting with Claude, which runs on the owner's own server. Read `_docs/DESIGN.md` for the design and decisions, and `_docs/v0.1/TASKS.md` for the work. The folder `_docs` is only on the owner's computer: never add it to Git. Comments in the code that name DESIGN mean that file. An old JavaScript draft can still be read in commit `73ddd28`, under `draft/`: use it as a reference for behaviour only (DESIGN section 13).

## Commands

| Command | Does |
|---|---|
| `npm ci` | Installs the exact packages in the lockfile |
| `npm run check` | Type check and lint for every workspace. Warnings fail |
| `npm test` | All tests. No network, no real Claude |
| `npm run build` | Builds the server file and the extension |
| `npm run package` | Builds both, then makes the installable `.vsix` |

## Structure

- `packages/protocol`: Zod schemas, types and limits that both programs share. Anything that crosses the network is defined here once.
- `apps/server`: Node.js built-in `http`, no framework. Built to one file that runs with no `node_modules`.
- `apps/extension/src`: the only code that touches files, commands, the network or secrets on the user's computer. Workspace tools, the connection and change history don't import `vscode`, so they can be tested alone.
- `apps/extension/panel`: React. It only sends messages to the extension and draws what it is told.
- `test/fake-claude`: stands in for the `claude` program in tests.

## Security rules

1. Never send the access key or file contents to a log.
2. Never add a way to run something without going through `approve`.
3. Never read or move Claude's credentials.
4. Never add a request from the extension to any host except the configured server. The one exception is `check_url`, which reaches only an app that SidePiper started, on this computer (DESIGN D-85).
5. Treat everything from the network as untrusted: parse it with a schema before using it.

## Code

- Strict TypeScript. No `any`, no non-null `!`, no disabled lint rules without a comment saying why.
- Validate at the edges (HTTP, events, panel messages, stored files), then trust the types inside.
- Few dependencies. Adding one needs a reason in the commit message.
- Comments say why, not what.
- Text the user sees: short sentences, no jargon, and every error says what to do next. Never a raw error code alone.

## Tests

- Vitest, test first. The **Seams** lines in `_docs/v0.1/TASKS.md` were approved as a set by the owner on 17 December 2026, so don't ask about them again. Don't add tests at other seams without asking.
- Mock only real boundaries: the `claude` program (with the fake), time and VS Code. Use real files in temporary folders and real HTTP on `127.0.0.1`.
- Tests that depend on the system (Windows paths, process trees) must run or be skipped by name on each one, never pass silently.
- **Real Claude checks** use the Haiku model, run once by hand, and their result goes in DESIGN section 11.

## Git

- Local only. Never add a remote, push or open a pull request unless the owner asks.
- One branch per task: `feat/v0.1-task-NN-short-name`. One commit per sensible chunk, with a conventional message such as `feat(server): check the access key`.
- A task merges into `main` with `--no-ff` once its review has no Criticals left.
- A change of plan goes into DESIGN.md as a new or updated decision.
