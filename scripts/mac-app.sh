#!/usr/bin/env bash
# Run Relationship OS privately on a Mac: no hosting, no accounts.
#
#   npm run mac:install     install, or update to the code in this checkout
#   npm run mac:backup      back up the database now (also runs daily at noon)
#   npm run mac:uninstall   remove the app; the database and backups stay
#
# The installed copy lives apart from this checkout, so working on the code
# never disturbs it. It listens on 127.0.0.1 only: nothing else on the network
# can open it. Needs Homebrew and Node 22 or newer (the default, or
# Homebrew's node@24 beside an older default); installs Postgres 16.
set -euo pipefail

HOME_DIR="${HOME:?}/Library/Application Support/RelationshipOS"
CURRENT="$HOME_DIR/app"
BACKUPS="$HOME_DIR/backups"
LOGS="$HOME/Library/Logs/RelationshipOS"
AGENTS="$HOME/Library/LaunchAgents"
LAUNCHER="$HOME/Applications/Relationship OS.app"
SERVER=com.relationshipos.server
BACKUP=com.relationshipos.backup
DB=relationship_os
PORT="${RMOS_PORT:-3777}"
URL="http://localhost:$PORT"
KEEP_BACKUPS=30

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

node_ok() { [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 22 ]; }

pg_bin() { echo "$(brew --prefix postgresql@16)/bin"; }

# Everything the app needs, set here so no .env file can change it.
app_env() {
  export DATABASE_URL="postgres://$(id -un)@localhost:5432/$DB" DATABASE_URL_UNPOOLED=""
  export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="" CLERK_SECRET_KEY=""
  export ALLOW_DEV_AUTH=1 DEV_USER_ID=owner NEXT_TELEMETRY_DISABLED=1
}

backup() {
  mkdir -p "$BACKUPS"
  chmod 700 "$HOME_DIR" "$BACKUPS"
  local file
  file="$BACKUPS/$(date +%Y-%m-%d-%H%M%S).dump"
  # Written under another name first, so an interrupted backup never looks like a good one.
  "$(pg_bin)/pg_dump" -h localhost -Fc -f "$file.partial" "$DB"
  mv "$file.partial" "$file"
  # Names sort by date; keep the newest.
  find "$BACKUPS" -maxdepth 1 -name '*.dump' | sort -r | tail -n +$((KEEP_BACKUPS + 1)) | while read -r old; do rm -f "${old:?}"; done
  echo "Backed up to $file"
}

stop_agent() { launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true; }

start_agent() {
  plutil -lint -s "$AGENTS/$1.plist"
  stop_agent "$1"
  # bootout returns before the job is gone, and bootstrap fails until it is.
  for _ in $(seq 1 10); do
    if launchctl bootstrap "gui/$(id -u)" "$AGENTS/$1.plist" 2>/dev/null; then return; fi
    sleep 1
  done
  die "macOS would not start $1."
}

plist() {
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' \
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' \
    '<plist version="1.0"><dict>'
  cat
  echo '</dict></plist>'
}

write_agents() {
  local node="$1"
  mkdir -p "$AGENTS" "$LOGS"
  plist > "$AGENTS/$SERVER.plist" <<PLIST
  <key>Label</key><string>$SERVER</string>
  <key>WorkingDirectory</key><string>$CURRENT</string>
  <key>ProgramArguments</key><array>
    <string>$node</string><string>node_modules/next/dist/bin/next</string><string>start</string>
    <string>-H</string><string>127.0.0.1</string><string>-p</string><string>$PORT</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>DATABASE_URL</key><string>$DATABASE_URL</string>
    <key>ALLOW_DEV_AUTH</key><string>1</string>
    <key>DEV_USER_ID</key><string>$DEV_USER_ID</string>
    <key>NEXT_TELEMETRY_DISABLED</key><string>1</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS/server.log</string>
  <key>StandardErrorPath</key><string>$LOGS/server.log</string>
PLIST
  plist > "$AGENTS/$BACKUP.plist" <<PLIST
  <key>Label</key><string>$BACKUP</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$CURRENT/scripts/mac-app.sh</string><string>backup</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$(brew --prefix)/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>12</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>$LOGS/backup.log</string>
  <key>StandardErrorPath</key><string>$LOGS/backup.log</string>
PLIST
}

