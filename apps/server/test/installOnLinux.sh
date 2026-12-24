#!/bin/bash
# Installs, updates, goes back and uninstalls SidePiper for real, on a Linux that may be thrown away afterwards.
#
#   bash apps/server/test/installOnLinux.sh apps/server/sidepiper-server-<version>.tar.gz
#
# It needs systemd, sudo without a password, Node.js 24, and this repository with its packages installed. Claude is played
# by test/fake-claude.
set -uo pipefail

PACKAGE=$(readlink -f "${1:?Name the package}")
# The folder in it has the same name, with the version.
FOLDER=$(basename "$PACKAGE" .tar.gz)
REPOSITORY=$(readlink -f "$(dirname "$0")/../../..")
PLACES=(/opt/sidepiper /etc/systemd/system/sidepiper.service /etc/systemd/system/sidepiper.socket /usr/local/bin/sidepiper)

refuse() {
  echo "Refused, and nothing was changed: $1" >&2
  exit 2
}

# It removes SidePiper and its conversations, so it must never run on a server that somebody uses.
[ -f /etc/sidepiper-throwaway ] || refuse 'this system is not marked as one that may be thrown away. If it really is one: sudo touch /etc/sidepiper-throwaway'
for place in "${PLACES[@]}" ~/.sidepiper; do [ ! -e "$place" ] || refuse "SidePiper is or was used here ($place)."; done
[ ! -e ~/.claude/.credentials.json ] || refuse 'Claude Code is signed in here.'
[ "$(id -u)" != 0 ] && sudo -n true 2> /dev/null || refuse 'run this without sudo, from an account that can use sudo without a password.'
# A group of the owner's that the service must not have. It is removed again at the end.
GROUP=sidepiper-check
! getent group "$GROUP" > /dev/null || refuse "the group $GROUP is there already."
# The installer makes ~/.ssh if it is missing, and leaves it. This script takes it away again if it was missing.
[ -e ~/.ssh ] && SSH_WAS_THERE=yes || SSH_WAS_THERE=no
# Homebrew's folder, the home folder of another account, one that is a link and where it leads, and something that runs for
# the owner. All of them are made here, and removed at the end.
HOMEBREW=/home/linuxbrew OTHER_HOME=/home/sidepiper-check LINKED_HOME=/home/sidepiper-link REAL_HOME=/srv/sidepiper-check
RUNS_FOR_OWNER=/run/user/sidepiper-check
MADE_HERE=("$HOMEBREW" "$OTHER_HOME" "$LINKED_HOME" "$REAL_HOME" "$RUNS_FOR_OWNER")
for place in "${MADE_HERE[@]}"; do [ ! -e "$place" ] && [ ! -L "$place" ] || refuse "$place is there already."; done

# --- Helpers ---

# In the home folder, because the service has a /tmp of its own.
WORK=$(mktemp -d ~/install-check-XXXXXX)
FAKE=$WORK/fake
NODE=$(type -P node)
FAILURES=0

leave() {
  jobs -p | xargs --no-run-if-empty kill 2> /dev/null
  rm -rf "$WORK"
  ! getent group "$GROUP" > /dev/null || sudo groupdel "$GROUP"
  sudo rm -rf "${MADE_HERE[@]}"
  if [ "$SSH_WAS_THERE" = no ]; then rmdir ~/.ssh 2> /dev/null; fi
}
trap leave EXIT

# Anything that looks like an access key, so that a failed check never shows one, also in the log of an automatic check.
hide_keys() { sed -E 's/(^|[^A-Za-z0-9_-])[A-Za-z0-9_-]{43}([^A-Za-z0-9_-]|$)/\1<access key>\2/g'; }

result() { # <0 if it went well> <what was expected>
  if [ "$1" = 0 ]; then
    echo "ok      $2"
  else
    echo "FAILED  $2"
    hide_keys < "$WORK/output" | sed 's/^/        | /'
    FAILURES=$((FAILURES + 1))
  fi
}

# What every command said, except where the access key was asked for, to find a key that shows where it shouldn't.
keep_said() { # <command>
  case "$*" in 'sidepiper key'*) ;; *) cat "$WORK/output" >> "$WORK/said" ;; esac
}

check() { # <what is expected> <command that succeeds if it is so>
  "${@:2}" > "$WORK/output" 2>&1
  result $? "$1"
  keep_said "${@:2}"
}

says() { # <what is expected> <exit code> <text it says> <command>
  "${@:4}" > "$WORK/output" 2>&1 < "${ANSWERS:-/dev/null}"
  local code=$?
  [ "$code" = "$2" ] && grep -q -e "$3" "$WORK/output"
  result $? "$1"
  keep_said "${@:4}"
}

also() { # <what is expected> <text that the last command said>
  grep -q -e "$2" "$WORK/output"
  result $? "... $1"
}

not() { ! "$@"; }

# Every file that the installer could touch: its name, kind, permissions, owner, size and time. Without the file that the
# output of this script goes to, if there is one, the certificates, which the system's own updates change at any time, and
# the log of the program that runs this on GitHub.
OUTPUT=$(readlink /proc/$$/fd/1)
snapshot() {
  sudo find /etc /opt /usr/local "$HOME" \( -path "$WORK" -o -path "$OUTPUT" -o -path /etc/ssl/certs -o -name _diag \) -prune -o -printf '%p %y %m %u %s %T@ %l\n' | sort > "$WORK/$1"
}

wait_for() { # <seconds> <command>
  local end=$((SECONDS + $1))
  until "${@:2}" > /dev/null 2>&1; do
    [ $SECONDS -lt $end ] || return 1
    sleep 0.2
  done
}

# --- What the extension and the owner would do ---

SERVER=http://127.0.0.1:8765
KEY_FILE=~/.sidepiper/access-key

# The key goes in through the back, because everyone can see what a program was started with. It is never in a variable or
# an argument either, so that a trace of this script doesn't show it.
ask() { # <file with the key> <curl's arguments>
  { printf 'header = "Authorization: Bearer ' && tr -d '\n' < "$1" && printf '"\n'; } | curl -sS -m 20 -K - "${@:2}"
}

answers_with() { # <status> <file with the key> <path>
  [ "$(ask "$2" -m 2 -o /dev/null -w '%{http_code}' "$SERVER$3" 2> /dev/null)" = "$1" ]
}

is_up() { answers_with 200 "$KEY_FILE" /v1/health; }

shows_key() { grep -qxF -f "$KEY_FILE" "$WORK/output"; }

