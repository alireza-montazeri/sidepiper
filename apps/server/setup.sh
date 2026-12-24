#!/bin/bash
# Takes a server with Ubuntu or Debian all the way to a running SidePiper.
#
#   bash setup.sh
#
# As root, it first makes an account for SidePiper, because SidePiper must not run as the administrator, and goes on there.
# Then it installs what is missing of Node.js, Claude Code and an SSH server, lets you sign in to Claude, and installs
# SidePiper. It says what it is going to do and asks first. It is safe to run again: what is there already stays as it is.
#
# Programs come from the packages of your system, nodejs.org, claude.ai and the release of SidePiper that this file belongs
# to, and from nowhere else. It never reads or keeps your Claude sign-in: Claude Code asks for that by itself.
#
# makePackage.ts fills in the version, and the checksum of the package that belongs to it.
set -euo pipefail

VERSION=@VERSION@
CHECKSUM=@CHECKSUM@

RELEASES=https://github.com/alireza-montazeri/sidepiper/releases
GUIDE=https://github.com/alireza-montazeri/sidepiper/blob/v$VERSION/apps/server/install/GUIDE.md
NODE_VERSION=24
UNIT=/etc/systemd/system/sidepiper.service
WORK=''
MISSING_PACKAGES=()

main() {
  [[ $CHECKSUM =~ ^[0-9a-f]{64}$ ]] || fail "This file is not from a release of SidePiper. Get setup.sh from $RELEASES"
  # It has questions, and so have sudo and the sign-in to Claude.
  if [ ! -t 0 ] || [ ! -f "${BASH_SOURCE[0]:-}" ]; then
    fail 'Save this file on the server, and run it in a terminal there: bash setup.sh'
  fi
  SCRIPT=$(readlink -f -- "${BASH_SOURCE[0]}")
  check_system
  case "$(id -u) ${1:-}" in
    '0 --make-account') make_account ;;
    '0 ')
      [ -z "${SUDO_USER:-}" ] || [ "$SUDO_USER" = root ] || fail 'Run this without sudo: bash setup.sh'
      make_account
      ;;
    '0 '*) fail 'Run it like this: bash setup.sh' ;;
    *' ' | *' --own-account') set_up "${1:-}" ;;
    *) fail 'Run it like this: bash setup.sh' ;;
  esac
}

say() { printf '%s\n' "$*"; }

fail() {
  printf '\n%s\n' "$*" >&2
  exit 1
}

# Asks until the answer is yes or no. No answer at all, such as Ctrl+D, ends everything.
agree() { # <question>
  local answer
  while true; do
    read -r -p "$1 Type yes or no: " answer || fail 'Nothing more was changed. To go on later, run this again: bash setup.sh'
    case $answer in yes) return 0 ;; no) return 1 ;; esac
  done
}

fetch() { # <address> <file>
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 -o "$2" -- "$1" ||
    fail "Could not download $1
Check that this server can reach the internet. Then run this again: bash setup.sh"
}

# First of all, so that nobody answers questions on a system where this can't work.
check_system() {
  local system
  # shellcheck source=/dev/null
  system=$(. /etc/os-release 2> /dev/null && printf '%s' "${ID:-}") || true
  case $system in
    ubuntu | debian) ;;
    *) fail "This script knows only Ubuntu and Debian. On another Linux, follow the guide: $GUIDE" ;;
  esac
  case $(uname -m)-$(getconf LONG_BIT) in
    x86_64-64 | aarch64-64) ;;
    *) fail 'SidePiper needs a 64-bit system for Intel, AMD or ARM processors. Install the 64-bit edition of your system first.' ;;
  esac
  [ -d /run/systemd/system ] || fail 'This system does not run systemd, which starts SidePiper with the server. In WSL, switch systemd on first: https://learn.microsoft.com/windows/wsl/systemd'
}

# The account that SidePiper is installed for. Empty if it isn't installed.
installed_for() { sed -n 's/^User=//p' "$UNIT" 2> /dev/null || true; }

# The keys in a file of SSH keys that open an account without limits. Rented servers often give root a line that only tells
# whoever uses the key to sign in as somebody else. In a new account it would do the same, and VS Code would not get in.
open_keys() { # <file>
  grep -E '^(ssh-|ecdsa-|sk-)' -- "$1" 2> /dev/null
}

home_of() { getent passwd "$1" | cut -d: -f6; }

