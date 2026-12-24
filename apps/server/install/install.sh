#!/bin/bash
# Installs SidePiper as a service, or updates it. It is safe to run again.
#
#   bash install.sh                 checks this server, then installs
#   bash install.sh --check         only checks
#   bash install.sh --port <number> uses another port than 8765
#
# It changes only these places: /opt/sidepiper, /etc/systemd/system/sidepiper.service and sidepiper.socket, and
# /usr/local/bin/sidepiper, and /run/sidepiper.lock while it runs. If you have no .ssh in your home folder, it makes an empty
# one that only you can open, so that the service can always keep it out of its reach.
# The service itself makes .sidepiper in your home folder, for the access key and the conversations.
# It never asks for, reads or changes anything about your Claude sign-in, and it downloads nothing.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=common.sh
. "$HERE/common.sh"

LOWEST_NODE=24
PROBLEMS=()
WARNINGS=()

main() {
  local only_check=no
  verify_package "$HERE"

  if [ "${1:-}" = --as-root ]; then
    # Started by the part below, or by "sidepiper update".
    read -r OWNER NODE CLAUDE PORT <<< "${*:2}"
    take_lock
    check_system
    report
    install_build
    return
  fi

  PORT=''
  while [ $# -gt 0 ]; do
    case $1 in
      --check) only_check=yes ;;
      --port)
        PORT=${2:-}
        [ -n "$PORT" ] || fail 'Name the port too. For example: bash install.sh --port 8766'
        shift
        ;;
      *) fail 'Run it like this: bash install.sh [--check] [--port <number>]' ;;
    esac
    shift
  done
  [ "$(id -u)" != 0 ] || fail 'Run this without sudo, from the account you use Claude Code with: bash install.sh
If you only have the account "root", make one of your own first. Part 1 of GUIDE.md says how.'

  OWNER=$(id -un)
  PORT=${PORT:-$(installed Environment=SIDEPIPER_PORT=)}
  PORT=${PORT:-8765}
  if [ -L "$PROGRAM_DIR/current" ] && ! (read_settings); then
    WARNINGS+=("The settings of SidePiper are missing or damaged. Installing writes them again, with port $PORT.")
  fi
  find_programs
  check_system
  report
  say "This server is ready for SidePiper. It will run as $OWNER, with $NODE and $CLAUDE."
  if [ "$only_check" = yes ]; then return; fi
  say 'Installing it needs administrator rights, so you may be asked for your password on this server.'
  exec sudo -- bash "$HERE/install.sh" --as-root "$OWNER" "$NODE" "$CLAUDE" "$PORT"
}

# What comes after <name> in the service file of the SidePiper that is installed. Empty if there is none. Not from the
# settings: if they are damaged, repairing them must not change the account, or the port that VS Code finds.
installed() { sed -n "s/^$1\([^ ]*\).*/\1/p" "$UNIT" 2> /dev/null || true; }