lists() { # <conversation>
  local events
  events=$(ask "$KEY_FILE" -m 2 "$SERVER/v1/events?project=project-one" 2> /dev/null)
  [[ $events == *"$1"* ]]
}

# Starts a conversation, in which Claude then works until it is told to go on. Its ID is in CHAT.
start_chat() {
  local working
  working=$(working_claudes)
  CHAT=$(ask "$KEY_FILE" -d '{"project":"project-one","mode":"chat"}' "$SERVER/v1/sessions" | sed 's/.*"id":"\([^"]*\)".*/\1/')
  ask "$KEY_FILE" -o /dev/null -d '{"text":"Count"}' "$SERVER/v1/sessions/$CHAT/messages?project=project-one"
  wait_for 10 works_on $((working + 1))
}

works_on() { [ "$(working_claudes)" = "$1" ]; }

# The fake leaves a file with its number while it holds. One that was ended leaves it behind.
working_claudes() {
  local file count=0
  for file in "$FAKE"/holding/*; do
    if kill -0 "$(basename "$file")" 2> /dev/null; then count=$((count + 1)); fi
  done
  echo $count
}

service() { systemctl show sidepiper --property "$1" --value; }

# Whether another user of the server could listen on this port now. It lets go of it at once.
can_take_port() { # <port>
  sudo -n -u nobody "$NODE" -e '
    require("node:net").createServer().once("error", () => process.exit(1))
      .listen(Number(process.argv[1]), "127.0.0.1", () => process.exit(0))' "$1"
}

# Another user who tries again and again to take the port, until it is stopped, and writes "took" if it ever could.
watch_port() { # <port>
  # shellcheck disable=SC2024 # On purpose: what it finds goes to a file of this script.
  sudo -n -u nobody "$NODE" -e '
    const port = Number(process.argv[1]);
    const net = require("node:net");
    const again = () => net.createServer().once("error", () => setImmediate(again))
      .listen(port, "127.0.0.1", function () { console.log("took"); this.close(again); });
    again();' "$1" > "$WORK/took" &
  WATCHER=$!
}
stop_watching() { kill "$WATCHER" && wait "$WATCHER" 2> /dev/null; cp "$WORK/took" "$WORK/output"; ! grep -q took "$WORK/took"; }

# The numbers of the processes that hold a port, such as "1 1234", where 1 is the system itself.
holders() { sudo ss -Hltnp "src 127.0.0.1:$1" | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -n | xargs; }
system_holds() { [[ " $(holders "$1") " == *' 1 '* ]]; }
listening_socket() { sudo ss -Hltne "src 127.0.0.1:$1" | grep -o 'ino:[0-9]*' | cut -d: -f2; }
has_socket() { sudo find "/proc/$1/fd" -lname "socket:\[$2\]" | grep -q .; } # <process> <socket>

# Another user of the server who takes SidePiper's port, answers as SidePiper would, and writes down what it is sent.
# It takes the port at once, or once the settings of SidePiper name it, so after the installer has checked it.
impostor() { # <port> [--when-named]
  # shellcheck disable=SC2024 # On purpose: what it is sent goes to a file of this script, not one of nobody's.
  sudo -n -u nobody "$NODE" -e '
    const [port, when] = process.argv.slice(1);
    const listen = () => require("node:net").createServer((socket) => socket.on("data", (data) => {
      process.stdout.write(data);
      socket.end("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n" +
        JSON.stringify({ name: "sidepiper", version: "0.1.0", claude: { state: "signedIn", billing: "subscription" } }));
    })).listen(Number(port), "127.0.0.1");
    if (!when) listen();
    else {
      const named = () => { try { return require("node:fs").readFileSync("/opt/sidepiper/settings", "utf8").includes(`PORT=${port}\n`); } catch { return false; } };
      const wait = setInterval(() => { if (named()) { clearInterval(wait); listen(); } }, 2);
    }' "$@" > "$WORK/caught" &
  IMPOSTOR=$!
}
stop_impostor() { kill "$IMPOSTOR" && wait "$IMPOSTOR" 2> /dev/null; }
caught_no_key() { not grep -q -F -f "$KEY_FILE" "$WORK/caught"; }

unpack() { # <package> <folder>
  mkdir -p "$WORK/$2" && tar -xzf "$1" -C "$WORK/$2" --strip-components=1
}

# Another build of the same version: the package with one more line in the server program. Gives <name>.tar.gz.
repack() { # <name> <line>
  local folder=$WORK/$1/$FOLDER
  unpack "$PACKAGE" "$1/$FOLDER"
  echo "$2" >> "$folder/sidepiper-server.mjs"
  (cd "$folder" && find . -type f ! -name SHA256SUMS -printf '%P\n' | sort | xargs sha256sum > "$WORK/sums" && mv "$WORK/sums" SHA256SUMS)
  tar -czf "$WORK/$1.tar.gz" -C "$WORK/$1" $FOLDER
}

# A package with something in it that SidePiper never makes, and checksums that fit, so that only a check of what it holds
# can find it. Its install.sh leaves the file "ran" once it runs as root. Gives the folder odd/<name>/$FOLDER.
odd() { # <name> <commands, run in its folder>
  local folder=$WORK/odd/$1/$FOLDER
  unpack "$PACKAGE" "odd/$1/$FOLDER"
  sed -i "2i [ \"\$(id -u)\" != 0 ] || touch $WORK/ran" "$folder/install.sh"
  (cd "$folder" && find . ! -type d ! -name SHA256SUMS -printf '%P\n' | sort | xargs sha256sum > "$WORK/sums" && mv "$WORK/sums" SHA256SUMS && eval "$2")
}

mkdir -p "$WORK/bin" "$WORK/empty" "$FAKE"/{memory,holding,running,alive}
touch "$FAKE"/{calls,asked,received}.jsonl
echo '{"signIn":"subscription","reply":[{"write":"One "},"hold",{"write":"two"}]}' > "$FAKE/scenario.json"
# Says what it can do of all that the stricter settings of the service forbid.
cat > "$WORK/could-do" << 'COULD'
[ ! -e /proc/1 ] || echo 'see the processes of others'
[ ! -e /proc/meminfo ] || echo 'see the memory of the system'
! unshare --user true || echo 'make namespaces'
! setarch "$(uname -m)" -R true || echo 'change its personality'
[ "$(ulimit -Hc)" = 0 ] || echo 'leave a core file'
COULD
cat > "$WORK/bin/claude" << CLAUDE
#!/bin/sh
# Leaves a mark if it can read a file that only another group of the owner's may read.
! cat $WORK/group-only > /dev/null 2>&1 || touch $FAKE/read-group-only
sh $WORK/could-do > $FAKE/could-do 2> /dev/null
# While the file "hungry" is there, a conversation does nothing but use up the memory.
case "$FAKE/hungry \$*" in
  *stream-json*) [ ! -e $FAKE/hungry ] || exec $NODE -e 'const all = []; setInterval(() => all.push(Buffer.alloc(2e7, 1)), 20)' ;;
esac
exec $NODE $REPOSITORY/test/fake-claude/program.ts $FAKE "\$@"
CLAUDE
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
LICENSE
SHA256SUMS
THIRD-PARTY-LICENSES.txt
VERSION
common.sh
install.sh
sidepiper
sidepiper-server.mjs
sidepiper.service
sidepiper.socket
CONTENTS
check 'its checksums match' sha256sum --check --strict SHA256SUMS
check 'its text files have Linux line endings' not grep -rlU $'\r' . --exclude=sidepiper-server.mjs

# --- Checking the system ---

# Before any snapshot, because it changes the system's list of groups. Neither the script nor the service has the group
# until the owner signs in anew, unless the service takes every group of the owner as it starts.
sudo groupadd "$GROUP" && sudo usermod -aG "$GROUP" "$USER"
echo 'Only for the group' > "$WORK/group-only" && sudo chown "root:$GROUP" "$WORK/group-only" && sudo chmod 640 "$WORK/group-only"
snapshot before
says 'a server that has everything passes the check' 0 'ready for SidePiper' bash install.sh --check
says 'a missing Node.js is reported with the commands for it' 1 'nodejs.org/dist/latest-v24' env PATH="$WORK/bin:$WORK/system" bash install.sh
mkdir "$WORK/old" && printf '#!/bin/sh\n[ "$2" = process.versions.node ] && echo 20.19.5 || echo /usr/bin/node\n' > "$WORK/old/node" && chmod +x "$WORK/old/node"
says 'an old Node.js is reported with its version' 1 'version 20.19.5. SidePiper needs 24' env PATH="$WORK/old:$PATH" bash install.sh
sudo mkdir -p "$OTHER_HOME/bin" "$HOMEBREW/.linuxbrew/bin" && sudo ln -s "$NODE" "$OTHER_HOME/bin/node" && sudo cp "$WORK/bin/claude" "$OTHER_HOME/claude"
mkdir "$WORK/linked" && ln -s "$OTHER_HOME/claude" "$WORK/linked/claude"
says "a Node.js in another account's home folder, which the service can't see, is reported" 1 "can't start $OTHER_HOME/bin/node" env PATH="$OTHER_HOME/bin:$PATH" bash install.sh --check
says '... and so is a link to a Claude Code there' 1 "can't start $WORK/linked/claude" env PATH="$WORK/linked:$PATH" bash install.sh --check
says 'a missing Claude Code is reported with the command for it' 1 'claude.ai/install.sh | bash' env HOME="$WORK/empty" PATH="$(dirname "$NODE"):$WORK/system" bash install.sh
says 'everything that is missing is reported at once' 1 'claude.ai/install.sh' env HOME="$WORK/empty" PATH="$WORK/system" bash install.sh
also 'Node.js included' 'nodejs.org'
node -e 'require("node:net").createServer().listen(8765, "127.0.0.1")' &
sleep 0.5
says 'a port that is taken is reported with another one' 1 'install.sh --port 8766' bash install.sh
says '... and another port can be chosen' 0 'ready for SidePiper' bash install.sh --check --port 8766
says '... which has to be named' 1 'For example: bash install.sh --port 8766' bash install.sh --port
kill %1; wait %1 2> /dev/null
sed 's/^MemTotal:.*/MemTotal: 1900000 kB/' /proc/meminfo > "$WORK/meminfo"
# In a view of the system of its own, so that nothing really changes.
elsewhere() { sudo unshare --mount bash -c "mount --bind $WORK/empty /run/systemd && mount --bind $WORK/meminfo /proc/meminfo && exec runuser -u $USER -- env PATH='$PATH' bash install.sh"; }
says 'a system without systemd is reported' 1 'does not run systemd' elsewhere
also 'and little memory is only a note' '^Note: This server has 1855 MB'
says 'it refuses to run as root' 1 'Run this without sudo' sudo bash install.sh
touch "$WORK/not-a-program"
without_setpriv() { sudo unshare --mount bash -c "mount --bind $WORK/not-a-program /usr/bin/setpriv && exec runuser -u $USER -- env PATH='$PATH' bash install.sh"; }
says 'a missing setpriv is reported with the command for it' 1 'sudo apt install util-linux' without_setpriv
unpack "$PACKAGE" damaged && echo '# changed' >> "$WORK/damaged/common.sh"
says 'a damaged package is refused' 1 'damaged or not complete' bash "$WORK/damaged/install.sh"
# Stands in for sudo, to see whether the installer got as far as asking for administrator rights.
mkdir "$WORK/nosudo" && printf '#!/bin/sh\ntouch %s/asked-for-sudo\nexit 1\n' "$WORK" > "$WORK/nosudo/sudo" && chmod +x "$WORK/nosudo/sudo"
echo 'An outside file' > "$WORK/outside"
odd link 'mv GUIDE.md "$WORK/guide" && ln -s "$WORK/guide" GUIDE.md'
odd dots 'cp "$WORK/outside" .. && sha256sum ../outside >> SHA256SUMS'
odd absolute 'sha256sum "$WORK/outside" >> SHA256SUMS'
odd hidden 'cp GUIDE.md .profile && sha256sum .profile >> SHA256SUMS && sort -k 2 -o SHA256SUMS SHA256SUMS'
odd unlisted 'echo "Not in SHA256SUMS" > extra'
odd version 'echo "0.1.0/../../../tmp/x" > VERSION && sed -i "s|^.*  VERSION\$|$(sha256sum VERSION)|" SHA256SUMS'
for kind in link dots absolute hidden unlisted version; do
  rm -f "$WORK/asked-for-sudo"
  says "a package with an odd $kind is refused" 1 'never does' env PATH="$WORK/nosudo:$PATH" bash "$WORK/odd/$kind/$FOLDER/install.sh"
  check '... before administrator rights are used' not test -e "$WORK/asked-for-sudo"
done
snapshot after
check 'none of this changed anything on the system' diff "$WORK/before" "$WORK/after"

# --- Installing ---

own_files() { find ~ -path "$HOME/.claude*" -type f -exec sha256sum {} + | sort > "$WORK/$1"; }
mkdir -p ~/.claude && echo 'Belongs to Claude Code' > ~/.claude/install-check
mkdir -p ~/.ssh && echo 'An invented key' > ~/.ssh/install-check
own_files claude-before
cp "$WORK/before" "$WORK/before-installing"

says 'the installer installs and starts SidePiper' 0 'is installed and running' bash install.sh
also 'and says that Claude is signed in' 'signed in with a subscription'
also 'and what is left to do' 'Now connect from VS Code'
not grep -q -F -f "$KEY_FILE" "$WORK/output"
result $? '... without showing the access key'
check 'the access key opens it' is_up
check 'it starts with the system' systemctl is-enabled sidepiper
socket_unit() { systemctl show sidepiper.socket --property "$1" --value | tr ' ' '\n'; }
check '... and the system opens its port before anyone can sign in' [ "$(socket_unit WantedBy | grep -x sockets.target) $(socket_unit Before | grep -x sockets.target)" = 'sockets.target sockets.target' ]
check 'the system holds its port, and SidePiper took it from there in the process that systemd started' [ "$(holders 8765)" = "1 $(service MainPID)" ]
check "it runs as the owner's account" [ "$(ps -o user= -p "$(service MainPID)")" = "$USER" ]
check 'only this server can reach it' [ "$(ss -ltnH 'sport = :8765' | awk '{ print $4 }')" = 127.0.0.1:8765 ]
check 'only the owner can open its data' [ "$(stat -c '%U %a' ~/.sidepiper "$KEY_FILE" | xargs)" = "$USER 700 $USER 600" ]
check "it can't use sudo" grep -q $'^NoNewPrivs:\t1$' "/proc/$(service MainPID)/status"
rights() { grep -E '^Cap(Inh|Prm|Eff|Bnd|Amb):' "/proc/$1/status" | cut -f 2 | sort -u; }
check '... and has no rights of an administrator, not even to hand on' [ "$(rights "$(service MainPID)")" = 0000000000000000 ]
own_group() { [ "$(grep -E '^(Gid|Groups):' "/proc/$1/status" | cut -f 2- | xargs)" = "$(id -g) $(id -g) $(id -g) $(id -g)" ]; }
check "it has only the owner's own group, not $GROUP" own_group "$(service MainPID)"
check "it can't change the system" not sudo nsenter --target "$(service MainPID)" --mount touch /etc/sidepiper-check
# The stricter settings that Claude Code still runs with, as the system applied them (DESIGN D-122).
STRICT='LimitCORE=0
LockPersonality=yes
ProcSubset=pid
ProtectClock=yes
ProtectHome=tmpfs
ProtectHostname=yes
ProtectKernelLogs=yes
ProtectProc=invisible
RestrictAddressFamilies=AF_INET AF_INET6 AF_NETLINK AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
SystemCallArchitectures=native
SystemCallErrorNumber=1
TasksMax=512'
strict() { systemctl show sidepiper --property "$(cut -d= -f1 <<< "$STRICT" | paste -sd,)" | LC_ALL=C sort; }
check 'it has the stricter settings' diff <(LC_ALL=C sort <<< "$STRICT") <(strict)
system_calls() { systemctl show sidepiper --property SystemCallFilter --value | tr ' ' '\n' | grep -xE 'setresuid|ptrace|mount' | xargs; }
check '... and only the system calls of an ordinary service, which include those that setpriv needs' [ "$(system_calls)" = setresuid ]
# As the owner, with the files as the service sees them.
inside() { sudo nsenter --target "$(service MainPID)" --mount --setuid "$(id -u)" --setgid "$(id -g)" env HOME="$HOME" bash -c "$1"; }
check 'it can write where Claude Code keeps its files' inside 'touch ~/.claude/install-check ~/.claude.json.install-check && rm ~/.claude.json.install-check'
for attempt in 'cat ~/.ssh/install-check' 'echo key >> ~/.ssh/authorized_keys' 'mv ~/.ssh ~/.ssh-install-check'; do
  check "... but not: $attempt" not inside "$attempt"
done
# There the owner's own systemd listens while the owner is signed in, and would start anything outside the service, and
# there may be the owner's agents for SSH keys.
sudo mkdir -p "$RUNS_FOR_OWNER"
check "it can't reach what runs for the owner in /run/user" [ "$(ls -d "$RUNS_FOR_OWNER") $(inside 'ls -A /run/user && echo and nothing')" = "$RUNS_FOR_OWNER and nothing" ]
start_chat
sudo cat "/proc/$(service MainPID)/environ" "/proc/$(ls "$FAKE/holding")/environ" | tr '\0' '\n' > "$WORK/environment"
check "neither it nor Claude sees the API key of the owner's shell" not grep ANTHROPIC "$WORK/environment"
check "Claude Code doesn't update itself" [ "$(grep -c '^DISABLE_AUTOUPDATER=1$' "$WORK/environment")" = 2 ]
claude=$(ls "$FAKE/holding")
check "Claude has only the owner's own group too" own_group "$claude"
check '... and could not read the file of that group' not test -e "$FAKE/read-group-only"
# Only what this script can do itself shows anything: some systems forbid namespaces to every program.
sh "$WORK/could-do" > "$WORK/could-do-here" 2> /dev/null
check 'Claude tried what the stricter settings forbid' test -f "$FAKE/could-do"
while read -r act; do
  if grep -qxF "$act" "$WORK/could-do-here"; then
    check "... and can't $act" not grep -xF "$act" "$FAKE/could-do"
  else
    echo "skipped ... and can't $act: on this system no program can, or the command to try it is missing"
  fi
done < <(sed -n "s/.* || echo '\(.*\)'/\1/p" "$WORK/could-do")
port_socket=$(listening_socket 8765)
check 'SidePiper has the socket of its port' has_socket "$(service MainPID)" "$port_socket"
check "Claude doesn't get SidePiper's port" not has_socket "$claude" "$port_socket"
sudo cat "/proc/$claude/environ" | tr '\0' '\n' > "$WORK/claude-environment"
check '... nor is told about it' not grep '^LISTEN_' "$WORK/claude-environment"
check "Claude knows the owner's home folder" grep -x "HOME=$HOME" "$WORK/claude-environment"

echo
snapshot before
main=$(service MainPID)
says 'installing it again says that nothing was changed' 0 'already installed and running. Nothing was changed' bash install.sh
snapshot after
check '... which is true' diff "$WORK/before" "$WORK/after"
check '... and Claude goes on working' [ "$main $(working_claudes)" = "$(service MainPID) 1" ]

# --- When something ends ---

echo
sudo kill -KILL "$main"
check 'killed while Claude works, nobody else can take its port meanwhile' not can_take_port 8765
check '... and it comes back' wait_for 15 is_up
check '... as a new program' [ "$(service MainPID)" != "$main" ]
check '... and the old Claude is gone' works_on 0
check '... and the conversation is still there' lists "$CHAT"
start_chat
sudo systemctl stop sidepiper
check 'stopped while Claude works, it ends well' [ "$(service Result) $(service ExecMainStatus)" = 'success 0' ]
check '... and no Claude is left' works_on 0
check '... and nobody else can take its port while it is stopped' not can_take_port 8765
says 'restart starts it again' 0 'is running' sidepiper restart

sudo systemctl set-property --runtime sidepiper MemoryMax=400M MemorySwapMax=0
has_failed() { ask "$KEY_FILE" "$SERVER/v1/sessions/$hungry?project=project-one" | grep -q '"lastRequest":"failed"'; }
# How many programs of SidePiper the system has ended, because the memory was used up.
ended_by_system() { awk '$1 == "oom_kill" { print $2 }' /sys/fs/cgroup/system.slice/sidepiper.service/memory.events 2> /dev/null || echo 0; }
# Has one Claude use up the memory while another works. Says what ended, and fails unless it was that one alone.
only_the_hungry_one_ends() {
  local main before happened told=yes
  works_on 1 || start_chat || { echo 'No other Claude got to work.'; return 1; }
  main=$(service MainPID) before=$(ended_by_system)
  touch "$FAKE/hungry"
  hungry=$(ask "$KEY_FILE" -d '{"project":"project-one","mode":"chat"}' "$SERVER/v1/sessions" | sed 's/.*"id":"\([^"]*\)".*/\1/')
  ask "$KEY_FILE" -o /dev/null -d '{"text":"Eat"}' "$SERVER/v1/sessions/$hungry/messages?project=project-one"
  wait_for 30 has_failed || told=no
  rm "$FAKE/hungry"
  happened="ended by the system: $(($(ended_by_system) - before)), others at work: $(working_claudes), user told: $told, server: $(service MainPID)"
  echo "$happened (before: $main)"
  sudo journalctl -k --since -1min --no-pager -o cat | grep 'Killed process'
  [ "$happened" = "ended by the system: 1, others at work: 1, user told: yes, server: $main" ]
}
# Linux chooses what to end, and once on GitHub something else was gone too. So this may be tried twice, and says what
# happened. A setting that stops the whole service fails both times.
if ! only_the_hungry_one_ends > "$WORK/output" 2>&1; then
  echo 'NOTED   more than the Claude that used up the memory ended, so this is tried again'
  hide_keys < "$WORK/output" | sed 's/^/        | /'
  wait_for 30 is_up
  only_the_hungry_one_ends > "$WORK/output" 2>&1
fi
result $? 'a Claude that uses up the memory is ended by the system, and the server and the other Claude go on'
sudo rm -r /run/systemd/system.control/sidepiper.service.d && sudo systemctl daemon-reload

cp "$KEY_FILE" "$WORK/key" && echo damaged > "$KEY_FILE"
sudo systemctl restart sidepiper
started=$(service NRestarts)
# Like VS Code, which passes on each request of a window that tries again and again.
(
  end=$((SECONDS + 60))
  while [ $SECONDS -lt $end ]; do
    curl -s -o /dev/null -m 1 "$SERVER/v1/health"
    sleep 0.1
  done
) &
knocker=$!
sleep 3
asked=$SECONDS
says 'with a damaged key, status says what is wrong' 1 'access key in .* is damaged' sidepiper status
also 'and how to get a new key' 'sidepiper key --new'
check "... within 10 seconds ($((SECONDS - asked)))" [ $((SECONDS - asked)) -le 10 ]
check '... while the system still holds its port' system_holds 8765
check '... so nobody else can take it' not can_take_port 8765
wait "$knocker"
starts=$(($(service NRestarts) - started))
check "... and it tries again with pauses: $starts times in the minute in which a client kept connecting" [ "$starts" -le 8 ]
cp "$WORK/key" "$KEY_FILE"
check 'with the right key again, it comes back by itself' wait_for 75 is_up
sudo systemctl stop sidepiper.socket sidepiper
impostor 8765
sleep 0.5
says 'with its port taken by another user after the system let go of it by hand, it says how to find the other program' 1 "sudo ss -ltnp 'sport = :8765'" sidepiper restart
also 'and that the system could not open the port' 'could not open port 8765'
check '... and the other program never got the access key' caught_no_key
stop_impostor
check '... until the owner does' sidepiper restart
check '... and then the system holds the port again' system_holds 8765

# --- Other settings ---

echo
# A second name for a file shows whether it was replaced as a whole, and could never be half written, or written over.
second_name() { sudo ln /opt/sidepiper/settings "/opt/$1"; }
second_name settings-first
says 'the installer can change the port' 0 'is installed and running' bash install.sh --port 8766
SERVER=http://127.0.0.1:8766
check '... and SidePiper is there now' is_up
check '... and the system holds that port, and let go of the one before' [ "$(system_holds 8766 && echo yes) $(holders 8765)" = 'yes ' ]
check '... and its settings were replaced as a whole' grep -q '^PORT=8765$' /opt/settings-first
cp /opt/sidepiper/settings "$WORK/settings" && cp /etc/systemd/system/sidepiper.service "$WORK/unit"
# Passes the check, but can't run the server.
mkdir "$WORK/broken" && printf '#!/bin/sh\ncase $1 in -*) exec %s "$@" ;; esac\necho "broken on purpose" >&2\nexit 1\n' "$NODE" > "$WORK/broken/node" && chmod +x "$WORK/broken/node"
# Once the settings with it are there, and before they are gone again.
(wait_for 30 grep -q "$WORK/broken" /opt/sidepiper/settings && second_name settings-broken) &
says 'a Node.js that does not work is noticed' 1 'broken on purpose' env PATH="$WORK/broken:$PATH" bash install.sh --port 8767
also 'and what ran before runs again' 'is running again, as before'
check '... with the settings it had' diff /opt/sidepiper/settings "$WORK/settings"
check '... which were replaced as a whole too' grep -q "$WORK/broken" /opt/settings-broken
sudo rm /opt/settings-*
check '... also in the service file' diff /etc/systemd/system/sidepiper.service "$WORK/unit"
check '... and answers' is_up
impostor 8767 --when-named
says 'a port that another user takes after the check is noticed' 1 'is running again, as before' bash install.sh --port 8767
check '... and that user never got the access key' caught_no_key
stop_impostor
check '... and SidePiper answers where it did' is_up
check '... and the system holds that port again' system_holds 8766
says 'the installer keeps the port' 0 'Nothing was changed' bash install.sh
for damage in 'cp /dev/null' 'cp VERSION' rm; do
  sudo sh -c "$damage /opt/sidepiper/settings"
  says "after \"$damage\" on its settings, sidepiper says how to repair them" 1 'bash /opt/sidepiper/current/install.sh' sidepiper status
  says '... which works' 0 'is installed and running' bash /opt/sidepiper/current/install.sh
  also 'and says what happens' 'settings of SidePiper are missing or damaged'
  check '... and the settings are as before' diff /opt/sidepiper/settings "$WORK/settings"
  check '... and it answers at the same port' is_up
done
says '... and can change it back' 0 'is installed and running' bash install.sh --port 8765
SERVER=http://127.0.0.1:8765
check '... and the system holds that port again' system_holds 8765
check 'with the same access key all the time' cmp "$KEY_FILE" "$WORK/key"

# --- Updating and going back ---

echo
cd "$WORK" || exit 2
repack b '// Another build.'
repack c '// A third one.'
repack silent 'process.exit(1);'
build() { basename "$(readlink "/opt/sidepiper/$1")"; }
builds() { (cd /opt/sidepiper && echo *-*); }
first=$(build current)
start_chat
watch_port 8765
says 'update installs another build' 0 'is installed and running' sidepiper update b.tar.gz
check '... while nobody else could take its port' stop_watching
second=$(build current)
check '... and keeps the one before' [ "$second" != "$first" -a "$(build previous)" = "$first" ]
check '... and the access key' cmp "$KEY_FILE" "$WORK/key"
check '... and the conversations' lists "$CHAT"

watch_port 8765
says 'an update that does not answer goes back by itself' 1 "$second is running again, as before" sidepiper update silent.tar.gz
check '... while nobody else could take its port' stop_watching
check '... to where it was' [ "$(build current) $(build previous)" = "$second $first" ]
check '... and leaves nothing behind' [ "$(builds)" = "$(printf '%s\n' "$first" "$second" | sort | xargs)" ]
check '... and answers' is_up
cp /opt/sidepiper/settings "$WORK/settings"
says 'a new build with a Node.js that does not work goes back too' 1 "$second is running again, as before" env PATH="$WORK/broken:$PATH" bash "$WORK/c/$FOLDER/install.sh"
check '... to the settings that worked' diff /opt/sidepiper/settings "$WORK/settings"
check '... and answers' is_up
sudo cp /dev/null /opt/sidepiper/settings
says 'so does a new build that does not answer, with damaged settings' 1 "$second is running again, as before" bash "$WORK/silent/$FOLDER/install.sh"
check '... which are repaired' diff /opt/sidepiper/settings "$WORK/settings"

# In a view of the system of its own, so that only this one can't read the log.
printf '#!/bin/sh\nexit 1\n' > fails && chmod +x fails
without_log() { sudo unshare --mount bash -c 'mount --bind fails /usr/bin/journalctl && exec "$@"' - "$@"; }
says 'an update goes back even if the messages can not be shown' 1 "$second is running again, as before" without_log sidepiper update silent.tar.gz
also 'and says how to see them' 'try again later: sidepiper log'

head -c 50000 b.tar.gz > half.tar.gz
echo '# changed' >> b/$FOLDER/common.sh && tar -czf changed.tar.gz -C b $FOLDER
tar -czf other.tar.gz bin
says 'half a package is refused' 1 'damaged or not complete' sidepiper update half.tar.gz
says 'a package with a changed file is refused' 1 'damaged or not complete' sidepiper update changed.tar.gz
says 'another archive is refused' 1 'not a package of the SidePiper server' sidepiper update other.tar.gz
tar -czf link.tar.gz -C odd/link $FOLDER
tar -czf hidden.tar.gz -C odd/hidden $FOLDER
odd device :
tar -czf device.tar.gz -C odd/device $FOLDER -C / --transform "s|^dev/null\$|$FOLDER/null|" dev/null
for kind in link hidden device; do
  says "an update with an odd $kind is refused" 1 'never does' sidepiper update $kind.tar.gz
  check '... before anything of it runs' not test -e "$WORK/ran"
done
says 'a missing file is named' 1 'no file nothing.tar.gz' sidepiper update nothing.tar.gz
check '... and none of them changed anything' [ "$(build current) $(build previous)" = "$second $first" ]

strict() { (umask 077 && "$@"); }
watch_port 8765
says 'rollback goes back' 0 "$first is running again" strict sidepiper rollback
check '... while nobody else could take its port' stop_watching
check '... and leaves files that the installer can read, whatever the shell says about new ones' cat /opt/sidepiper/settings /etc/systemd/system/sidepiper.service
check '... and the conversations are still there' lists "$CHAT"
says 'rollback again goes forward, also with sudo' 0 "$second is running again" sudo sidepiper rollback

# --- One at a time, and cut off at any step ---

echo
# Stand in for each command with which the installer changes something. The one whose turn is in cut-at ends the whole
# installer at once, before it does its work, as a power cut would. While the file cut-hold is there, each one waits.
mkdir "$WORK/cut"
for command in mv ln rm sync systemctl chmod; do
  cat > "$WORK/cut/$command" << CUT
#!/bin/bash
case "$command \${1:-}" in
  'systemctl is-active' | 'systemctl is-failed' | 'systemctl is-enabled' | 'systemctl show') ;;
  *)
    while [ -e $WORK/cut-hold ]; do touch $WORK/cut-held && sleep 0.1; done
    step=\$((\$(cat $WORK/cut-count) + 1))
    echo \$step > $WORK/cut-count
    if [ \$step = "\$(cat $WORK/cut-at)" ]; then
      echo "$command \$*" | sed "s|$WORK|...|g" | cut -c 1-60 > $WORK/cut-last
      kill -KILL -- -\$(ps -o pgid= -p \$\$ | tr -d ' ')
    fi
    ;;
