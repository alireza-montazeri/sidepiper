#!/bin/bash
# Takes a server from nothing to a running SidePiper with setup.sh, for real, on an Ubuntu that is thrown away afterwards.
#
#   bash apps/server/test/setupOnLinux.sh apps/server/sidepiper-server-<version>.tar.gz
#
# It needs systemd and sudo without a password. It removes Node.js and the SSH server of this system, makes the account
# "casey", replaces root's SSH keys, and leaves all of that behind. Node.js and the system's packages come from the internet, as they do for a user.
# The release of SidePiper, Claude Code and its installer are stand-ins.
set -uo pipefail

PACKAGE=$(readlink -f "${1:?Name the package}")
SETUP=$(readlink -f "$(dirname "$0")/../dist/setup.sh")
NAME=casey
PASSWORD=an-invented-password-7
SERVER_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

refuse() {
  echo "Refused, and nothing was changed: $1" >&2
  exit 2
}

# It changes the whole system, so it must never run on a server that somebody uses.
[ -f /etc/sidepiper-throwaway ] || refuse 'this system is not marked as one that may be thrown away. If it really is one: sudo touch /etc/sidepiper-throwaway'
[ "$(id -u)" != 0 ] && sudo -n true 2> /dev/null || refuse 'run this without sudo, from an account that can use sudo without a password.'
for place in /opt/sidepiper /etc/systemd/system/sidepiper.service "/home/$NAME"; do [ ! -e "$place" ] || refuse "$place is there already."; done

# --- Helpers ---

# Not in a home folder, because more than one account uses it.
WORK=$(mktemp -d)
chmod 755 "$WORK"
FAILURES=0
trap 'rm -rf "$WORK"' EXIT

result() { # <0 if it went well> <what was expected>
  if [ "$1" = 0 ]; then
    echo "ok      $2"
  else
    echo "FAILED  $2"
    tail -n 8 "$WORK/output" | sed -E 's/(^|[^A-Za-z0-9_-])[A-Za-z0-9_-]{43}([^A-Za-z0-9_-]|$)/\1<access key>\2/g; s/^/        | /'
    FAILURES=$((FAILURES + 1))
  fi
}

check() { # <what is expected> <command that succeeds if it is so>
  "${@:2}" > "$WORK/output" 2>&1
  result $? "$1"
}

also() { # <what is expected> <text that the last command said>
  grep -q -e "$2" "$WORK/output"
  result $? "... $1"
}

not() { ! "$@"; }

# Runs a command in a terminal of its own, and types there: each answer once the text before it has shown up. It has to end
# with this exit code, and to have asked for nothing else.
types() { # <what is expected> <exit code> <command> [<text> <answer>]...
  local expected=$1 code=$2 command=$3 program seen=0 end answered=yes
  shift 3
  rm -f "$WORK/keyboard" && mkfifo "$WORK/keyboard"
  : > "$WORK/output"
  script --quiet --return --flush --command "$command" /dev/null < "$WORK/keyboard" >> "$WORK/output" 2>&1 &
  program=$!
  exec 3> "$WORK/keyboard"
  while [ $# -gt 0 ]; do
    end=$((SECONDS + 300))
    until tail -c "+$((seen + 1))" "$WORK/output" | grep -q -e "$1"; do
      if [ $SECONDS -ge $end ] || ! kill -0 "$program" 2> /dev/null; then answered="never asked: $1" && break 2; fi
      sleep 0.2
    done
    # A question for a password drops what was typed before it.
    sleep 0.5
    seen=$(stat -c %s "$WORK/output")
    printf '%s\n' "$2" >&3
    shift 2
  done
  # One that still waits for something gets no answer, and has to end with that.
  for ((end = SECONDS + 300; SECONDS < end; )); do
    kill -0 "$program" 2> /dev/null || break
    sleep 0.2
  done
  if kill -0 "$program" 2> /dev/null; then answered='still running after 5 minutes' && kill "$program"; fi
  wait "$program"
  local ended=$?
  exec 3>&-
  [ "$answered" = yes ] || echo "$answered" >> "$WORK/output"
  [ "$answered $ended" = "yes $code" ]
  result $? "$expected"
}

# Everything that setup.sh could change: its name, kind, permissions, owner, size and time.
OUTPUT=$(readlink /proc/$$/fd/1)
snapshot() {
  sudo find /etc /opt /usr/local "$HOME" /root \( -path "$OUTPUT" -o -path /etc/ssl/certs -o -name _diag \) -prune -o -printf '%p %y %m %u %s %T@ %l\n' | sort > "$WORK/$1"
}

# --- Stand-ins, and a server as if it were new ---

cp "$PACKAGE" "$WORK/package.tar.gz"
cp "$SETUP" "$WORK/setup.sh"
: > "$WORK/fetched" && chmod 666 "$WORK/fetched"
cat > "$WORK/claude" << 'CLAUDE'
#!/bin/sh
# SidePiper's server leaves out the settings of whoever is signed in.
[ "$1" != --setting-sources ] || shift 2
case "$*" in
  --version) echo '2.1.351 (Claude Code)' ;;
  'auth status')
    [ -e ~/.claude/signed-in ] || { echo '{ "loggedIn": false, "authMethod": "none" }' && exit 1; }
    echo '{ "loggedIn": true, "authMethod": "claude.ai", "subscriptionType": "max" }'
    ;;
  'auth login')
    printf 'Paste the code here: ' && read -r code && [ "$code" = right ] && mkdir -p ~/.claude && touch ~/.claude/signed-in
    ;;
