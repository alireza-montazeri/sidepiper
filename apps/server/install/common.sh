# shellcheck shell=bash
# Shared by install.sh and the sidepiper command, which run it. It does nothing by itself.
#
# It works with these four settings. The installer finds them out, and they are kept in $PROGRAM_DIR/settings:
#   OWNER    the account SidePiper runs as, which is the one Claude Code is signed in with
#   NODE     the full path of Node.js
#   CLAUDE   the full path of Claude Code
#   PORT     where SidePiper listens, for this server only

PROGRAM_DIR=/opt/sidepiper
UNIT=/etc/systemd/system/sidepiper.service
# Holds the port for the service. A version from before it has none, and then the service listens by itself.
SOCKET=/etc/systemd/system/sidepiper.socket
COMMAND=/usr/local/bin/sidepiper
# Only root can write in /run, and it is empty again after a restart.
LOCK=/run/sidepiper.lock

# What SidePiper said about itself when it last answered, such as "0.1.0 signedIn subscription".
HEALTH=''

say() { printf '%s\n' "$*"; }

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

confirm() {
  local answer=''
  read -r -p "$1 Type yes to go on: " answer || true
  [ "$answer" = yes ]
}

owner_home() { getent passwd "$OWNER" | cut -d: -f6; }

# The same folder, unless the home folder is a link.
real_home() { readlink -f -- "$(owner_home)"; }

data_folder() { say "$(owner_home)/.sidepiper"; }

# Never as root, so that every file it makes can be opened by the service. Settings of the current shell are left out.
as_owner() (
  if [ "$(id -u)" = 0 ]; then
    # From a folder that the owner can surely open.
    cd / && runuser -u "$OWNER" -- env -i HOME="$(owner_home)" PATH=/usr/local/bin:/usr/bin:/bin "$@"
  else
    "$@"
  fi
)

# Fails if they are missing or damaged. PORT is the last one, so if the end of the file is gone, that is too.
read_settings() {
  OWNER='' NODE='' CLAUDE='' PORT=''
  # shellcheck source=/dev/null
  . "$PROGRAM_DIR/settings" 2> /dev/null && [ -n "$OWNER" ] && [ -n "$NODE" ] && [ -n "$CLAUDE" ] && [ -n "$PORT" ]
}

load_settings() {
  [ -L "$PROGRAM_DIR/current" ] || fail 'SidePiper is not installed here. Unpack the package and run: bash install.sh'
  read_settings || fail "The settings of SidePiper are missing or damaged. To repair them, without sudo: bash $PROGRAM_DIR/current/install.sh
Your access key and conversations stay as they are."
}

settings() { printf '%s=%s\n' OWNER "$OWNER" NODE "$NODE" CLAUDE "$CLAUDE" PORT "$PORT"; }

# A name in a package: letters, digits, ".", "_" and "-", in at most one folder, and never starting with a dot or "-". So no
# name can lead out of the package, hide, or be read as an option.
PACKAGE_NAME='[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)?'
# A package can't work without these.
NEEDED_FILES='VERSION common.sh install.sh sidepiper sidepiper-server.mjs sidepiper.service'

damaged_package() {
  fail 'This package is damaged or not complete. Copy it to the server again, unpack it, and try once more. Nothing was changed.'
}

odd_package() {
  fail 'This package holds something that a package of SidePiper never does, such as a link or a name it does not know. Copy it to the server again from where you got it, unpack it, and try once more. Nothing was changed.'
}

# The names in SHA256SUMS, one on each line. Fails at a line that isn't a checksum and a name a package can have.
listed_files() { # <SHA256SUMS>
  local line
  while IFS= read -r line; do
    [[ $line =~ ^[0-9a-f]{64}\ \ ($PACKAGE_NAME)$ ]] || return 1
    say "${BASH_REMATCH[1]}"
  done < "$1"
}