esac
exec /usr/bin/$command "\$@"
CUT
  chmod +x "$WORK/cut/$command"
done
cut_installer() { # <package folder> [port]. As sidepiper update runs it, in a process group of its own
  echo 0 > "$WORK/cut-count"
  sudo env PATH="$WORK/cut:$PATH" setsid --wait bash "$1/install.sh" --as-root "$USER" "$NODE" "$WORK/bin/claude" "${2:-8765}"
}
sudo tar -C / -cpf "$WORK/start.tar" opt/sidepiper etc/systemd/system/sidepiper.service etc/systemd/system/sidepiper.socket
back_to_start() {
  sudo systemctl stop sidepiper &&
    sudo rm -rf /opt/sidepiper /etc/systemd/system/sidepiper.{service,socket}.new /usr/local/bin/sidepiper.new &&
    sudo tar -C / -xpf "$WORK/start.tar" && sudo systemctl daemon-reload && sudo systemctl start sidepiper && wait_for 15 is_up
}

echo 0 > "$WORK/cut-at"
touch "$WORK/cut-hold"
cut_installer "$WORK/c/$FOLDER" > "$WORK/first-installer" 2>&1 &
first_installer=$!
wait_for 30 test -e "$WORK/cut-held"
says 'a second installer while one runs is refused' 1 'right now' bash "$WORK/a/install.sh"
says '... and so is rollback' 1 'right now' sidepiper rollback
check '... and neither changed anything' [ "$(build current) $(build previous)" = "$second $first" ]
rm "$WORK/cut-hold"
wait "$first_installer"
check '... while the first one goes on to the end' [ "$?" = 0 ]
steps=$(cat "$WORK/cut-count")
third=$(build current)

