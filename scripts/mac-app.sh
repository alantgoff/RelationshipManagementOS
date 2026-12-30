#!/usr/bin/env bash
# Relationship OS as an app on this Mac: no hosting, no accounts, nothing else to install to run it.
#
#   npm run mac:install     build the app from this checkout and install it, or update the one there
#   npm run mac:uninstall   remove the app; the records and backups stay
#
# Building needs Node 22.12 or newer. The app keeps its records in
# ~/Library/Application Support/RelationshipOS and nothing here touches them.
set -euo pipefail

HOME_DIR="${HOME:?}/Library/Application Support/RelationshipOS"
LOGS="$HOME_DIR/logs"
APP="$HOME/Applications/Relationship OS.app"
AGENTS="$HOME/Library/LaunchAgents"
# The earlier install ran under launchd on Homebrew's Postgres.
OLD_SERVER=com.relationshipos.server
OLD_BACKUP=com.relationshipos.backup

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

on_a_mac() { [ "$(uname)" = Darwin ] || die "this works on a Mac only."; }

# build <folder>: puts the app in that folder. Works on Linux too, where the app is tested.
build() {
  local out source
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  source="$(cd "$(dirname "$0")/.." && pwd)"
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' 2>/dev/null ||
    die "building needs Node 22.12 or newer. Get it from https://nodejs.org, then run this again."
  scratch="$(mktemp -d)"
  trap 'rm -rf "${scratch:?}"' EXIT
  # Tracked files only, as committed, so no .env file or half-made change can get into the app.
  git -C "$source" archive HEAD | tar -x -C "$scratch"
  # The bash that comes with macOS does not stop at a failed ( ... ) by itself.
  (cd "$scratch" && npm ci --include=dev --no-audit --no-fund) || exit 1
  (cd "$scratch/desktop" && npm ci --include=dev --no-audit --no-fund && npm run -s typecheck && node build.mjs "$out") || exit 1
}

app_running() { pgrep -f "^$APP/Contents/" >/dev/null; }

quit_app() {
  app_running || return 0
  echo "Quitting the app that is open."
  # The app's own process only: it stops its server and database itself.
  pkill -TERM -f "^$APP/Contents/MacOS/" || true
  for _ in $(seq 1 60); do
    app_running || return 0
    sleep 0.5
  done
  die "the app is still open. Quit it, then run this again."
}

# The earlier install stops, and the new app is told where its records are. Its database is left as it was.
retire_earlier() {
  local agent database
  mkdir -p "$HOME_DIR"
  if [ -f "$AGENTS/$OLD_SERVER.plist" ]; then
    if [ ! -d "$HOME_DIR/data" ]; then
      database="$(plutil -extract EnvironmentVariables.DATABASE_URL raw -o - "$AGENTS/$OLD_SERVER.plist")" ||
        die "could not read where the earlier install keeps its records ($AGENTS/$OLD_SERVER.plist). Nothing was changed."
      printf '{ "database": "%s" }\n' "$database" > "$HOME_DIR/moving-in.json"
      echo "The earlier install keeps its own database, untouched. The new app copies your records from it when it first opens."
    fi
  fi
  for agent in "$OLD_SERVER" "$OLD_BACKUP"; do
    [ -f "$AGENTS/$agent.plist" ] || continue
    launchctl bootout "gui/$(id -u)/$agent" 2>/dev/null || true
    rm -f "${AGENTS:?}/$agent.plist"
  done
  rm -rf "${HOME_DIR:?}/app" "${HOME_DIR:?}/next"
}

install() {
  on_a_mac
  mkdir -p "$LOGS"
  chmod 700 "$HOME_DIR"
  say "Building; this takes a few minutes"
  # Built apart from the installed app, so a failed build changes nothing.
  local made
  made="$(mktemp -d)"
  if ! bash "$0" build "$made" > "$LOGS/build.log" 2>&1; then
    tail -n 40 "$LOGS/build.log" >&2
    rm -rf "${made:?}"
    die "the build failed, and nothing was changed. Full log: $LOGS/build.log"
  fi

  say "Installing"
  quit_app
  retire_earlier
  mkdir -p "$(dirname "$APP")"
  rm -rf "${APP:?}"
  mv "$made/$(basename "$APP")" "$APP"
  rm -rf "${made:?}"
  open "$APP"
  say "Done. Relationship OS is opening; from now on open it with Spotlight, or from Applications in your home folder."
}

uninstall() {
  on_a_mac
  quit_app
  retire_earlier
  rm -rf "${APP:?}"
  echo "Removed the app. Your records and backups are still in $HOME_DIR"
}

case "${1:-}" in
  install) install ;;
  uninstall) uninstall ;;
  build) build "${2:?say which folder to put the app in}" ;;
  *) die "use install or uninstall." ;;
esac