# A server that has just started is often still installing updates, so both steps wait for their turn. Only the second one
# has a setting for that.
install_packages() { # <package>...
  local with_rights=() said try
  [ "$(id -u)" = 0 ] || with_rights=(sudo)
  say
  say "Installing $*."
  for ((try = 1; ; try++)); do
    if said=$("${with_rights[@]}" env LC_ALL=C apt-get update 2>&1); then break; fi
    if [[ $said != *'Could not get lock'* ]] || [ $try = 60 ]; then
      say "$said"
      fail "Could not install $*. The reason is above. Once it is solved, run this again: bash setup.sh"
    fi
    if [ $try = 1 ]; then say 'This server is installing updates at the moment. This waits up to 10 minutes for that.'; fi
    sleep 10
  done
  "${with_rights[@]}" env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=600 install -y "$@" ||
    fail "Could not install $*. The reason is above. Once it is solved, run this again: bash setup.sh"
}

# --- As root: an account for SidePiper ---

make_account() {
  local name keys gets_keys=no
  # A root shell from "su" may not look there.
  PATH=$PATH:/usr/sbin:/sbin
  name=$(installed_for)
  if [ -n "$name" ]; then
    say "SidePiper is installed for the account $name."
    go_on_as "$name"
  fi
  say 'SidePiper must not run as the administrator of this server. It gets an account of its own.'
  say
  ask_for_name
  # Of whoever is signed in now. Also for an account that is there already, because this may have been cut off before.
  keys=$(open_keys "$(home_of "${SUDO_USER:-root}")/.ssh/authorized_keys") || true

  say
  if getent passwd "$name" > /dev/null; then
    say "The account $name is there already, so SidePiper will use it."
    if [ -n "$keys" ] && ! as_account "$name" 'test -s .ssh/authorized_keys'; then gets_keys=yes; fi
  else
    say "This makes the account $name."
    if [ -n "$keys" ]; then gets_keys=yes; fi
  fi
  say "With its password, $name can get administrator rights through sudo."
  command -v sudo > /dev/null || say 'The program sudo is missing, so it is installed from the packages of your system.'
  if [ $gets_keys = yes ]; then say "The SSH keys that open the account you use now will open $name too."; fi
  agree 'Go on?' || fail 'Nothing was changed. To choose again: bash setup.sh'

  getent passwd "$name" > /dev/null || useradd --create-home --shell /bin/bash -- "$name" ||
    fail "Could not make the account $name. The reason is above. To try another name: bash setup.sh"
  # Permissions too, because the folder can be there already: some systems give one to every new account.
  if [ $gets_keys = yes ]; then
    as_account "$name" 'umask 077 && mkdir -p .ssh && chmod 700 .ssh && cat > .ssh/authorized_keys && chmod 600 .ssh/authorized_keys' <<< "$keys"
  fi
  command -v sudo > /dev/null || install_packages sudo
  if ! id -nG "$name" | tr ' ' '\n' | grep -qx sudo; then usermod -aG sudo "$name"; fi
  if ! has_password "$name"; then
    say
    say "Choose a password for $name. Take a long one: on some servers, it opens the account from anywhere. Nothing shows while you type."
    passwd "$name" || passwd "$name" || true
  fi
  has_password "$name" || fail "$name has no password yet. Run this again to choose one: bash setup.sh"
  go_on_as "$name"
}

go_on_as() { # <name>
  # Kept there, for the next time.
  as_account "$1" 'cat > sidepiper-setup.sh' < "$SCRIPT"
  say
  say "Going on as $1. To do that later: sign in as $1 and run: bash sidepiper-setup.sh"
  say
  exec sudo --login --user="$1" -- env "SSH_CONNECTION=${SSH_CONNECTION:-}" bash sidepiper-setup.sh --own-account
}

# Leaves it in "name".
ask_for_name() {
  local number
  while true; do
    read -r -p 'Name for the account, such as alex: ' name || fail 'Nothing was changed. To choose a name later: bash setup.sh'
    if ! [[ $name =~ ^[a-z][a-z0-9_-]{0,30}$ ]]; then
      say 'Use small letters, digits, - and _ only, and begin with a letter.'
      continue
    fi
    number=$(id -u -- "$name" 2> /dev/null) || return 0
    if [ "$number" -ge 1000 ] && [ "$number" -lt 60000 ]; then return 0; fi
    say "$name belongs to the system. Choose another name."
  done
}