# Each time from the same start: the second build runs, and the first one is the one before it.
name() { # <build>
  case $1 in "$first") echo first ;; "$second") echo second ;; "$third") echo new ;; '') echo none ;; *) echo "$1" ;; esac
}
served() { sed -n 's|^ExecStart=.*/opt/sidepiper/\([^/]*\)/.*|\1|p' /etc/systemd/system/sidepiper.service; }
: > "$WORK/no-start" && : > "$WORK/no-rollback" && : > "$WORK/cuts"
for ((at = 1; at <= steps; at++)); do
  back_to_start || echo "$at: could not go back to the start" >> "$WORK/no-start"
  echo "$at" > "$WORK/cut-at"
  cut_installer "$WORK/c/$FOLDER" > /dev/null 2>&1
  left="current $(name "$(build current)"), previous $(name "$(build previous)"), service file $(name "$(served)")"
  # What a start of the server does.
  sudo systemctl daemon-reload && sudo systemctl restart sidepiper
  wait_for 15 is_up || echo "$at: nothing answers, with $(build current) as the current version" >> "$WORK/no-start"
  system_holds 8765 || echo "$at: the system does not hold the port" >> "$WORK/no-start"
  was=$(build current)
  if ! sidepiper rollback > /dev/null 2>&1 || ! is_up; then
    echo "$at: rollback from $was failed" >> "$WORK/no-rollback"
  elif [ "$was" = "$third" ] && [ "$(build current)" != "$second" ]; then
    echo "$at: rollback from the new version went to $(build current), not to $second" >> "$WORK/no-rollback"
  elif [ "$(build current)" != "$second" ] && [ "$(build current)" != "$first" ]; then
    echo "$at: rollback went to $(build current)" >> "$WORK/no-rollback"
  fi
  printf '%2d before %-60s %s; rollback to %s\n' "$at" "$(cat "$WORK/cut-last")" "$left" "$(name "$(build current)")" >> "$WORK/cuts"
