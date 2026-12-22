# SidePiper on your server

This guide takes you from a fresh Linux server to an address and an access key for VS Code. The second half is about looking after it.

SidePiper is unofficial. It is not made or endorsed by Anthropic. It runs Claude Code on your server, with your own Claude sign-in.

**Contents:** [What you need](#what-you-need) · [1 Your account](#1-your-own-account-on-the-server) · [2 Node.js and Claude Code](#2-install-nodejs-and-claude-code) · [3 Sign in](#3-sign-claude-code-in) · [4 SidePiper](#4-install-sidepiper) · [5 The https address](#5-give-it-an-https-address) · [6 VS Code](#6-connect-vs-code) · [7 Passing it on](#7-pass-on-the-address-and-the-key) · [Looking after it](#looking-after-it) · [When something is wrong](#when-something-is-wrong) · [Removing it](#removing-it)

## What you need

- **A server** with a 64-bit Linux that uses systemd, and at least 4 GB of memory. It can be a rented one, or a small computer at home. Tested with Ubuntu 26.04 on an Intel or AMD processor. Debian 13 and Raspberry Pi OS should work too, but nobody has tried them yet. Use a server that holds nothing else that matters to you. [Part 1](#1-your-own-account-on-the-server) says why.
- **Your own Claude account**, and a browser that can open claude.ai. The browser can be on another computer.
- **A domain name**, such as `example.com`. SidePiper gets an address under it, such as `sidepiper.example.com`.
- **Two files:** `sidepiper-server-0.1.0.tar.gz` for the server, and `sidepiper-0.1.0.vsix` for VS Code.

**Choose now how SidePiper gets its https address.** It encrypts the connection, so that nobody on the way can read the access key.

| | Caddy | Cloudflare Tunnel |
|---|---|---|
| Choose it if | Ports 80 and 443 of the server can be reached from the internet, as on most rented servers | They can't, as with most servers at home |
| Your domain | With any provider | Has to be in your Cloudflare account |
| Who can read the traffic | Only your server | **Cloudflare as well.** The encryption ends there and starts again. It could read the access key, the chats, and the parts of your project that Claude reads |
| Tested | Yes, with a test certificate | **Not yet** |

**About the commands:** put your own names in place of `alex`, your account on the server, `203.0.113.10`, the IP address of the server, and `sidepiper.example.com`. Copy one block at a time. The server may ask for your password in between. If it then skipped the rest of a block, copy the block again: that is safe.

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

On your own computer, in the folder with the package, copy it to the server:

```bash
scp sidepiper-server-0.1.0.tar.gz alex@203.0.113.10:
```

On the server:

```bash
tar -xzf sidepiper-server-0.1.0.tar.gz
bash sidepiper-server-0.1.0/install.sh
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

## 5. Give it an https address

SidePiper itself can only be reached from the server. Caddy or Cloudflare Tunnel makes the way in from outside. Do one of the two.

### With Caddy

1. At your domain provider, point `sidepiper.example.com` to the IP address of your server, with an A record. If your server has an IPv6 address too, add an AAAA record.
2. Allow ports 80 and 443 in the firewall of your server or its provider. If the server uses `ufw`:

   ```bash
   sudo ufw allow 80,443/tcp
   ```

3. Install Caddy from its maker, on Ubuntu, Debian or Raspberry Pi OS:

   ```bash
   sudo apt install -y curl gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
   sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
   sudo apt update && sudo apt install -y caddy
   ```

4. Use SidePiper's example. Put your own address in the first line. If Caddy already serves other sites on this server, don't run these commands: add the example to your own file by hand.

   ```bash
   address=sidepiper.example.com
   sudo cp /opt/sidepiper/current/https/Caddyfile /etc/caddy/Caddyfile
   sudo sed -i "s/sidepiper.example.com/$address/" /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

### With Cloudflare Tunnel

**Nobody has tried these steps yet.** They follow Cloudflare's own instructions. A quick tunnel, without a domain of your own, doesn't work: it holds back live text.

1. Install Cloudflare's program, on Ubuntu, Debian or Raspberry Pi OS:

   ```bash
   sudo mkdir -p --mode=0755 /usr/share/keyrings
   curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg > /dev/null
   echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
   sudo apt update && sudo apt install -y cloudflared
   ```

2. Make the tunnel. The first command shows a link: open it and choose your domain. The second one shows the ID of the tunnel, which looks like `6ff42ae2-765d-4adf-8112-31c55c1551ef`.

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create sidepiper
   cloudflared tunnel route dns sidepiper sidepiper.example.com
   ```

3. Use SidePiper's example. Put your own address and the ID of your tunnel in the first two lines:

   ```bash
   address=sidepiper.example.com
   id=6ff42ae2-765d-4adf-8112-31c55c1551ef
   sudo mkdir -p /etc/cloudflared
   sudo cp /opt/sidepiper/current/https/cloudflare-tunnel.yml /etc/cloudflared/config.yml
   sudo sed -i "s/TUNNEL-ID/$id/; s/sidepiper.example.com/$address/" /etc/cloudflared/config.yml
   sudo install -m 600 ~/.cloudflared/$id.json /etc/cloudflared/
   sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate
   sudo cloudflared service install
   ```

4. Delete Cloudflare's files from your home folder, in the same window, which still knows the ID:

   ```bash
   rm ~/.cloudflared/cert.pem ~/.cloudflared/$id.json
   ```

   `cert.pem` is your sign-in to Cloudflare. With it, someone could change your tunnels and where your domain points. The `.json` file lets a program act as your tunnel, and read what goes through it, the access key included. SidePiper and Claude run as your account, so whoever breaks into them can read your home folder. Cloudflare's program keeps its own copy in `/etc/cloudflared`, which only root can read. To change the tunnel later, sign in again with `cloudflared tunnel login`. If you have other tunnels on this server, their `.json` files stay.

### Check the address

From any computer, with your own address:

```bash
curl -i https://sidepiper.example.com/v1/health
```

Everything works if the first line has the number 401 in it, and the last one is this:

```
{"error":"The access key is missing or not correct. Check it and enter it again."}
```

401 only means that you didn't send the access key. If something else comes, see [When something is wrong](#when-something-is-wrong).

## 6. Connect VS Code

1. In VS Code, open Extensions, then the `...` menu, then **Install from VSIX**, and choose `sidepiper-0.1.0.vsix`.
2. On the server, show the access key:

   ```bash
   sidepiper key
   ```

3. In VS Code, open SidePiper on the left. Enter the address, such as `https://sidepiper.example.com`, and the key.

It says "Connected". Send a short message in the Chat tab to try it.

## 7. Pass on the address and the key

If someone else uses the panel, they need the address, the key and the `.vsix` file.

**The key is like a password.** Whoever has it can use your Claude account through SidePiper. Pass it on through a password manager, or tell the person directly. Don't send it together with the address in one e-mail or chat.

Anthropic wants everyone to use their own Claude account. For another person, set up a server with their own sign-in.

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

Copy the new package to the server as in [part 4](#4-install-sidepiper), then:

```bash
sidepiper update sidepiper-server-0.2.0.tar.gz
```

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

### Update everything else

```bash
sudo apt update && sudo apt upgrade
```

That includes Caddy or Cloudflare's program, but not Node.js. For that, run the commands for Node.js in [part 2](#2-install-nodejs-and-claude-code) again, then `sidepiper restart`. If the server has to be restarted, SidePiper comes back by itself.

### Change the access key

Do this when someone should no longer have access, or when the key was seen by others.

```bash
sidepiper key --new
```

Everyone is disconnected at once, and the old key no longer works. Enter the new one on every computer.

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
| VS Code: the key is wrong or has changed | Show it with `sidepiper key`, and enter it again |
| VS Code: the server is off or can't be reached. Or the check of the address gives 502 or 530 | If `sidepiper status` is fine, look at Caddy with `sudo systemctl status caddy --no-pager`, or at the tunnel with `sudo systemctl status cloudflared --no-pager` |
| VS Code: the certificate is missing or not valid | See what Caddy says with `sudo journalctl -u caddy -n 50 --no-pager`. Usually the domain doesn't point to this server yet, or port 80 or 443 is closed |
| VS Code: something else answers at this address | Check the address with the command in [part 5](#check-the-address). With Cloudflare, switch off "Browser Integrity Check" for this address in its dashboard |
| Replies stop in the middle, and the server is slow | It may have too little memory. Look at it with `free -h` |
| VS Code: the server's disk is almost full | Make room as in [Conversations and disk space](#conversations-and-disk-space). The next message then goes |
| VS Code: the server is receiving too much at once | Many large messages arrive at the same time. Wait a minute. If it keeps happening and nobody you know sends them, change the access key |
| Nothing here helps | `sidepiper log` shows the last messages |

To use another port than 8765, unpack the package and run `bash sidepiper-server-0.1.0/install.sh --port 8766`. Then change the port in the file of Caddy or Cloudflare too. If other people have an account on this server, stop Caddy or Cloudflare's program first, and start it again once its file has the new port. Until then it sends your access key to the old port, which anyone on the server can take.

## Removing it

```bash
sidepiper uninstall
```

This removes SidePiper from the first four places in the table of [part 4](#4-install-sidepiper). Claude Code, its sign-in, Node.js, and Caddy or Cloudflare's program stay. So do the access key and the conversations in `~/.sidepiper`, in case you install SidePiper again.

To delete those as well, use this instead. It asks twice, because nobody can get them back.

```bash
sidepiper uninstall --delete-data
```

If you have already removed SidePiper, delete the folder by hand:

```bash
rm -rf ~/.sidepiper
```
