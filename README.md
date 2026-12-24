# SidePiper

Chat with Claude in VS Code and let it work on your project, through a server of your own.

**Unofficial.** SidePiper is not made, endorsed or supported by Anthropic.

![SidePiper on the right side of VS Code: Claude changed a file and asks before it starts an app](images/code-tab.png)

Claude Code runs on your server, with your own sign-in. The extension connects to it with SSH and does the work on your computer: Claude asks to read or change a file, or to run a command, and SidePiper does it in the folder that is open in VS Code. Your project is never copied to the server as files.

## What it does

- **Chat:** talk with Claude. Attach pictures and text files.
- **Code:** Claude lists, reads, searches, creates, changes and deletes files in your folder, runs commands and starts apps. Every changed file is listed, with VS Code's before-and-after view, Keep and Undo.
- **Agents:** run several tasks at once, and see which one waits for you.
- **You decide what asks first.** Commands ask first and show exactly what will run. Changes to files apply at once and can be undone, or ask each time with Manual accept. In Auto mode nothing asks: Claude Code's own safety check stops what looks risky. It can miss something, and you turn it on for one conversation at a time.
- **Skills:** type `/` in Code or Agents and choose one of Claude Code's own skills, such as `/simplify` or `/code-review`, or one that you [installed on your server](apps/server/install/GUIDE.md#add-skills).
- **Models and effort** are chosen for each message.
- **Interruptions are safe.** A dropped connection or a restart never makes a change or a command happen twice.

Files that usually hold passwords or keys are off limits, except to a command that you allow. Undo doesn't cover what a command did.

## Before you start

You need:

- **VS Code 1.106 or newer** on your computer, and SSH. macOS, Linux and most Windows computers have it already. The guide says what to do if yours doesn't
- **A Linux server of your own** with a 64-bit system, systemd and 4 GB of memory. A small computer at home will do. To try it on Windows, so will WSL, the Linux that Windows can run inside itself
- **Your own Claude account or API key,** signed in to Claude Code on that server

**About Claude plans:** SidePiper starts the official Claude Code, unchanged, and never sees your sign-in. Anthropic's [terms](https://code.claude.com/docs/en/legal-and-compliance) let you sign in to Claude Code with your own plan. They also tell developers of products built on Claude to use API keys, and don't say which of the two counts for a free panel like this one. Anthropic hasn't confirmed that a plan is fine here, so an API key is the safe choice. Never share a sign-in: everyone needs their own.

## Install it

Everything is on the [Releases page](https://github.com/alireza-montazeri/sidepiper/releases/latest).

1. **The server:** on Ubuntu or Debian, sign in to it and run this. It sets up everything on the server, and asks before it changes anything:

   ```bash
   curl -fsSLO https://github.com/alireza-montazeri/sidepiper/releases/latest/download/setup.sh
   bash setup.sh
   ```

   The [guide to the server](apps/server/install/GUIDE.md) says what it does, how to do the same by hand or on another Linux, and how to set up the SSH key.
2. **The extension:** download `sidepiper-0.3.0.vsix`. In VS Code, open Extensions, then the `...` menu, then **Install from VSIX**, and choose the file.
3. **Connect:** open SidePiper in the bar on the left and enter the same as after `ssh`, such as `alex@203.0.113.10`. Chat, Code and Agents are on the right, in a tab named SidePiper. If you don't see it, press **Open chat**.

SidePiper isn't in the Marketplace, so VS Code doesn't update it by itself. For a new version, run a new `setup.sh` on the server and install the new `.vsix`.

### Check what you downloaded

`SHA256SUMS`, beside the files, finds a damaged download. To see also that GitHub built a file from the code in this repository, use the [GitHub command line](https://cli.github.com). It works the same for `setup.sh`, which then checks the package that it downloads by itself:

```
gh attestation verify sidepiper-0.3.0.vsix --repo alireza-montazeri/sidepiper
```

## How well is it tested?

This is a first version. It was used and tested by hand on Windows 11, with a server on Ubuntu 26.04 in WSL. The automatic tests also run on macOS and Linux, but nobody has used the extension there yet, or with a server far away.

Something doesn't work? In SidePiper, press **Copy details for support** and put the text in a [new issue](https://github.com/alireza-montazeri/sidepiper/issues). It holds no key, address, folder or conversation.

## Privacy and security

SidePiper collects nothing, and its extension talks to your server only. What Claude reads goes from your server to Anthropic. [Privacy](PRIVACY.md) says what is kept and where. Found a security problem? Please [report it privately](SECURITY.md).

## Build it yourself

You need Node.js 24.

| Command | Does |
|---|---|
| `npm ci` | Installs the exact packages in the lockfile |
| `npm run check` | Type check and lint |
| `npm test` | All tests. No network and no Claude needed |
| `npm run build` | Builds the server and the extension |
| `npm run package` | Builds both, then makes `apps/extension/sidepiper-<version>.vsix` and `apps/server/sidepiper-server-<version>.tar.gz` |

To try both on one computer, with Claude Code installed and signed in there, run `node apps/server/dist/sidepiper-server.mjs`. `--show-key` prints the access key, and `--help` lists the options. Then enter `localhost:8765` and the access key in SidePiper.

## Documents

- [Guide to the server](apps/server/install/GUIDE.md)
- [What changed in each version](CHANGELOG.md)
- [Rules for changing the code](CLAUDE.md)

## Licence

[MIT](LICENSE), © 2026 Alireza Montazeri. Claude and Claude Code are trademarks of Anthropic, PBC.