done
cp "$WORK/no-start" "$WORK/output"
[ "$steps" -gt 10 ] && [ ! -s "$WORK/no-start" ]
result $? "an update ended at any of its $steps steps leaves a version that starts"
cp "$WORK/no-rollback" "$WORK/output"
[ ! -s "$WORK/no-rollback" ]
result $? '... and rollback goes back to the version before the update, or stays on it'
echo '        What each cut left behind:'
sed 's/^/        /' "$WORK/cuts"
check 'the next installer is not held up by one that was ended' back_to_start

# Another port, ended between the two files that name it. Then the server starts anew.
awk '/before sync .*sidepiper\.(socket|service)\.new/ { step = $1 } END { print step }' "$WORK/cuts" > "$WORK/cut-at"
cut_installer "$WORK/c/$FOLDER" 8766 > /dev/null 2>&1
named() { grep -ohE '(SIDEPIPER_PORT=|ListenStream=127.0.0.1:)[0-9]+' /etc/systemd/system/sidepiper.{service,socket} | grep -oE '[0-9]+$' | sort -u | wc -l; }
check 'a change of port is cut off with one of the two files at each port' [ "$(named)" = 2 ]
sudo systemctl stop sidepiper sidepiper.socket && sudo systemctl daemon-reload && sudo systemctl start sidepiper.socket sidepiper
check 'a change of port that is cut off leaves SidePiper where it was' wait_for 15 is_up
check '... and the system holds that port' system_holds 8765
says '... and the installer can go on with it' 0 'is installed and running' bash "$WORK/c/$FOLDER/install.sh" --port 8766
sudo systemctl stop sidepiper sidepiper.socket
check '... and back' back_to_start

