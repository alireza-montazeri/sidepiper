# Changelog

The extension and the server share one version number. Install both from the same release.

## 0.3.0 (24 December 2026)

New here? The [README](https://github.com/alireza-montazeri/sidepiper#readme) says what SidePiper does and how to install it.

- **A script sets up the server:** on a fresh Ubuntu or Debian, `setup.sh` makes an account if you have only `root`, installs Node.js, Claude Code and SidePiper, and lets you sign in to Claude. It says what it is going to do and asks first. The [guide](https://github.com/alireza-montazeri/sidepiper/blob/main/apps/server/install/GUIDE.md#the-quick-way) says more. On Debian, nobody has tried it yet.
- **Nothing else is new.** If 0.2.0 already runs on your server and in VS Code, you don't need this version.

## 0.2.0 (24 December 2026)

New here? The [README](https://github.com/alireza-montazeri/sidepiper#readme) says what SidePiper does and how to install it.

- **Skills:** type `/` in Code or Agents to choose one of Claude Code's own skills, or one that you installed on your server. Claude can also choose one by itself, and the conversation says so. The list shows once both the server and the extension are updated.
- **Fixed on Windows:** a virus scanner that looked at SidePiper's own notes at the wrong moment could stop a command or a change, and Claude was told that it wasn't done. SidePiper now waits a moment and tries again.

## 0.1.0 (not released)

What SidePiper could already do before 0.2.0, the first release. All of it is in 0.2.0 too.

- **Chat, Code and Agents** in a tab on the right side of VS Code, and the connection on the left.
- **Connection with SSH:** enter the same address as after `ssh`. It comes back by itself after a break.
- **Claude works on the open folder:** it reads, searches and changes files, runs commands and starts apps, with a list of changed files, Keep and Undo.
- **Three ways to accept:** Auto accept for changes to files, Manual accept for each one, and Auto mode, where Claude Code's own check decides.
- **Several tasks at once,** with the ones that wait for you counted on the icon.
- **A choice of model and effort** for each message.
- **An installer for the server,** which updates it, goes back to the version before, and removes it.

**Not tried yet:** the extension on macOS and Linux beyond its automatic tests, a server over a slow or distant network, and a server with an ARM processor, such as a Raspberry Pi. If you try one of them, please [say how it went](https://github.com/alireza-montazeri/sidepiper/issues).