esac
CLAUDE
echo "mkdir -p ~/.local/bin && install -m 755 $WORK/claude ~/.local/bin/claude" > "$WORK/install-claude.sh"
# Comes before the real one, for root and with sudo too.
sudo tee /usr/local/bin/curl > /dev/null << CURL
#!/bin/bash
for ((at = 1; at <= \$#; at++)); do if [ "\${!at}" = -o ]; then next=\$((at + 1)) && file=\${!next}; fi; done
echo "\$(id -un) \${*: -1}" >> $WORK/fetched
case \${*: -1} in
  https://github.com/alireza-montazeri/sidepiper/releases/download/v*/$(basename "$PACKAGE")) cp $WORK/package.tar.gz "\$file" ;;
  https://claude.ai/install.sh) cp $WORK/install-claude.sh "\$file" ;;
  https://nodejs.org/dist/latest-v24.x/*) exec /usr/bin/curl "\$@" ;;
  *) echo "Nobody expected this address: \${*: -1}" >&2 && exit 6 ;;
esac
CURL
sudo chmod 755 /usr/local/bin/curl
sudo rm -rf /usr/local/bin/{node,npm,npx,corepack} /usr/local/lib/node_modules /usr/local/include/node
# One by one, because a name that the system doesn't know stops the whole command.
for package in openssh-server nodejs; do sudo env DEBIAN_FRONTEND=noninteractive apt-get purge -y "$package" > /dev/null 2>&1; done
check 'this server has no Node.js, Claude Code or SSH server' not env PATH=$SERVER_PATH sh -c 'command -v node || command -v claude || command -v sshd'
# The key that whoever rented the server signs in with, after one that many rented servers give root, which opens nothing.
for key in key sent-away; do ssh-keygen -q -t ed25519 -N '' -f "$WORK/$key"; done
{ printf 'no-port-forwarding,command="echo Please sign in as another user" ' && cat "$WORK/sent-away.pub" "$WORK/key.pub"; } > "$WORK/keys"
# Some systems give every new account a folder for keys, which others can look into.
sudo install -d -m 755 /etc/skel/.ssh
sudo install -d -m 700 /root/.ssh && sudo install -m 600 "$WORK/keys" /root/.ssh/authorized_keys

# --- Where it refuses, and what a "no" does ---

echo
snapshot before
mine="env PATH=$SERVER_PATH bash $WORK/setup.sh"
check 'without a terminal, it says how to run it' sh -c "! $mine < /dev/null"
also 'in a terminal' 'run it in a terminal there: bash setup.sh'
types 'read straight into bash, it says so too' 1 "cat $WORK/setup.sh | bash"
also 'in a terminal' 'run it in a terminal there: bash setup.sh'
types 'with sudo, it asks to be run without' 1 "sudo bash $WORK/setup.sh"
also 'by name' 'Run this without sudo'
types 'the file from the source code refuses to run' 1 "bash $(dirname "$0")/../setup.sh"
also 'and says where the right one is' 'sidepiper/releases'
printf 'ID=fedora\n' > "$WORK/os-release"
types 'on another Linux, it names the guide' 1 "sudo unshare --mount sh -c 'mount --bind $WORK/os-release /etc/os-release && exec bash $WORK/setup.sh'"
also 'of its own version' 'blob/v[0-9.]*/apps/server/install/GUIDE.md'
types 'an account whose sudo asks for no password is offered one of its own, and with two times no, nothing happens' 1 "$mine" \
  'Make such an account now? Type yes or no: ' no 'Go on? Type yes or no: ' no
for text in 'packages of your system: .*openssh-server' 'reached with SSH' 'Node.js 24 from nodejs.org' "Anthropic's own installer" 'sign in to Claude' 'Install SidePiper [0-9]' 'Nothing was changed'; do
  also "it said: $text" "$text"
done
types 'an answer that is neither is asked for again, and Ctrl+D ends it' 1 "$mine" \
  'Make such an account now? Type yes or no: ' maybe 'Make such an account now? Type yes or no: ' $'\x04'
also 'and it says how to go on later' 'run this again: bash setup.sh'
snapshot after
check 'none of this changed anything' diff "$WORK/before" "$WORK/after"
check '... or fetched anything' [ ! -s "$WORK/fetched" ]

# --- From nothing to a running SidePiper, as root ---

echo
as_root="sudo env -u SUDO_USER -u SUDO_UID -u SUDO_GID -u SUDO_COMMAND LC_ALL=C.UTF-8 PATH=$SERVER_PATH"
types 'as root, it makes an account, and sets up everything there' 0 \
  "$as_root SSH_CONNECTION='198.51.100.7 50000 203.0.113.10 2222' bash $WORK/setup.sh" \
  'Name for the account.*: ' 'Not A Name' \
  'Use small letters' daemon \
  'daemon belongs to the system' $NAME \
  'Go on? Type yes or no: ' yes \
  'New password: ' "$PASSWORD" \
  'Retype new password: ' "$PASSWORD" \
  'Go on? Type yes or no: ' yes \
  '[Pp]assword.*: ' "$PASSWORD" \
  'Paste the code here: ' right
also 'and says what happens with the SSH keys' "SSH keys .* will open $NAME too"
also 'and for whom the rest is' "for the account $NAME:"
also 'and that SidePiper runs' 'is installed and running'
also 'and that Claude is signed in' 'signed in with a subscription'
also 'and what to enter in VS Code' "enter $NAME@203.0.113.10:2222 in SidePiper"
also 'and that the SSH key is there' 'has an SSH key already'
not grep -q -e "$PASSWORD" "$WORK/output"
result $? '... and never shows the password'
as_casey() { sudo --login --user=$NAME -- "$@"; }
check 'SidePiper runs as that account' [ "$(systemctl show sidepiper --property User --value) $(systemctl is-active sidepiper)" = "$NAME active" ]
check '... which can get administrator rights' sh -c "id -nG $NAME | grep -qw sudo"
check '... but not without its password' not as_casey sudo -k -n true
check '... and has Node.js 24' sh -c "sudo --login --user=$NAME -- node --version | grep '^v24\.'"
check '... which belongs to root' [ "$(stat -c %U /usr/local/bin/node)" = root ]
check '... and Claude Code, which nobody else has' [ "$(sudo stat -c %U /home/$NAME/.local/bin/claude) $(sudo ls -d /root/.local/bin/claude 2> /dev/null)" = "$NAME " ]
printf '%s\n' "$NAME 700 .ssh" "$NAME 600 .ssh/authorized_keys" > "$WORK/private"
check 'only that account can open its SSH folder' sudo sh -c "cd /home/$NAME && stat -c '%U %a %n' .ssh .ssh/authorized_keys | diff $WORK/private -"
check '... and only the key that opens root without limits is in it' [ "$(sudo cat /home/$NAME/.ssh/authorized_keys)" = "$(cat "$WORK/key.pub")" ]
with_ssh() { ssh -i "$WORK/key" -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null $NAME@127.0.0.1 "$@"; }
[ "$(with_ssh cat .sidepiper/access-key 2> "$WORK/output" | tr -d '\n' | wc -c)" = 43 ]
result $? 'with the key from before, SSH leads to the new account and its access key, as VS Code needs it'
check 'nothing that it fetched is left' [ -z "$(sudo find /tmp -name 'sidepiper-server-*' -o -name 'SHASUMS256.txt' -o -name install-claude.sh | grep -v "^$WORK")" ]
check 'root fetched nothing' not grep '^root ' "$WORK/fetched"

# --- Again ---

echo
snapshot before
again="sudo --login --user=$NAME -- bash sidepiper-setup.sh"
types 'run again, it finds everything there' 0 "$again" '[Pp]assword.*: ' "$PASSWORD"
also 'and says that nothing was changed' 'Nothing was changed'
types 'as root again, it goes on in the account that is there' 0 "$as_root bash $WORK/setup.sh" '[Pp]assword.*: ' "$PASSWORD"
also 'and says so' "installed for the account $NAME"
also 'and says that nothing was changed' 'Nothing was changed'
types 'from another account, it says where to go' 1 "$mine"
also 'by name' "already installed here for $NAME"
snapshot after
check 'none of this changed anything' diff "$WORK/before" "$WORK/after"

# --- When something is wrong ---

echo
sudo cp /opt/sidepiper/current/VERSION "$WORK/version" && echo 99.0.0 | sudo tee /opt/sidepiper/current/VERSION > /dev/null
types 'a script that is older than what is installed changes nothing' 1 "$again"
also 'and says where the new one is' '99.0.0 is installed here, which is newer than this script'
sudo cp "$WORK/version" /opt/sidepiper/current/VERSION
echo yes | sudo sidepiper uninstall > /dev/null 2>&1
sudo rm "/home/$NAME/.claude/signed-in"
echo damaged >> "$WORK/package.tar.gz"
types 'a package that is not the one of this version is not used' 1 "$again" \
  'Go on? Type yes or no: ' yes '[Pp]assword.*: ' "$PASSWORD"
also 'and it says why' 'not the one that belongs to this script'
check '... and nothing was installed' not test -e /opt/sidepiper/current
cp "$PACKAGE" "$WORK/package.tar.gz"
types 'if the sign-in to Claude goes wrong, SidePiper is installed anyway' 0 "$again" \
  'Go on? Type yes or no: ' yes '[Pp]assword.*: ' "$PASSWORD" 'Paste the code here: ' wrong
also 'and it says how to sign in later' 'Sign in later with: claude auth login'
also 'and that SidePiper runs' 'is installed and running'

echo
[ "$FAILURES" = 0 ] || { echo "$FAILURES checks failed."; exit 1; }
echo 'All checks passed.'