# --- The access key ---

echo
says 'key shows the access key' 0 . sidepiper key
shows_key
result $? '... the one in its file'
# A failed check shows what the command said. A key in it is hidden, also where it was asked for.
(result 1 'a check that fails while the access key is shown') > "$WORK/shown"
cp "$WORK/shown" "$WORK/output"
not grep -q -F -f "$KEY_FILE" "$WORK/shown"
result $? 'a failed check never shows the access key'
check '... but says where one was' grep -q '<access key>' "$WORK/shown"
sudo bash -x /opt/sidepiper/current/sidepiper status > /dev/null 2> "$WORK/trace"
sudo bash -x "$WORK/b/$FOLDER/install.sh" --as-root "$USER" "$NODE" "$WORK/bin/claude" 8765 > /dev/null 2>> "$WORK/trace"
check 'a trace of sidepiper status, and of the installer, shows no access key' not grep -q -F -f "$KEY_FILE" "$WORK/trace"
check '... but does show what they did' grep -q 'ask_health' "$WORK/trace"
cp "$KEY_FILE" "$WORK/old-key"
ask "$WORK/old-key" -N -m 60 "$SERVER/v1/events?project=project-one" > "$WORK/stream" 2>&1 &
stream=$!
wait_for 5 grep -q hello "$WORK/stream"
says 'key --new asks first' 1 'Nothing was changed' sidepiper key --new
check '... and without a yes, the key stays' answers_with 200 "$WORK/old-key" /v1/health
printf 'yes\nyes\n' > "$WORK/yes"
watch_port 8765
ANSWERS=$WORK/yes says 'with a yes, it says what the new key means' 0 'The old key no longer works' sidepiper key --new
shows_key
result $? '... and shows it'
check '... while nobody else could take its port' stop_watching
check '... and the open connection has ended' wait_for 2 not kill -0 $stream
for path in /v1/health '/v1/events?project=project-one'; do
  check "the old key no longer opens $path" answers_with 401 "$WORK/old-key" "$path"
  check '... and the new one does' answers_with 200 "$KEY_FILE" "$path"