# Refuses a package that holds anything but ordinary files and their folders, under names a package can have and that
# SHA256SUMS lists, and finds damage, for example from copying. Run before administrator rights are used, and before
# anything of it runs as root. $1 is the folder of an unpacked package.
verify_package() {
  local names name
  [ -f "$1/SHA256SUMS" ] && [ ! -L "$1/SHA256SUMS" ] || damaged_package
  names=$(listed_files "$1/SHA256SUMS") || odd_package
  [ -z "$(sort <<< "$names" | uniq -d)" ] || odd_package
  [ -z "$(find "$1" -mindepth 1 ! -type f ! -type d -print -quit)" ] || odd_package
  # Everything there, folders included, has to be listed, or be the folder of something listed.
  [ -z "$(comm -13 <({ printf '%s\n' "$names" SHA256SUMS; sed -n 's|/[^/]*$||p' <<< "$names"; } | sort -u) \
    <(find "$1" -mindepth 1 -printf '%P\n' | sort))" ] || odd_package
  for name in $NEEDED_FILES; do grep -qxF "$name" <<< "$names" || damaged_package; done
  (cd "$1" && sha256sum --check --strict --quiet SHA256SUMS) > /dev/null 2>&1 || damaged_package
  # It becomes the name of a folder.
  [[ $(< "$1/VERSION") =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || odd_package
}

# Succeeds once SidePiper answers with its own access key. The key is never printed, and goes only to the service itself:
# another user of the server could take the port while SidePiper starts or stops, and answer in its place.
ask_health() {
  local service
  service=$(systemctl show sidepiper --property MainPID --value)
  [ "${service:-0}" != 0 ] || return 1
  as_owner "$NODE" - "$PORT" "$(data_folder)/access-key" "$service" << 'JS'
const { readFileSync, readdirSync, readlinkSync } = require('node:fs');
const [port, keyFile, service] = process.argv.slice(2);
const hex = (number) => number.toString(16).toUpperCase().padStart(4, '0');
const pause = () => new Promise((resolve) => setTimeout(resolve, 10));

// Which socket the far end of this connection is, from the system's own list. 127.0.0.1 is 0100007F there. Until the far
// end has taken the connection, it has no number.
function farEnd(socket) {
  const wanted = `0100007F:${hex(Number(port))} 0100007F:${hex(socket.localPort)} 01`;
  for (const line of readFileSync('/proc/net/tcp', 'utf8').split('\n')) {
    const field = line.trim().split(/\s+/);
    if (`${field[1]} ${field[2]} ${field[3]}` === wanted && field[9] !== '0') return `socket:[${field[9]}]`;
  }
}

// Checked on this very connection, after it is made, so a program that takes the port before, between or after any
// check never gets the key: the key is only ever written to this connection.
async function toService() {
  const socket = require('node:net').connect(Number(port), '127.0.0.1');
  await new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
  for (let tries = 0; tries < 500; tries++) {
    const end = farEnd(socket);
    if (end) {
      if (!readdirSync(`/proc/${service}/fd`).some((fd) => readlinkSync(`/proc/${service}/fd/${fd}`) === end)) break;
      return socket;
    }
    await pause();
  }
  socket.destroy();
  throw new Error();
}

async function main() {
  const key = readFileSync(keyFile, 'utf8').trim();
  const socket = await toService();
  const answer = await new Promise((resolve, reject) => {
    const request = require('node:http').get(
      { createConnection: () => socket, host: '127.0.0.1', port, path: '/v1/health', headers: { Authorization: `Bearer ${key}` }, timeout: 15_000 },
      (response) => {
        let body = '';
        response.setEncoding('utf8').on('data', (part) => (body += part)).on('end', () => resolve(body)).on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error())).on('error', reject);
  });
  const { name, version, claude } = JSON.parse(answer);
  if (name !== 'sidepiper') throw new Error();
  console.log(version, claude.state, claude.billing ?? '');
}

// Says nothing about why, so that no message can hold the key.
main().catch(() => process.exit(1));
JS
}

wait_for_answer() {
  local try
  for ((try = 0; try < 30; try++)); do
    if systemctl is-active --quiet sidepiper && HEALTH=$(ask_health 2> /dev/null); then return 0; fi
    if waits_for_owner; then return 1; fi
    sleep 1
  done
  return 1
}

# A problem that only the owner can fix. SidePiper ended with 78 and waits to try again, up to a minute, or the system
# couldn't open the port, or a version from before the socket stopped for good.
waits_for_owner() {
  systemctl is-failed --quiet sidepiper.socket || systemctl is-failed --quiet sidepiper ||
    { [ "$(systemctl show sidepiper --property MainPID --value)" = 0 ] &&
      [ "$(systemctl show sidepiper --property ExecMainStatus --value)" = 78 ]; }
}

# One installer at a time, so that two can't mix their builds, settings and names. The system lets go of the lock when the
# installer ends in any way, also when it is killed, so one that was cut off never holds up the next. A command that
# runs the installer of a package passes its lock on.
take_lock() {
  if [ "$(readlink /proc/$$/fd/9 2> /dev/null)" != "$LOCK" ]; then exec 9> "$LOCK"; fi
  flock --nonblock 9 ||
    fail 'SidePiper is being installed, updated or removed right now. Wait until that has finished, then try again. Nothing was changed.'
}

# <file>.new becomes <file> in one go, so that Ctrl+C or a power cut can't leave half a file.
put_in_place() { sync "$1.new" && mv -T "$1.new" "$1"; }

link() { # <target> <name>, replaced in one go
  ln -sfn "$1" "$2.new" && mv -T "$2.new" "$2"
}

unit_for() { # <build>
  # The owner's own group by its number, before @OWNER@ is filled in. The installer of a version from before the socket
  # leaves --regid=@OWNER@ to be filled in with the owner's name, which is the name of that group on most systems.
  sed -e "s|--regid=@OWNER@|--regid=$(id -g "$OWNER")|g" -e "s|@BUILD@|$1|g" -e "s|@OWNER@|$OWNER|g" -e "s|@HOME@|$(owner_home)|g" \
    -e "s|@REAL_HOME@|$(real_home)|g" -e "s|@PORT@|$PORT|g" \
    -e "s|@NODE@|$NODE|g" -e "s|@NODE_FOLDER@|$(dirname "$NODE")|g" -e "s|@CLAUDE@|$CLAUDE|g" \
    "$PROGRAM_DIR/$1/sidepiper.service"
}

socket_for() { # <build>
  sed -e "s|@PORT@|$PORT|g" "$PROGRAM_DIR/$1/sidepiper.socket"
}

start_build() { # <build>, with the settings as they are now. Succeeds once it answers
  # The installer reads the service file as the owner, whatever the owner's shell says about new files.
  umask 022
  # The service file after the rest of the program, because a start of the server uses it: a power cut before that leaves
  # the build that ran before.
  settings > "$PROGRAM_DIR/settings.new" &&
    put_in_place "$PROGRAM_DIR/settings" &&
    link "$1" "$PROGRAM_DIR/current" &&
    make_ssh_folder &&
    if [ ! -f "$PROGRAM_DIR/$1/sidepiper.socket" ]; then
      # A version from before the socket listens by itself, so the system must let go of the port first.
      systemctl disable --now --quiet sidepiper.socket 2> /dev/null
      rm -f -- "$SOCKET"
    fi &&
    unit_for "$1" > "$UNIT.new" &&
    put_in_place "$UNIT" &&
    # The socket after it. With another port, a power cut between the two leaves SidePiper at the port that the proxy
    # knows, and the installer, which goes by the service file, can go on.
    if [ -f "$PROGRAM_DIR/$1/sidepiper.socket" ]; then
      socket_for "$1" > "$SOCKET.new" && put_in_place "$SOCKET"
    fi &&
    link "$PROGRAM_DIR/current/sidepiper" "$COMMAND" &&
    systemctl daemon-reload &&
    hold_port &&
    systemctl enable --quiet sidepiper &&
    systemctl restart sidepiper 2> /dev/null &&
    wait_for_answer
}

# The service makes ~/.ssh out of its reach only if it is there as it starts. So it is made, empty and closed to others, as
# the owner, and it stays when SidePiper is removed.
make_ssh_folder() {
  local folder
  folder="$(owner_home)/.ssh"
  [ -e "$folder" ] || [ -L "$folder" ] || as_owner mkdir -m 700 -- "$folder"
}

# Makes sure the system holds the port named in the socket file. It keeps the port open while the service restarts, but
# after another port is named, the system closes the old one as it reads the file again and opens nothing, until the socket
# starts anew. That needs SidePiper stopped, so it is done only then. Nothing to do for a version from before the socket.
# The text it looks for is longer than the name that a program can give itself, so none can pass for the system.
hold_port() {
  [ -f "$SOCKET" ] || return 0
  if ! ss -Hltnp "src 127.0.0.1:$PORT" | grep -qF '("systemd",pid=1,fd='; then
    systemctl stop sidepiper sidepiper.socket &&
      systemctl start sidepiper.socket || return 1
  fi
  systemctl enable --quiet sidepiper.socket
}

# Starts another build, or the same one with other settings, and keeps the one before it. If that doesn't answer, the one
# before it runs again with the settings it had, because they may be what went wrong.
change_to() { # <build>
  local before previous settings_before
  before=$(readlink "$PROGRAM_DIR/current" || true)
  previous=$(readlink "$PROGRAM_DIR/previous" || true)
  # If they are damaged, the new ones have to do.
  settings_before=$( (read_settings && settings) || settings)
  # Before anything else changes, so that after a power cut at any point, rollback goes back to what ran before. Going
  # back to that one already, it is named once it runs, so that a power cut never leaves both names on the same build.
  if [ -n "$before" ] && [ "$before" != "$1" ] && [ "$1" != "$previous" ]; then link "$before" "$PROGRAM_DIR/previous"; fi
  if start_build "$1"; then
    if [ -n "$before" ] && [ "$before" != "$1" ]; then link "$before" "$PROGRAM_DIR/previous"; fi
    remove_old_builds
    return
  fi
  if [ -z "$before" ] || [ "$before $settings_before" = "$1 $(settings)" ]; then
    fail "SidePiper is installed, but it does not run. $(explain_problem)"
  fi
  say 'SidePiper did not answer. These are its last messages:'
  last_messages
  say 'Going back to what ran before.'
  # Starting it also writes them down again.
  # shellcheck source=/dev/null
  . <(say "$settings_before")
  start_build "$before" || fail 'That does not answer either. To see what it says: sidepiper log'
  if [ -n "$previous" ]; then link "$previous" "$PROGRAM_DIR/previous"; else rm -f -- "$PROGRAM_DIR/previous"; fi
  remove_old_builds
  fail "SidePiper $before is running again, as before. Your access key and conversations are as they were."
}

# Keeps the one that runs and the one to go back to.
remove_old_builds() {
  local folder
  for folder in "$PROGRAM_DIR"/*-*/; do
    folder=$(basename "$folder")
    case $folder in
      "$(readlink "$PROGRAM_DIR/current")" | "$(readlink "$PROGRAM_DIR/previous" || true)") ;;
      *) rm -rf -- "${PROGRAM_DIR:?}/$folder" ;;
    esac
  done
}

