#!/bin/bash
# Local, off-Google backup of prod: Firestore (pnpm backup:all) + Firebase Auth users
# (firebase auth:export). Run on demand (`pnpm backup:local`) or weekly via launchd
# (scripts/launchd/com.driftboard.backup.plist). See docs/reference/backup-restore.md.
#
# Env overrides: BACKUP_PROJECT (default v0-driftboard-clone), BACKUP_KEEP (default 8),
# BACKUP_DIR (default <repo>/exports), NODE_BIN_DIR (default: nvm node 22.16.0).
#
# Exit: 0 = both succeeded, 1 = at least one step failed (macOS notification on failure).

set -uo pipefail
umask 077 # outputs contain emails + password hashes

REPO="$(cd "$(dirname "$0")/.." && pwd)"
PROJECT="${BACKUP_PROJECT:-v0-driftboard-clone}"
KEEP="${BACKUP_KEEP:-8}"
export BACKUP_DIR="${BACKUP_DIR:-$REPO/exports}"
LOG="$BACKUP_DIR/backup-local.log"

# launchd starts with a bare PATH and no shell profile: name the binaries' dirs explicitly.
# node is nvm-managed, so this path changes when the node version does.
NODE_BIN_DIR="${NODE_BIN_DIR:-$HOME/.nvm/versions/node/v22.16.0/bin}"
export PATH="$HOME/Library/pnpm:$NODE_BIN_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PNPM_HOME="$HOME/Library/pnpm"

mkdir -p "$BACKUP_DIR"
exec > >(tee -a "$LOG") 2>&1

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

cd "$REPO" || exit 1
log "=== backup-local start (project $PROJECT, keep $KEEP, dir $BACKUP_DIR)"

failed=()

# 1. Firestore: whole DB incl. subcollections, via Admin SDK + scripts/serviceAccountKey.json.
#    Never let an inherited emulator env var silently redirect a prod backup.
if env -u FIRESTORE_EMULATOR_HOST -u GCLOUD_PROJECT pnpm backup:all; then
  log "firestore: ok"
else
  log "firestore: FAILED"
  failed+=(firestore)
fi

# 2. Auth users. Uses the firebase CLI login (~/.config/configstore/firebase-tools.json),
#    not the service account. Password hashes need the project's hash config to be usable;
#    see docs/reference/backup-restore.md.
ts="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
auth_file="$BACKUP_DIR/auth.$PROJECT.$ts.json"
if firebase auth:export "$auth_file" --format=json --project "$PROJECT" --non-interactive &&
  [ -s "$auth_file" ]; then
  log "auth: ok ($(grep -o '"localId"' "$auth_file" | wc -l | tr -d ' ') users) -> $auth_file"
else
  log "auth: FAILED (if this is an auth error, run 'firebase login --reauth' interactively)"
  rm -f "$auth_file"
  failed+=(auth)
fi

chmod 600 "$BACKUP_DIR"/backup-all.*.json "$BACKUP_DIR"/auth.*.json "$LOG" 2>/dev/null

# 3. Prune: keep the newest $KEEP of each kind for this project. Only prune after a
#    successful run of that kind, so repeated failures never eat the good copies.
prune() {
  local pattern="$1"
  # shellcheck disable=SC2012 # filenames are ours: no spaces/newlines
  ls -t $pattern 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r f; do
    log "prune: $f"
    rm -f "$f"
  done
}
[[ " ${failed[*]-} " != *" firestore "* ]] && prune "$BACKUP_DIR/backup-all.$PROJECT.*.json"
[[ " ${failed[*]-} " != *" auth "* ]] && prune "$BACKUP_DIR/auth.$PROJECT.*.json"

if [ ${#failed[@]} -gt 0 ]; then
  log "=== backup-local FAILED: ${failed[*]}"
  osascript -e "display notification \"Failed: ${failed[*]} - see $LOG\" with title \"Driftboard backup\"" 2>/dev/null
  exit 1
fi
log "=== backup-local done"