done
check 'the conversations are still there' lists "$CHAT"
check 'nothing in the data folder belongs to somebody else' [ -z "$(sudo find ~/.sidepiper ! -user "$USER")" ]
{ tr -d '\n' < "$WORK/old-key" && echo && cat "$KEY_FILE"; } > "$WORK/keys"
sudo journalctl --boot --no-pager | cat > "$WORK/log"
check 'the log of the whole system holds no access key' not grep -q -F -f "$WORK/keys" "$WORK/log"
check '... but does hold what SidePiper says' grep -q 'is listening on' "$WORK/log"
says 'a command that does not exist is refused' 1 'sidepiper help' sidepiper pause
check 'no script showed an access key, except where it was asked for' not grep -q -F -f "$WORK/keys" "$WORK/said"

# --- Uninstalling ---

echo
start_chat
says 'uninstall asks first' 1 'Nothing was changed' sidepiper uninstall
check '... and without a yes, SidePiper goes on' is_up
ANSWERS=$WORK/yes says 'with a yes, it removes SidePiper' 0 'SidePiper is removed' sidepiper uninstall
check '... and no Claude is left' works_on 0
snapshot after
places() { grep -v " $HOME\|^$HOME" "$WORK/$1" | cut -d ' ' -f 1-4; }
check '... and nothing outside the home folder' diff <(places before-installing) <(places after)
check '... and the system holds its port no more' [ -z "$(holders 8765)" ]
check '... nor knows its units' not systemctl cat sidepiper.socket sidepiper.service
tail -n 1 "$WORK/keys" | cmp -s - "$KEY_FILE" && [ -f ~/".sidepiper/sessions/$CHAT/session.json" ]
result $? '... but keeps the access key and the conversation'
check '... and leaves ~/.ssh' test -f ~/.ssh/install-check
rm ~/.ssh/install-check && rmdir ~/.ssh
ln -s nowhere ~/.ssh
says 'a ~/.ssh that is a link is reported, because the service could replace it' 0 '\.ssh is a link' bash "$WORK/a/install.sh" --check
rm ~/.ssh
# As if the owner's home folder were a link that leads out of /home. The system's own list of accounts stays as it is.
sudo install -d -o "$USER" "$REAL_HOME" "$REAL_HOME/.ssh" "$REAL_HOME/bin" && sudo ln -s "$REAL_HOME" "$LINKED_HOME"
cp "$NODE" "$WORK/bin/claude" "$REAL_HOME/bin" && echo 'An invented key' > "$REAL_HOME/.ssh/install-check"
awk -F : -v OFS=: -v name="$USER" -v home="$LINKED_HOME" '$1 == name { $6 = home } 1' /etc/passwd > "$WORK/passwd"
linked_home() { sudo unshare --mount bash -c "mount --bind $WORK/passwd /etc/passwd && exec runuser -u $USER -- env HOME=$LINKED_HOME PATH='$LINKED_HOME/bin:$PATH' bash $WORK/a/install.sh"; }
says 'with a home folder that is a link, SidePiper is installed and running' 0 'is installed and running' linked_home
check '... and can write there' inside "touch $LINKED_HOME/.sidepiper/install-check"
check '... and by the name of where the link leads' inside "touch $REAL_HOME/.sidepiper/install-check"
check "... but can't read ~/.ssh by the name of the link" not inside "cat $LINKED_HOME/.ssh/install-check"
check '... nor where it leads' not inside "cat $REAL_HOME/.ssh/install-check"
ANSWERS=$WORK/yes says '... and it is removed again' 0 'SidePiper is removed' sidepiper uninstall
# Homebrew puts every program there, and its folder belongs to whoever installed it, which is often the owner.
sudo cp "$NODE" "$HOMEBREW/.linuxbrew/bin/node" && sudo chown -R "$USER" "$HOMEBREW"
says "installed again, with Homebrew's Node.js, it goes on with them" 0 'is installed and running' env PATH="$HOMEBREW/.linuxbrew/bin:$PATH" bash "$WORK/a/install.sh"
check '... which it runs with' [ "$(sudo readlink "/proc/$(service MainPID)/exe")" = "$HOMEBREW/.linuxbrew/bin/node" ]
check "... and can't change" not inside "touch $HOMEBREW/.linuxbrew/bin/node"
check "... and it can't see the home folder of another account" not inside "ls $OTHER_HOME"
check '... with the same key and conversation' lists "$CHAT"
check "... and makes an empty ~/.ssh, which only the owner can open" [ "$(stat -c '%U %G %a' ~/.ssh) $(ls -A ~/.ssh)" = "$USER $(id -gn) 700 " ]
check "... and which the service can't open" not inside 'ls ~/.ssh'
echo yes > "$WORK/one-yes"
ANSWERS=$WORK/one-yes says 'uninstall --delete-data asks twice' 1 'Nothing was changed' sidepiper uninstall --delete-data
check '... and with one yes, SidePiper goes on' is_up
ANSWERS=$WORK/yes says 'with two, it deletes the access key and the conversations' 0 'conversations are deleted' sidepiper uninstall --delete-data
check '... really' not test -e ~/.sidepiper
check '... but leaves ~/.ssh' test -d ~/.ssh
own_files claude-after
check 'the files of Claude Code are as they were' diff "$WORK/claude-before" "$WORK/claude-after"
rm ~/.claude/install-check

# --- The end ---

echo
[ "$FAILURES" = 0 ] || { echo "$FAILURES checks failed."; exit 1; }
echo 'All checks passed.'