write_launcher() {
  mkdir -p "$LAUNCHER/Contents/MacOS"
  plist > "$LAUNCHER/Contents/Info.plist" <<PLIST
  <key>CFBundleName</key><string>Relationship OS</string>
  <key>CFBundleIdentifier</key><string>com.relationshipos.launcher</string>
  <key>CFBundleExecutable</key><string>open-app</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
PLIST
  # Chrome gives it a window of its own; any other browser gets a tab.
  cat > "$LAUNCHER/Contents/MacOS/open-app" <<LAUNCH
#!/bin/bash
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
else
  open "$URL"
fi
LAUNCH
  chmod +x "$LAUNCHER/Contents/MacOS/open-app"
}

wait_for() {
  for _ in $(seq 1 30); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

install() {
  [ "$(uname)" = Darwin ] || die "this installs on a Mac only."
  local source node pg
  source="$(cd "$(dirname "$0")/.." && pwd)"
  command -v brew >/dev/null || die "Homebrew is missing. Install it from https://brew.sh, then run this again."
  # Homebrew's node@24 sits beside an older default Node without replacing it: use it when the default is too old.
  if ! node_ok; then
    PATH="$(brew --prefix)/opt/node@24/bin:$PATH"
    node_ok || die "Node 22 or newer is needed. Run: brew install node@24 && brew unlink node@24 (unlinking keeps your current default Node)."
  fi
  node="$(command -v node)"
  if ! launchctl print "gui/$(id -u)/$SERVER" >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    die "something else is using port $PORT. Choose another: RMOS_PORT=3778 npm run mac:install"
  fi

  say "Database"
  brew list postgresql@16 >/dev/null 2>&1 || brew install postgresql@16
  pg="$(pg_bin)"
  if ! "$pg/pg_isready" -q -h localhost -p 5432; then
    brew services start postgresql@16
    wait_for "$pg/pg_isready" -q -h localhost -p 5432 || die "Postgres did not start. See: brew services list"
  fi
  app_env
  # Another Postgres (Docker, Postgres.app) may hold port 5432: say so, rather than set up in the wrong one.
  "$pg/psql" -w -h localhost -d postgres -Atc 'select 1' >/dev/null || die "the Postgres on port 5432 did not accept $(id -un). Another Postgres may be running there."
  mkdir -p "$HOME_DIR"
  if [ "$("$pg/psql" -h localhost -d postgres -Atc "select 1 from pg_database where datname = '$DB'")" = 1 ]; then
    backup
  else
    "$pg/createdb" -h localhost "$DB"
  fi

  say "App"
  # Built beside the running copy, so a failed build changes nothing.
  rm -rf "${HOME_DIR:?}/next"
  mkdir -p "$HOME_DIR/next"
  git -C "$source" archive HEAD | tar -x -C "$HOME_DIR/next"
  mkdir -p "$LOGS"
  echo "Building; this takes a minute or two."
  if ! (cd "$HOME_DIR/next" && npm ci --no-audit --no-fund && npm run build) > "$LOGS/build.log" 2>&1; then
    tail -n 40 "$LOGS/build.log" >&2
    die "the build failed, and nothing was changed. Full log: $LOGS/build.log"
  fi
  (cd "$HOME_DIR/next" && npm run -s db:migrate)
  stop_agent "$SERVER"
  rm -rf "${HOME_DIR:?}/app"
  mv "$HOME_DIR/next" "$CURRENT"

  say "Start"
  write_agents "$node"
  write_launcher
  start_agent "$SERVER"
  start_agent "$BACKUP"
  wait_for curl -fsS "$URL" || die "the app did not answer at $URL. See $LOGS/server.log"
  say "Ready at $URL. Open \"Relationship OS\" from the Applications folder in your home folder, or with Spotlight."
}

uninstall() {
  stop_agent "$SERVER"
  stop_agent "$BACKUP"
  rm -f "${AGENTS:?}/$SERVER.plist" "${AGENTS:?}/$BACKUP.plist"
  rm -rf "${HOME:?}/Applications/Relationship OS.app" "${HOME_DIR:?}/app" "${HOME_DIR:?}/next"
  echo "Removed the app. Your data is still in the Postgres database \"$DB\", and backups are in $BACKUPS."
}

case "${1:-}" in
  install) install ;;
  backup) backup ;;
  uninstall) uninstall ;;
  *) die "use install, backup or uninstall." ;;
esac