has_password() { [ "$(passwd --status "$1" | cut -d ' ' -f 2)" = P ]; }

# In its home folder. Not as root, so that nothing there can lead root to another place.
as_account() { # <name> <commands>
  runuser -u "$1" -- env HOME="$(home_of "$1")" sh -c "cd && $2"
}

# --- As the account that SidePiper runs as ---

set_up() { # [--own-account], if this script chose the account, so that it doesn't offer another one
  local other installed_version
  other=$(installed_for)
  if [ -n "$other" ] && [ "$other" != "$(id -un)" ]; then
    fail "SidePiper is already installed here for $other. Sign in with that account and run this there."
  fi
  # This file stays on the server, so it can be older than what was installed since.
  installed_version=$(cat /opt/sidepiper/current/VERSION 2> /dev/null) || true
  if [ "$(printf '%s\n' "$installed_version" "$VERSION" | sort -V | tail -n 1)" != "$VERSION" ]; then
    fail "SidePiper $installed_version is installed here, which is newer than this script. Get the new setup.sh from $RELEASES"
  fi
  command -v sudo > /dev/null || fail 'The command sudo is missing, which this needs to install programs. Sign in as root and run this there: bash setup.sh'
  # Asks nothing, and doesn't count a password that was typed a moment ago.
  if [ -z "$other" ] && sudo -k -n true 2> /dev/null; then
    say "Your account, $(id -un), gets administrator rights without a password. So whoever breaks into SidePiper could do everything on this server."
    if [ "$1" != --own-account ]; then
      say 'SidePiper is safer in an account of its own that needs a password for that.'
      if agree 'Make such an account now?'; then
        exec sudo -- env "SSH_CONNECTION=${SSH_CONNECTION:-}" bash "$SCRIPT" --make-account
      fi
    fi
    say
  fi

  # Claude Code's own installer puts it there, and a shell that was open before doesn't look there yet.
  PATH=$PATH:$HOME/.local/bin
  WORK=$(mktemp -d)
  trap 'rm -rf -- "$WORK"' EXIT
  find_missing
  show_plan
  sudo -v || fail "Your account, $(id -un), did not get administrator rights. If only the password was wrong, run this again: bash setup.sh
If this account may not use sudo, sign in as root and run it there, with $(id -un) as the name."
  if [ ${#MISSING_PACKAGES[@]} != 0 ]; then install_packages "${MISSING_PACKAGES[@]}"; fi
  fetch_sidepiper
  has_node || install_node
  has_claude || install_claude
  is_signed_in || sign_in
  say
  # It asks for administrator rights by itself, and says what is wrong and what to do.
  bash "$WORK/sidepiper-server-$VERSION/install.sh" || exit 1
  say_address
}

find_missing() {
  command -v curl > /dev/null || MISSING_PACKAGES+=(curl)
  [ -s /etc/ssl/certs/ca-certificates.crt ] || MISSING_PACKAGES+=(ca-certificates)
  command -v ss > /dev/null || MISSING_PACKAGES+=(iproute2)
  [ -x /usr/sbin/sshd ] || MISSING_PACKAGES+=(openssh-server)
}

has_node() {
  local version
  version=$(node -p process.versions.node 2> /dev/null) && [ "${version%%.*}" -ge "$NODE_VERSION" ]
}

has_claude() { command -v claude > /dev/null; }

# Keys of this shell don't count, because the service doesn't have them.
is_signed_in() {
  local answer
  has_claude || return 1
  answer=$(env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN claude auth status 2> /dev/null) || true
  [[ $answer =~ \"loggedIn\":\ *true ]]
}

show_plan() {
  local plan=()
  if [ ${#MISSING_PACKAGES[@]} != 0 ]; then plan+=("Install from the packages of your system: ${MISSING_PACKAGES[*]}"); fi
  if [[ " ${MISSING_PACKAGES[*]} " == *' openssh-server '* ]]; then
    plan+=('Let this server be reached with SSH, which is how VS Code gets to SidePiper. That is what openssh-server is for')
  fi
  has_node || plan+=("Install Node.js $NODE_VERSION from nodejs.org, in /usr/local")
  has_claude || plan+=("Install Claude Code with Anthropic's own installer, from claude.ai, in your home folder")
  is_signed_in || plan+=('Let you sign in to Claude. For that you open a link in a browser, on any computer')
  if [ "$installed_version" != "$VERSION" ]; then plan+=("Install SidePiper $VERSION, which then starts with this server"); fi
  if [ ${#plan[@]} = 0 ]; then return; fi

  say "This sets up SidePiper for the account $(id -un):"
  say
  printf ' - %s.\n' "${plan[@]}"
  say
  say 'Installing needs administrator rights, so you may be asked for your password on this server.'
  agree 'Go on?' || fail 'Nothing was changed. To start again: bash setup.sh'
}

# Before anything big is installed, so that a release that can't be reached is noticed early.
fetch_sidepiper() {
  local package=$WORK/sidepiper-server-$VERSION.tar.gz
  fetch "$RELEASES/download/v$VERSION/sidepiper-server-$VERSION.tar.gz" "$package"
  sha256sum --check --status <<< "$CHECKSUM  $package" ||
    fail 'The package of SidePiper that arrived is not the one that belongs to this script, so it was not used. Run this again: bash setup.sh
If that does not help, get setup.sh again too.'
  tar -xzf "$package" -C "$WORK"
}

# The same as in part 2 of GUIDE.md.
install_node() {
  local from=https://nodejs.org/dist/latest-v$NODE_VERSION.x cpu file
  say
  say "Installing Node.js $NODE_VERSION."
  cpu=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
  fetch "$from/SHASUMS256.txt" "$WORK/SHASUMS256.txt"
  file=$(grep -oE "node-v$NODE_VERSION\.[0-9.]+-linux-$cpu\.tar\.gz\$" "$WORK/SHASUMS256.txt") ||
    fail "nodejs.org has no Node.js $NODE_VERSION for this server at the moment. Install it as part 2 of the guide says, then run this again: $GUIDE"
  fetch "$from/$file" "$WORK/$file"
  (cd "$WORK" && grep " $file\$" SHASUMS256.txt | sha256sum --check --status) ||
    fail 'The Node.js that arrived is damaged, so it was not used. Run this again: bash setup.sh'
  sudo tar -xzf "$WORK/$file" -C /usr/local --strip-components=1 --no-same-owner --exclude='*.md' --exclude=LICENSE ||
    fail 'Could not install Node.js. The reason is above. Once it is solved, run this again: bash setup.sh'
  # Before any older one.
  PATH=/usr/local/bin:$PATH
  has_node || fail "Node.js was installed in /usr/local, but does not run. To see why: /usr/local/bin/node --version"
}

install_claude() {
  say
  say 'Installing Claude Code.'
  # As a whole first, so that a lost connection can't leave half of it to run.
  fetch https://claude.ai/install.sh "$WORK/install-claude.sh"
  bash "$WORK/install-claude.sh" || fail 'Could not install Claude Code. The reason is above. Once it is solved, run this again: bash setup.sh'
  has_claude || fail 'Claude Code was installed, but the command claude is not there. Sign out of this server and in again, then run this again: bash setup.sh'
}

# Without a sign-in, SidePiper can still be installed: it says what is missing, and notices a sign-in by itself.
sign_in() {
  say
  say 'Now sign in to Claude. This is between you and Claude Code: SidePiper never sees it.'
  claude auth login || true
  is_signed_in || say "You are not signed in to Claude yet. SidePiper is installed anyway. Sign in later with: claude auth login"
}

say_address() {
  local address port
  read -r _ _ address port <<< "${SSH_CONNECTION:-}"
  if [ -z "$address" ]; then read -r address _ <<< "$(hostname -I 2> /dev/null || true)"; fi
  if [ -n "$address" ]; then
    # So that the end of the address and the port can be told apart.
    if [[ $address == *:* ]]; then address="[$address]"; fi
    case ${port:-22} in 22) port='' ;; *) port=:$port ;; esac
    say
    say "In VS Code, enter $(id -un)@$address$port in SidePiper. If you reach this server under another name or address, use that one instead of $address."
  fi
  if open_keys ~/.ssh/authorized_keys > /dev/null; then
    say 'This account has an SSH key already. With that key on the computer with VS Code, there is nothing else to set up.'
  else
    say "This account has no SSH key yet. What to do on the computer with VS Code: $GUIDE#5-sign-in-with-an-ssh-key"
  fi
}

# On the last line, so that nothing runs before all of the file is there.
main "$@"
exit
