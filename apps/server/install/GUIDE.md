# SidePiper on your server

This guide takes you from a fresh Linux server to a connection from VS Code. The second half is about looking after it.

SidePiper is unofficial. It is not made or endorsed by Anthropic. It runs Claude Code on your server, with your own Claude sign-in.

**Contents:** [What you need](#what-you-need) · [The quick way](#the-quick-way) · [1 Your account](#1-your-own-account-on-the-server) · [2 Node.js and Claude Code](#2-install-nodejs-and-claude-code) · [3 Sign in](#3-sign-claude-code-in) · [4 SidePiper](#4-install-sidepiper) · [5 The SSH key](#5-sign-in-with-an-ssh-key) · [6 VS Code](#6-connect-vs-code) · [7 More computers](#7-more-computers-and-other-people) · [Looking after it](#looking-after-it) · [When something is wrong](#when-something-is-wrong) · [Removing it](#removing-it)

## What you need

- **A server** with a 64-bit Linux that uses systemd, and at least 4 GB of memory. It can be a rented one, or a small computer at home. Tested with Ubuntu 26.04 on an Intel or AMD processor. Debian 13 and Raspberry Pi OS should work too, but nobody has tried them yet. Use a server that holds nothing else that matters to you. [Part 1](#1-your-own-account-on-the-server) says why.
- **Your own Claude account**, and a browser that can open claude.ai. The browser can be on another computer.
- **SSH.** You sign in to the server with it, and so does SidePiper. macOS and Linux have it already, and so do most Windows computers. If yours says that it doesn't know `ssh`, open Settings, search for "Optional features", and add "OpenSSH Client". No domain name and no certificate is needed.
- **Two files** from the [Releases page](https://github.com/alireza-montazeri/sidepiper/releases/latest): `sidepiper-server-0.3.0.tar.gz` for the server, which [the quick way](#the-quick-way) or [part 4](#4-install-sidepiper) gets, and `sidepiper-0.3.0.vsix` for VS Code. Take both from the same release.

**About the commands:** put your own in place of `alex`, your account on the server, and `203.0.113.10`, the IP address of the server. Copy one block at a time. The server may ask for your password in between. If it then skipped the rest of a block, copy the block again: that is safe.

## The quick way

On Ubuntu and Debian, one script does parts 1 to 4 of this guide. Sign in to the server with the account you have, `root` or your own, and run:

```bash
curl -fsSLO https://github.com/alireza-montazeri/sidepiper/releases/latest/download/setup.sh
bash setup.sh
```

If the server doesn't know `curl`, run `apt update && apt install -y curl` first, with `sudo` before each `apt` unless you are `root`.

The script looks at the server, says what it is going to do, and asks before it does it. What it needs from you:

- **A name and a password for a new account,** if you have only `root`, or an account whose `sudo` asks for no password. The SSH keys that open the account you use now will open the new one too, except keys with limits, such as those that only show a message. You can also name an account that is there already.
- **Your password on the server,** when `sudo` asks for it.
- **Your sign-in to Claude.** It shows a link, which you open in a browser on any computer. The script never sees this sign-in.

What is there already stays as it is. If something goes wrong, the script says what to do, and you can run it again as often as you like. Besides the places in the table of [part 4](#4-install-sidepiper), it changes only what is missing: the account, Node.js in `/usr/local`, Claude Code in your home folder, and `sudo`, `curl`, `ca-certificates`, `iproute2` and `openssh-server` from the packages of the system. With `openssh-server`, others on the same network can reach the server's SSH.

At the end it shows what to enter in VS Code. Go on with [part 5](#5-sign-in-with-an-ssh-key), or with [part 6](#6-connect-vs-code) if it says that the account has an SSH key.

**Would you rather do it by hand, or do you have another Linux?** Skip this, and follow parts 1 to 4.

## 1. Your own account on the server

SidePiper runs as the account that Claude Code is signed in with. That must not be `root`, the administrator.

**Use a server that holds nothing else that matters, and an account whose `sudo` asks for a password.** Whoever breaks into SidePiper can do what this account can. Without a password for `sudo`, that is everything on the server. With one it is harder, but not impossible.

SidePiper itself runs with only the account's own group. Other groups of the account, such as `docker`, `lxd` or `adm`, which can lead to administrator rights, don't count for SidePiper. They still count for what you start yourself.

If you already sign in with an account of your own, see whether `sudo` asks:

```bash
sudo -k; sudo true
```

- **It asks for your password, and takes it:** go on with part 2.
- **Nothing happens:** it doesn't ask, as on many rented servers. Make a new account. Don't change the settings of `sudo` instead, because a mistake there can lock you out.
- **It doesn't work, or you only have `root`:** sign in as `root` and run `apt update && apt install -y sudo`. Then make a new account.

To make a new account:

```bash
sudo adduser alex
sudo usermod -aG sudo alex
```

It asks for a new password, and for details that you can leave empty.

If you sign in to the server with a key file instead of a password, the new account needs the key too:

```bash
sudo install -d -m 700 -o alex -g alex /home/alex/.ssh
sudo install -m 600 -o alex -g alex ~/.ssh/authorized_keys /home/alex/.ssh/
```

Now open a second window and sign in as `alex`. Once that works, close the first one, and do everything from here on as `alex`.

## 2. Install Node.js and Claude Code

**Node.js 24 or newer.** The one that comes with your system is probably older. These commands get the newest version 24 from nodejs.org, check it, and put it in `/usr/local`:

<!-- node -->
```bash
sudo apt update && sudo apt install -y curl
```

```bash
cpu=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
curl -fsSLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
file=$(grep -o "node-v24.*-linux-$cpu.tar.gz" SHASUMS256.txt)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$file"
grep " $file" SHASUMS256.txt | sha256sum --check &&
  sudo tar -xzf "$file" -C /usr/local --strip-components=1 --no-same-owner --exclude='*.md' --exclude=LICENSE
rm "$file" SHASUMS256.txt
node --version
```
<!-- node end -->

The last line has to show `v24` and more digits.

**Claude Code**, with Anthropic's own installer. Don't put `sudo` in front of it.

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

Then sign out of the server and in again. From then on, the server knows the command `claude`.

## 3. Sign Claude Code in

```bash
claude auth login
```

It shows a link. Open it in a browser on any computer, sign in with your own Claude account, and do what the page and the server say. SidePiper never asks for this sign-in, and never reads it.

To check it:

```bash
claude auth status
```

`"loggedIn": true` means that it worked. With `"authMethod": "claude.ai"`, usage goes to your subscription.

## 4. Install SidePiper

On the server, get the package and check that it arrived whole:

```bash
curl -fsSLO https://github.com/alireza-montazeri/sidepiper/releases/download/v0.3.0/sidepiper-server-0.3.0.tar.gz
curl -fsSL https://github.com/alireza-montazeri/sidepiper/releases/download/v0.3.0/SHA256SUMS | sha256sum --check --ignore-missing
```

It has to say `sidepiper-server-0.3.0.tar.gz: OK`. If you have the package on your own computer instead, copy it to the server from there with `scp sidepiper-server-0.3.0.tar.gz alex@203.0.113.10:`.

The checksum finds damage. To see also that GitHub built the package from the public code, run this wherever you have the [GitHub command line](https://cli.github.com) and the package:

```bash
gh attestation verify sidepiper-server-0.3.0.tar.gz --repo alireza-montazeri/sidepiper
```

Then install it:

```bash
tar -xzf sidepiper-server-0.3.0.tar.gz
bash sidepiper-server-0.3.0/install.sh
```

The installer first checks the server. If something is missing, it lists everything at once with the commands that help, and changes nothing. Do what it says and start it again. You can run it as often as you like.

It changes only these places:

| Place | What it is |
|---|---|
| `/opt/sidepiper` | The program: the version that runs, and the one before it |
| `/etc/systemd/system/sidepiper.service` | Starts SidePiper with the server, and again after a crash |
| `/etc/systemd/system/sidepiper.socket` | Holds the port of SidePiper from the start of the server, also while SidePiper restarts or is updated, so that no other program can take it |
| `/usr/local/bin/sidepiper` | The command `sidepiper`, for everything in [Looking after it](#looking-after-it) |
| `~/.sidepiper` | Your access key and the conversations. SidePiper makes it when it starts |
| `~/.ssh` | Only if you have none: an empty folder that only you can open. SidePiper keeps it out of its own reach, but only if it is there when SidePiper starts. It stays when you remove SidePiper. If yours is a link to another folder, put the folder itself there: whoever breaks into SidePiper could replace a link |
| `/run/sidepiper.lock` | Keeps two installers from running at once. It is empty, and gone after a restart |

See whether everything is right:

```bash
sidepiper status
```

It should say that SidePiper is running and that Claude Code is signed in. You can now delete the package and its folder.

## 5. Sign in with an SSH key

SidePiper reaches your server with SSH, as you do in a terminal. It can't type a password for you, so it needs an SSH key. SidePiper's own port stays closed to the outside: only SSH has to be reachable, and nothing else has to be opened, bought or set up.

Do this part on the computer with VS Code, in a terminal. On Windows, use PowerShell and not Git Bash, which has an `ssh` of its own. See first whether a key works already:

```bash
ssh alex@203.0.113.10 echo It works
```

If SSH has a port of its own on your server, add it to every `ssh` command here, such as `ssh -p 2222 alex@203.0.113.10`.

The first time, it shows the fingerprint of the server and asks whether you trust it. Somebody in between would show another one. To compare, run this on the server, for example in the console on your provider's website:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

If they are the same, answer `yes`. SidePiper never answers this for you, and doesn't connect before you have. Only if your own SSH settings switch the question off, with `StrictHostKeyChecking`, does nobody ask.

- **It says "It works" without asking for a password:** go on with part 6.
- **It asks for a password:** make a key.

**Make a key.** If it says that a file already exists, answer `n`, because you have a key.

```bash
ssh-keygen -t ed25519
```

It asks for a passphrase. SidePiper can't type that either. Leave it empty, or use one and let an SSH agent keep it for you. With an empty one, whoever can read the key's file on your computer can sign in to the server as you.

**Put the key on the server.** It asks for your password one last time. On macOS and Linux:

```bash
ssh-copy-id alex@203.0.113.10
```

On Windows, in PowerShell:

```powershell
Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub | ssh alex@203.0.113.10 "mkdir -p -m 700 .ssh && cat >> .ssh/authorized_keys && chmod 600 .ssh/authorized_keys"
```

Then try the first command of this part again. It should say "It works" at once.

## 6. Connect VS Code

1. In VS Code, open Extensions, then the `...` menu, then **Install from VSIX**, and choose `sidepiper-0.3.0.vsix`.
2. Open SidePiper on the left. Enter the same as after `ssh`, such as `alex@203.0.113.10`, and press Connect. If SSH has a port of its own on your server, add it: `alex@203.0.113.10:2222`. A name from your own SSH settings works too.

It says "Connected". Chat, Code and Agents are on the right, as a tab named SidePiper. Send a short message in the Chat tab to try it.

SidePiper gets its access key from the server each time it connects, so you never have to enter it.

### If the server is on the same computer

This is for a try in WSL, for example. No SSH is needed there. Enter `127.0.0.1:8765`, and the access key that this shows on the server:

```bash
sidepiper key
```

## 7. More computers, and other people

**Another computer of yours** needs a key of its own: do parts 5 and 6 there.

**Another person** needs a server of their own, with their own Claude sign-in. Anthropic wants everyone to use their own Claude account. And whoever can connect SidePiper can do everything on the server that your account can, because that is what the SSH key opens.

---

## Looking after it

| Command | Does |
|---|---|
| `sidepiper status` | Shows whether SidePiper runs, and whether Claude Code is signed in |
| `sidepiper log` | Shows the last messages. The access key is never in them |
| `sidepiper key` | Shows the access key |
| `sidepiper key --new` | Replaces it |
| `sidepiper restart` | Stops SidePiper and starts it again |
| `sidepiper update <package>` | Installs another version |
| `sidepiper rollback` | Goes back to the version before |
| `sidepiper uninstall` | Removes SidePiper |

They work the same with and without `sudo` in front.

### Update SidePiper

Get the new package from the [Releases page](https://github.com/alireza-montazeri/sidepiper/releases) as in [part 4](#4-install-sidepiper), with the new version in place of `0.3.0`. Then:

```bash
sidepiper update sidepiper-server-0.3.0.tar.gz
```

A newer `setup.sh` from [the quick way](#the-quick-way) does the same, and gets the package by itself.

The key and the conversations stay. Replies that are being written stop. If the new version doesn't run, the old one comes back by itself. Install the `.vsix` file of the same version in VS Code too.

To go back later:

```bash
sidepiper rollback
```

A conversation from the newer version may be missing there. It isn't lost: it shows again after the next update.

### Update Claude Code

SidePiper doesn't let Claude Code update itself in the background, because an update can change how the two work together. Update it yourself about once a month, when nobody waits for a reply:

```bash
claude update
sidepiper restart
sidepiper status
```

Then send one message in the Chat tab and one in the Code tab. If they fail and did not before, go back to a version that SidePiper was tested with:

```bash
claude install 2.1.351
sidepiper restart
```

If you also use Claude Code yourself on this server, it may update itself while you do.

### Add skills

A skill is a set of instructions for one kind of work. In Code and Agents, typing `/` shows the ones that Claude Code has on this server. Some come with it. You can add more here, in two ways:

**From a plugin.** This adds Anthropic's own collection, and then one plugin from it, for the design of web pages:

```bash
claude plugin marketplace add anthropics/claude-plugins-official
claude plugin install frontend-design@claude-plugins-official
```

`claude plugin list` shows what is installed, and `claude plugin uninstall <name>` removes it.

**One of your own.** Make a folder with its name in `~/.claude/skills`, and in it a file named `SKILL.md`:

```
---
name: release-notes
description: Writes release notes from the latest changes
---
Look at what changed since the last version, and write it down for people who don't program.
```

New skills show after VS Code connects again: run **Developer: Reload Window** there. SidePiper doesn't need a restart.

Only add skills from people you trust. Claude follows them like your own words, for everyone who uses this server.

**What doesn't work here:** a skill's scripts and hooks, because nothing of a skill runs on the server. The same goes for a plugin's own agents and tool servers, for skills that need a terminal, and for `/code-review ultra`, a review in the cloud that costs extra.

### Update everything else

```bash
sudo apt update && sudo apt upgrade
```

That doesn't include Node.js. For that, run the commands for Node.js in [part 2](#2-install-nodejs-and-claude-code) again, then `sidepiper restart`. If the server has to be restarted, SidePiper comes back by itself.

### Change the access key

Do this when others may have seen it. The old one stops working at once.

```bash
sidepiper key --new
```

SidePiper in VS Code gets the new one by itself. Only for a server on the same computer do you have to enter it again.

**To shut out a computer,** one that was lost for example, delete the line of its key from `~/.ssh/authorized_keys` on the server. Then change the access key as well.

### Sign Claude Code in again

A sign-in ends after some time. To see when, look at `loginExpiresAt` in:

```bash
claude auth status
```

Sign in again before that day, or afterwards, with `claude auth login`. SidePiper doesn't need a restart. A week before the sign-in can end, VS Code warns whoever uses SidePiper to ask you for this.

### Conversations and disk space

SidePiper keeps its conversations in `~/.sidepiper`. To save them, copy that folder. It also holds the access key, so keep the copy safe.

Claude Code keeps a copy of its own in `~/.claude`, with the text and files that were sent. When you delete a conversation in VS Code, that copy stays. To delete Claude's copies of all SidePiper conversations, and none of your own:

```bash
rm -rf ~/.claude/projects/*--sidepiper-sessions-*
```

Conversations that are still in VS Code stay readable there, but Claude no longer remembers them.

When less than 500 MB is free on the drive with `~/.sidepiper` or with your home folder, SidePiper takes no new messages, and VS Code says that the disk is almost full. Reading, stopping and deleting conversations still work. To see the free space:

```bash
df -h ~ ~/.sidepiper
```

---

## When something is wrong

Start with this. It says what is wrong and what to do:

```bash
sidepiper status
```

| What you see | What to do |
|---|---|
| `sidepiper status`: the access key is damaged | Make a new one with `sidepiper key --new`. SidePiper then starts at once. Until then it tries again every minute |
| `sidepiper status`: another program uses the port | See which program uses it with `sudo ss -ltnp 'sport = :8765'`. `systemd` and `node` there are SidePiper. Stop the other program, then `sidepiper restart` |
| `sidepiper status`: Claude Code is not signed in. Or VS Code says "Claude Code isn't signed in on the server", or that its sign-in ends soon | `claude auth login`. Then the user presses Check again in VS Code |
| VS Code: Anthropic refused the API key, or the account has no credit | Check the key that Claude Code uses on the server, or add credit to the account it belongs to |
| VS Code: the access key wasn't accepted, for a server on the same computer | Show it with `sidepiper key`, and enter it again |
| VS Code: your SSH sign-in wasn't accepted, or this computer hasn't connected to the server before | Do [part 5](#5-sign-in-with-an-ssh-key) on that computer |
| VS Code: the server didn't answer, or SSH couldn't connect | In a terminal, run `ssh` with the same address. It says more, and SidePiper can only connect where that works |
| VS Code: SidePiper isn't running on the server | `sidepiper status` says why |
| VS Code: SidePiper isn't set up in this account | You signed in with another account than the one that installed SidePiper. Use that one in the address |
| VS Code: SSH on the server doesn't let SidePiper through | SSH's own forwarding is switched off there. Allow it for your account with two lines at the end of `/etc/ssh/sshd_config`, `Match User alex` and `AllowTcpForwarding local`, then `sudo systemctl restart ssh` |
| VS Code: something else answers | Another program has SidePiper's port. See the line above about the port |
| Replies stop in the middle, and the server is slow | It may have too little memory. Look at it with `free -h` |
| VS Code: the server's disk is almost full | Make room as in [Conversations and disk space](#conversations-and-disk-space). The next message then goes |
| VS Code: the server is receiving too much at once | Many large messages arrive at the same time. Wait a minute. If it keeps happening and nobody you know sends them, change the access key |
| Nothing here helps | `sidepiper log` shows the last messages |

To use another port than 8765, unpack the package and run `bash sidepiper-server-0.3.0/install.sh --port 8766`. SidePiper in VS Code finds it by itself.

## Removing it

```bash
sidepiper uninstall
```

This removes SidePiper from the first four places in the table of [part 4](#4-install-sidepiper). Claude Code, its sign-in, your SSH keys and Node.js stay. So do the access key and the conversations in `~/.sidepiper`, in case you install SidePiper again.

To delete those as well, use this instead. It asks twice, because nobody can get them back.

```bash
sidepiper uninstall --delete-data
```

If you have already removed SidePiper, delete the folder by hand:

```bash
rm -rf ~/.sidepiper
```
