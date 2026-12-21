#!/bin/bash
# Installs, updates, goes back and uninstalls SidePiper for real, on a Linux that may be thrown away afterwards.
#
#   bash apps/server/test/installOnLinux.sh apps/server/sidepiper-server-0.1.0.tar.gz
#
# It needs systemd, sudo without a password, Node.js 24, and this repository with its packages installed. Claude is played
# by test/fake-claude. _docs/v0.1/task-07/PRACTICE.md says how to make a system for it.
set -uo pipefail

PACKAGE=$(readlink -f "${1:?Name the package}")
REPOSITORY=$(readlink -f "$(dirname "$0")/../../..")
PLACES=(/opt/sidepiper /etc/systemd/system/sidepiper.service /usr/local/bin/sidepiper)

refuse() {
  echo "Refused, and nothing was changed: $1" >&2
  exit 2
}

# It removes SidePiper and its conversations, so it must never run on a server that somebody uses.
[ -f /etc/sidepiper-throwaway ] || refuse 'this system is not marked as one that may be thrown away. If it really is one: sudo touch /etc/sidepiper-throwaway'
for place in "${PLACES[@]}" ~/.sidepiper; do [ ! -e "$place" ] || refuse "SidePiper is or was used here ($place)."; done
[ ! -e ~/.claude/.credentials.json ] || refuse 'Claude Code is signed in here.'
[ "$(id -u)" != 0 ] && sudo -n true 2> /dev/null || refuse 'run this without sudo, from an account that can use sudo without a password.'

# --- Helpers ---

# In the home folder, because the service has a /tmp of its own.
WORK=$(mktemp -d ~/install-check-XXXXXX)
FAKE=$WORK/fake
NODE=$(type -P node)
FAILURES=0

leave() {
  [ -z "$(jobs -p)" ] || kill $(jobs -p) 2> /dev/null
  rm -rf "$WORK"
}
trap leave EXIT

result() { # <0 if it went well> <what was expected>
  if [ "$1" = 0 ]; then
    echo "ok      $2"
  else
    echo "FAILED  $2"
    sed 's/^/        | /' "$WORK/output"
    FAILURES=$((FAILURES + 1))
  fi
}

check() { # <what is expected> <command that succeeds if it is so>
  "${@:2}" > "$WORK/output" 2>&1
  result $? "$1"
}

says() { # <what is expected> <exit code> <text it says> <command>
  "${@:4}" > "$WORK/output" 2>&1 < "${ANSWERS:-/dev/null}"
  local code=$?
  [ "$code" = "$2" ] && grep -q -e "$3" "$WORK/output"
  result $? "$1"
}

also() { # <what is expected> <text that the last command said>
  grep -q -e "$2" "$WORK/output"
  result $? "... $1"
}

not() { ! "$@"; }

# Every file that the installer could touch: its name, kind, permissions, owner, size and time.
snapshot() {
  sudo find /etc /opt /usr/local "$HOME" -path "$WORK" -prune -o -printf '%p %y %m %u %s %T@ %l\n' | sort > "$WORK/$1"
}

unpack() { # <package> <folder>
  mkdir -p "$WORK/$2" && tar -xzf "$1" -C "$WORK/$2" --strip-components=1
}

mkdir -p "$WORK/bin" "$WORK/empty" "$FAKE"/{memory,holding,running}
touch "$FAKE"/{calls,asked,received}.jsonl
echo '{"signIn":"subscription","reply":[{"write":"One "},"hold",{"write":"two"}]}' > "$FAKE/scenario.json"
printf '#!/bin/sh\nexec %s %s/test/fake-claude/program.ts %s "$@"\n' "$NODE" "$REPOSITORY" "$FAKE" > "$WORK/bin/claude"
chmod +x "$WORK/bin/claude"
# Everything the system has, without a Node.js or Claude Code that it may have too.
mkdir "$WORK/system" && ln -s /usr/bin/* "$WORK/system" && rm -f "$WORK/system"/{node,claude}
export PATH="$WORK/bin:$PATH"
# Must never reach the service.
export ANTHROPIC_API_KEY=an-invented-key-of-the-shell

# --- The package ---

unpack "$PACKAGE" a
cd "$WORK/a" || exit 2
find . -type f | sort | sed 's|^\./||' > "$WORK/contents"
check 'the package holds what it should, and nothing else' diff "$WORK/contents" - << 'CONTENTS'
GUIDE.md
SHA256SUMS
VERSION
common.sh
https/Caddyfile
https/cloudflare-tunnel.yml
install.sh
sidepiper
sidepiper-server.mjs
sidepiper.service
CONTENTS
check 'its checksums match' sha256sum --check --strict SHA256SUMS
check 'its text files have Linux line endings' not grep -rlU $'\r' . --exclude=sidepiper-server.mjs

# --- Checking the system ---

snapshot before
says 'a server that has everything passes the check' 0 'ready for SidePiper' bash install.sh --check
says 'a missing Node.js is reported with the commands for it' 1 'nodejs.org/dist/latest-v24' env PATH="$WORK/bin:$WORK/system" bash install.sh
mkdir "$WORK/old" && printf '#!/bin/sh\n[ "$2" = process.versions.node ] && echo 20.19.5 || echo /usr/bin/node\n' > "$WORK/old/node" && chmod +x "$WORK/old/node"
says 'an old Node.js is reported with its version' 1 'version 20.19.5. SidePiper needs 24' env PATH="$WORK/old:$PATH" bash install.sh
says 'a missing Claude Code is reported with the command for it' 1 'claude.ai/install.sh | bash' env HOME="$WORK/empty" PATH="$(dirname "$NODE"):$WORK/system" bash install.sh
says 'everything that is missing is reported at once' 1 'claude.ai/install.sh' env HOME="$WORK/empty" PATH="$WORK/system" bash install.sh
also 'Node.js included' 'nodejs.org'
node -e 'require("node:net").createServer().listen(8765, "127.0.0.1")' &
sleep 0.5
says 'a port that is taken is reported with another one' 1 'install.sh --port 8766' bash install.sh
says '... and another port can be chosen' 0 'ready for SidePiper' bash install.sh --check --port 8766
kill %1; wait %1 2> /dev/null
sed 's/^MemTotal:.*/MemTotal: 1900000 kB/' /proc/meminfo > "$WORK/meminfo"
# In a view of the system of its own, so that nothing really changes.
elsewhere() { sudo unshare --mount bash -c "mount --bind $WORK/empty /run/systemd && mount --bind $WORK/meminfo /proc/meminfo && exec runuser -u $USER -- env PATH='$PATH' bash install.sh"; }
says 'a system without systemd is reported' 1 'does not run systemd' elsewhere
also 'and little memory is only a note' '^Note: This server has 1855 MB'
says 'it refuses to run as root' 1 'Run this without sudo' sudo bash install.sh
unpack "$PACKAGE" damaged && echo '# changed' >> "$WORK/damaged/common.sh"
says 'a damaged package is refused' 1 'damaged or not complete' bash "$WORK/damaged/install.sh"
snapshot after
check 'none of this changed anything on the system' diff "$WORK/before" "$WORK/after"

# --- The end ---

echo
[ "$FAILURES" = 0 ] || { echo "$FAILURES checks failed."; exit 1; }
echo 'All checks passed.'
