# SidePiper

A VS Code side panel for chatting with Claude and letting it work on your project, through your own server. Unofficial: not made or endorsed by Anthropic.

**In progress.** So far the side panel connects to your server with SSH, remembers its address, and reconnects by itself. In the Chat tab you can talk with Claude: replies appear as they are written, drawn as Markdown, and you can stop one or start a new conversation. Earlier conversations of the folder can be opened again or deleted, and the model and how hard Claude thinks are chosen for each message. You can attach pictures and text files with the Attach button, by pasting, or by dropping them while holding Shift. The last conversation opens again when VS Code starts.

In the Code tab, Claude can also work on the folder open in VS Code: list its files, read them, search them, and create, change and delete them. You see a line for each step. Changes apply at once, and a list shows every file Claude changed, with VS Code's before-and-after view, Keep all and Undo all. SidePiper asks before Claude deletes a file or changes one that can make something run, and with Manual accept, beside the message box, before every change. Files that usually hold passwords or keys are off limits. Claude can also run commands and start apps, such as a web server, in that folder. Each one asks first and shows exactly what will run. In Auto mode, also beside the message box, nothing asks: Claude Code's own safety check looks at each step instead and stops what looks risky, though it can miss something. You turn it on for one conversation at a time, and it goes off when VS Code closes. An app keeps running, with its address and an Open button, until you stop it, delete its conversation or close VS Code. Undo doesn't cover what a command did. The folder has to be on your computer, and VS Code has to trust it.

The Agents tab shows every Code conversation of the folder as a task, with its state: Needs approval, Working, Completed, Stopped or Failed. A number on the SidePiper icon counts the tasks that wait for you. You can start a task from the tab and go on with something else while Claude works, stop one, or open it in the Code tab. A question is answered there, through Review, where the whole of it shows. When two tasks changed the same file, Undo names the other one and says whether its changes are lost or stay.

A dropped connection, a computer waking from sleep, a restart of VS Code or of the server never makes a change or a command happen twice. SidePiper notes each one on your computer before it happens. A command that a restart cut off is not run again, and Claude is told that its result is unknown. A question can't be answered while SidePiper reconnects, and goes if Claude no longer waits for it. A reply that a server restart cut off says so, and you send your message again.

When something goes wrong, SidePiper says in plain words what happened, who has to act (you, whoever set up the server, or nobody because it passes by itself) and what to do next. That covers a failed reply, such as a usage limit with the time it resets, and Claude Code's own words are under Details. A notice says when Claude on the server isn't installed or signed in, a week before its sign-in ends, and once when it is billed through an API key. While Claude tries to reach Anthropic again, the conversation says which try it is. A command that needs Node.js or Python, which your computer doesn't have, says which to install. Every problem has **Copy details for support**, also a command, which copies a short report without your key, the server's address, your folder or anything that was said.

## Build it

You need Node.js 24 and VS Code 1.106 or newer.

| Command | Does |
|---|---|
| `npm ci` | Installs the exact packages in the lockfile |
| `npm run check` | Type check and lint |
| `npm test` | All tests |
| `npm run build` | Builds the server and the extension |
| `npm run package` | Builds both, then makes the installable `.vsix` and the package for the server |

`npm run package` leaves two files:

- **Extension:** `apps/extension/sidepiper-<version>.vsix`. In VS Code, open Extensions, then the `...` menu, then **Install from VSIX**.
- **Server:** `apps/server/sidepiper-server-<version>.tar.gz`, with an installer for Linux. The [owner's guide](apps/server/install/GUIDE.md) goes from a fresh server to a connection from VS Code, step by step.

To try both on one computer, run `node apps/server/dist/sidepiper-server.mjs`. This one file needs no others. `--show-key` prints the access key, and `--help` lists the options. Then open SidePiper in VS Code's activity bar, on the left, and enter `localhost:8765` and the access key. A server elsewhere needs neither: enter the same as after `ssh`, such as `alex@203.0.113.10`. Chat, Code and Agents are on the right, as a tab named SidePiper beside other chats. If you don't see it, press **Open chat** on the left.

## Documents

- [The owner's guide to the server](apps/server/install/GUIDE.md)
- [Design and decisions](_docs/DESIGN.md)
- [Tasks for version 0.1](_docs/v0.1/TASKS.md)
- [Rules for changing the code](CLAUDE.md)