# Looks where the owner's own shell looks. The service gets full paths, because it doesn't look there.
find_programs() {
  local real
  NODE=$(type -P node || true)
  real=$("${NODE:-false}" -p process.execPath 2> /dev/null || true)
  case $real in
    "$HOME"/* | /snap/*)
      # The name in the shell is often a link that only works there.
      NODE=$real
      WARNINGS+=("Node.js at $NODE seems to belong to a version manager. If that version is removed, SidePiper stops. Then run this again.")
      ;;
  esac
  CLAUDE=$(type -P claude || true)
  # Its own installer puts it there, and a shell that was open before doesn't look there yet.
  if [ -z "$CLAUDE" ] && [ -x "$HOME/.local/bin/claude" ]; then CLAUDE=$HOME/.local/bin/claude; fi
}

# Whether the service can't see a program, because it, or where its link leads, is in a home folder that the service file
# hides: any but the owner's and Homebrew's.
is_hidden() { # <program>
  local place
  for place in "$1" "$(readlink -f -- "$1")"; do
    case $place in
      "$(owner_home)"/* | "$(real_home)"/* | /home/linuxbrew/.linuxbrew/*) ;;
      /home/* | /root/*) return 0 ;;
    esac
  done
  return 1
}

# Changes nothing. Finds everything that is wrong at once, so that nobody has to come back for the next thing.
check_system() {
  local version memory installed_owner value
  case $(uname -s)-$(uname -m)-$(getconf LONG_BIT) in
    Linux-x86_64-64 | Linux-aarch64-64) ;;
    *) PROBLEMS+=('This is not a 64-bit Linux for Intel, AMD or ARM processors. Install the 64-bit edition of your system. To see what it is: uname -m; getconf LONG_BIT') ;;
  esac
  if [ ! -d /run/systemd/system ]; then
    PROBLEMS+=('This system does not run systemd, which starts SidePiper with the server. Use a system that does, such as Ubuntu, Debian or Raspberry Pi OS. To see what runs: ps -p 1')
  fi
  [ "$(id -u)" = 0 ] || command -v sudo > /dev/null || PROBLEMS+=('The command sudo is missing. Install it and allow your account to use it. Part 1 of GUIDE.md says how.')
  # The service starts through it, to leave out the other groups of the owner.
  [ -x /usr/bin/setpriv ] || PROBLEMS+=('The program setpriv is missing. It comes with util-linux. Install it with: sudo apt install util-linux')

  if [ -z "$NODE" ]; then
    PROBLEMS+=("Node.js is not installed. SidePiper needs version $LOWEST_NODE. Install it with these commands:
$(guide_commands node)")
  elif ! version=$(as_owner "$NODE" -p process.versions.node 2> /dev/null); then
    PROBLEMS+=("Node.js at $NODE does not run. To see why: $NODE --version
   If you have another one now, unpack the package and run: bash install.sh")
  elif [ "${version%%.*}" -lt "$LOWEST_NODE" ]; then
    PROBLEMS+=("Node.js at $NODE is version $version. SidePiper needs $LOWEST_NODE or newer. Install it with these commands:
$(guide_commands node)")
  fi
  if [ -z "$CLAUDE" ]; then
    PROBLEMS+=('Claude Code is not installed for this account. Install it with: curl -fsSL https://claude.ai/install.sh | bash')
  elif ! as_owner test -x "$CLAUDE"; then
    PROBLEMS+=("Claude Code is not at $CLAUDE any more. Install it with: curl -fsSL https://claude.ai/install.sh | bash")
  fi

  for value in "$NODE" "$CLAUDE"; do
    if is_hidden "$value"; then
      PROBLEMS+=("SidePiper can't start $value, because it is in another account's home folder, and SidePiper may only open yours. Install that program for your own account, or for everyone, for example in /usr/local.
   Then unpack the package and run: bash install.sh")
    fi
  done

  if ! [[ $PORT =~ ^[0-9]{4,5}$ ]] || [ "$PORT" -lt 1024 ] || [ "$PORT" -gt 65535 ]; then
    PROBLEMS+=('The port must be a number from 1024 to 65535. For example: bash install.sh --port 8766')
  elif ! uses_port "$PORT" && (: < "/dev/tcp/127.0.0.1/$PORT") 2> /dev/null; then
    PROBLEMS+=("Another program already uses port $PORT. To see which: sudo ss -ltnp 'sport = :$PORT'
   Stop that program, or choose another port: bash install.sh --port $((PORT + 1))")
  fi

  installed_owner=$(installed User=)
  if [ -n "$installed_owner" ] && [ "$installed_owner" != "$OWNER" ]; then
    PROBLEMS+=("SidePiper is already installed here for $installed_owner. Sign in with that account, or remove it first with: sidepiper uninstall")
  fi
  # They become part of the service file.
  for value in "$OWNER" "$(owner_home)" "$(real_home)" "$NODE" "$CLAUDE"; do
    [[ $value =~ ^[A-Za-z0-9/._+@-]*$ ]] ||
      PROBLEMS+=("SidePiper can't work with the name \"$value\". Use an account and folders with only letters, digits and the characters / . _ + @ -")
  done

  if [ -L "$(owner_home)/.ssh" ]; then
    WARNINGS+=("$(owner_home)/.ssh is a link. SidePiper keeps this folder out of its own reach, so that a break-in can't add a key to sign in with, but a link could be replaced. Put the folder itself there. If SidePiper is installed already, then run: sidepiper restart")
  fi

  memory=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
  if [ "$memory" -lt 3500 ]; then
    WARNINGS+=("This server has $memory MB of memory, and Claude Code asks for 4 GB. SidePiper will run, but Claude may be slow or stop in the middle of a reply.")
  fi
}

# Whether the SidePiper that is installed holds it, so that installing again isn't refused because of itself. Also while
# the service is stopped and the system holds the port for it, where a connection to try it would start the service.
uses_port() {
  [ "$(installed Environment=SIDEPIPER_PORT=)" = "$1" ] && { systemctl is-active --quiet sidepiper.socket || systemctl is-active --quiet sidepiper; }
}

# The commands in GUIDE.md between the lines <!-- name --> and <!-- name end -->, so that they are written down only once.
guide_commands() {
  awk -v start="<!-- $1 -->" -v end="<!-- $1 end -->" '
    $0 == start { found = 1 }
    $0 == end { exit }
    /^```/ { inside = !inside; next }
    found && inside { print "     " $0 }' "$HERE/GUIDE.md"
}

report() {
  local text
  for text in "${WARNINGS[@]}"; do say "Note: $text"; done
  if [ ${#PROBLEMS[@]} = 0 ]; then return; fi
  say 'SidePiper can not be installed yet. Nothing was changed. This is missing:'
  for text in "${PROBLEMS[@]}"; do say " - $text"; done
  fail 'Once that is done, run the same command again.'
}

install_build() {
  local build folder file is_first=no
  umask 022
  [ -L "$PROGRAM_DIR/current" ] || is_first=yes
  build=$(build_of "$HERE")
  # The package was checked, but the owner can change it since.
  [[ $build =~ ^[0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]{8}$ ]] || odd_package
  folder=$PROGRAM_DIR/$build

  if is_running "$build"; then
    say "SidePiper $build is already installed and running. Nothing was changed."
  elif verify_installed "$build"; then
    # The same build again, for example with another port. Kept, so that it is never missing for a moment.
    change_to "$build"
    say "SidePiper $build is installed and running. It starts with this server from now on."
  else
    mkdir -p "$PROGRAM_DIR"
    rm -rf -- "$folder.new" "$folder.old"
    mkdir "$folder.new"
    # The owner can change the package while this runs. So nothing is read through a link or from what isn't a file, and
    # the copy, which only root can change, is checked again before it is used.
    copy_in SHA256SUMS "$folder.new"
    listed_files "$folder.new/SHA256SUMS" > /dev/null || { rm -rf -- "$folder.new" && odd_package; }
    while read -r file; do copy_in "$file" "$folder.new"; done < <(listed_files "$folder.new/SHA256SUMS")
    (verify_package "$folder.new") || { rm -rf -- "$folder.new" && exit 1; }
    [ "$(build_of "$folder.new")" = "$build" ] || { rm -rf -- "$folder.new" && odd_package; }
    chmod 0755 "$folder.new/sidepiper"
    # On the disk before any name or service file leads to it, so that a power cut can't leave half a build to start.
    sync
    # A damaged copy of the same build is replaced as a whole.
    if [ -d "$folder" ]; then mv -T "$folder" "$folder.old"; fi
    mv -T "$folder.new" "$folder"
    rm -rf -- "$folder.old"
    change_to "$build"
    say "SidePiper $build is installed and running. It starts with this server from now on."
  fi
  say
  describe_claude
  if [ "$is_first" = no ]; then return; fi
  say "Now connect from VS Code. It asks for the same address as ssh does: $OWNER@ and the address of this server."
  say "It needs an SSH key to sign in with. Part 5 of the guide says how: less $PROGRAM_DIR/current/GUIDE.md"
}

# Named after its content too, because two builds of the same version can differ, such as one that the owner built.
build_of() { say "$(< "$1/VERSION")-$(sha256sum "$1/SHA256SUMS" | cut -c 1-8)"; }

copy_in() { # <name in the package> <folder>
  mkdir -p "$(dirname "$2/$1")"
  dd if="$HERE/$1" of="$2/$1" iflag=nofollow,nonblock status=none 2> /dev/null || { rm -rf -- "$2" && odd_package; }
}

is_running() { # <build>, exactly as it would be installed now
  [ "$(readlink "$PROGRAM_DIR/current" || true)" = "$1" ] &&
    verify_installed "$1" &&
    [ "$(settings)" = "$(cat "$PROGRAM_DIR/settings" 2> /dev/null)" ] &&
    [ "$(unit_for "$1")" = "$(cat "$UNIT")" ] &&
    [ "$(socket_for "$1")" = "$(cat "$SOCKET" 2> /dev/null)" ] && systemctl is-enabled --quiet sidepiper.socket &&
    [ -e "$(owner_home)/.ssh" ] &&
    [ -x "$COMMAND" ] && systemctl is-enabled --quiet sidepiper && wait_for_answer
}

verify_installed() { (verify_package "$PROGRAM_DIR/$1") 2> /dev/null; }

main "$@"
exit