# For when SidePiper doesn't run. The server doesn't know this command, so what it says is not enough.
explain_problem() {
  local said
  said=$(last_messages)
  say 'These are its last messages:'
  say "$said"
  case $said in *'access key in '*' is damaged'*) say 'To get a new access key: sidepiper key --new' ;; esac
  # The system's own words for a port that it couldn't open.
  if systemctl is-failed --quiet sidepiper.socket && [ "$(systemctl show sidepiper.socket --property Result --value)" = resources ]; then
    say "The system could not open port $PORT for SidePiper, because another program uses it."
    said="$said is already in use"
  fi
  case $said in *'is already in use'*) say "To see which program uses the port: sudo ss -ltnp 'sport = :$PORT'" ;; esac
  say 'Once the problem is solved, run: sidepiper restart'
}

# What SidePiper said since it was last started. If it said nothing, what the system says about that start.
# Never fails, because going back to the build before must not stop here.
last_messages() {
  local start
  start=$(systemctl show sidepiper --property InvocationID --value || true)
  journalctl --sync || true
  messages "_SYSTEMD_INVOCATION_ID=$start" --lines 10 | grep . || messages "INVOCATION_ID=$start" --lines 10 ||
    say 'They can not be shown now. To try again later: sidepiper log'
}

# With the time of each, because they can be from long ago.
messages() { journalctl --quiet --no-pager --no-hostname "$@"; }

describe_claude() {
  local state billing
  read -r _ state billing <<< "$HEALTH"
  case $state in
    signedIn)
      case $billing in
        subscription) say 'Claude Code is signed in with a subscription.' ;;
        apiKey) say 'Claude Code is signed in with an API key. Its use is billed separately, not to a subscription.' ;;
        *) say 'Claude Code is signed in, but SidePiper cannot tell how it is billed. To see more: claude auth status' ;;
      esac
      ;;
    signedOut) say 'Claude Code is installed, but not signed in. Sign in with: claude auth login' ;;
    notInstalled) say "Claude Code is not at $CLAUDE any more. Install it again. If it is in another place then, also run the installer of SidePiper again: bash install.sh" ;;
    *) say 'SidePiper could not find out whether Claude Code is signed in. To see what it says: claude auth status' ;;
  esac
}
