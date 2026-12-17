# Backup & Restore

Prod is the `prod` alias in `.firebaserc` (project `v0-driftboard-clone`). There are two independent layers: Google-managed Firestore backups (in Google Cloud), and local JSON backups on this Mac (off Google). Together they cover Firestore data and Firebase Auth users.

| Layer                    | What                             | When                                              | Where                                    | Retention             |
| ------------------------ | -------------------------------- | ------------------------------------------------- | ---------------------------------------- | --------------------- |
| Managed Firestore backup | Whole `(default)` database       | Weekly, Saturdays (Google schedule)               | Google Cloud, same project               | 20 days               |
| `pnpm backup:all`        | Whole Firestore DB as typed JSON | On demand                                         | `exports/backup-all.<project>.<ts>.json` | Until pruned          |
| `pnpm backup:local`      | `backup:all` + Auth users export | On demand, and weekly via launchd (Sundays 10:00) | `exports/`                               | Newest 8 of each kind |

## Managed Firestore backups (Google)

Set up on the prod project; Google runs them, nothing local is involved. They cannot be triggered on demand - use `pnpm backup:all` for that.

```sh
firebase firestore:backups:schedules:list --project prod   # the weekly schedule
firebase firestore:backups:list --project prod             # existing backups (name = projects/.../backups/<id>)
```

Restore always goes into a **new** database (it cannot overwrite an existing one):

```sh
firebase firestore:databases:restore --project prod \
  --backup projects/v0-driftboard-clone/locations/<loc>/backups/<id> \
  --database restore-YYYYMMDD
```

Inspect the restored database in the console (or point a script at it with `--database`). To make it live, either copy the docs you need back into `(default)`, or (full disaster) restore the local JSON into `(default)` - see below. The app only talks to `(default)`. Delete the scratch database afterwards (`firebase firestore:databases:delete restore-YYYYMMDD --project prod`) - it is billed like any other.

Gaps: 20-day retention, lives in the same Google project/account as the data (no protection if the project or account is lost), no Auth users.

## Local backups

### On demand

```sh
pnpm backup:all     # Firestore only, via scripts/serviceAccountKey.json (gitignored admin key)
pnpm backup:local   # Firestore + Auth, prune, log - what launchd runs
```

`backup:all` walks every collection, document and subcollection (including `history`) and writes typed JSON: Timestamps, GeoPoints and DocumentReferences are tagged with `__type` so the restore can rebuild them. It is read-only. When `FIRESTORE_EMULATOR_HOST` is set it reads the emulator instead (project from `GCLOUD_PROJECT`); `backup-local.sh` strips that variable so a stray emulator env never redirects a prod backup.

`backup:local` (`scripts/backup-local.sh`) runs `backup:all`, then `firebase auth:export exports/auth.<project>.<ts>.json --format=json`, chmods everything to 600, prunes to the newest `BACKUP_KEEP` (default 8) of each kind for that project, logs to `exports/backup-local.log`, and exits non-zero with a macOS notification if either step failed. A kind is only pruned after a successful run of that kind, so repeated failures never eat the good copies. Overrides: `BACKUP_PROJECT`, `BACKUP_KEEP`, `BACKUP_DIR`, `NODE_BIN_DIR`.

### Weekly via launchd

Template: `scripts/launchd/com.driftboard.backup.plist` (install/uninstall commands are in its header comment). Sundays 10:00 local time, the day after the managed backup. If the Mac is asleep at that time, launchd runs the job on wake; if it is powered off, that week is skipped (`StartCalendarInterval` semantics). Output: `exports/backup-local.log` (script) and `exports/launchd.backup.log` (launchd-level errors).

```sh
launchctl kickstart -p gui/$(id -u)/com.driftboard.backup              # run now
launchctl print gui/$(id -u)/com.driftboard.backup | grep 'last exit'   # last result
tail -20 exports/backup-local.log
```

Caveats:

- **Node path is pinned.** launchd does not load the shell profile, so the script sets `PATH` itself, including nvm's `~/.nvm/versions/node/v22.16.0/bin`. After switching node versions, update `NODE_BIN_DIR` in the script (or the plist's environment), or the job fails with `node: command not found`.
- **Auth export uses the Firebase CLI login**, not the service account: the refresh token in `~/.config/configstore/firebase-tools.json`. It works unattended as long as that token is valid. It stops working after `firebase logout`, a Google password change, or revoking the CLI's access; the log then says `auth: FAILED` and you get a notification. Fix: `firebase login --reauth` in a terminal.
- **The repo must not live in a TCC-protected folder** (Desktop, Documents, iCloud Drive) or launchd's bash gets "Operation not permitted". `~/projects` is fine.

## Auth users export

`exports/auth.<project>.<ts>.json` holds every Auth user: uid, email, email-verified flag, provider info, and the scrypt password hash + salt. Driftboard uses email/password sign-in, so the hashes matter: they can only be re-imported if you also have the project's **password hash parameters** (Firebase console > Authentication > Users > the "..." menu above the user list > Password hash parameters). Copy those into the password manager once; they do not change.

Restore (into a project that does not already have those users, or to recreate deleted ones):

```sh
firebase auth:import exports/auth.v0-driftboard-clone.<ts>.json --project <target> \
  --hash-algo=SCRYPT --hash-key=<base64_signer_key> --salt-separator=<base64_salt_separator> \
  --rounds=<rounds> --mem-cost=<mem_cost>
```

Import keeps the original UIDs, which is what Firestore data (`createdBy`, memberships, `users/{uid}`) keys on. Without the hash parameters, users are imported but must reset their password.

## Restoring the local Firestore JSON

`pnpm restore:all <file>` (`scripts/restore-all.ts`) writes every doc and subcollection back with the Admin SDK, in batches of 500, using `set()` - a doc in the backup overwrites the doc at the same path; docs not in the backup are left alone. Restore into an empty database for an exact copy. It prints restored counts next to the dump's counts and exits non-zero on a mismatch.

Safety: with `FIRESTORE_EMULATOR_HOST` set it only writes to the emulator. Without it, it refuses unless given `--project <id> --i-know-this-overwrites`, and it additionally refuses the live `(default)` database unless given `--database <name>` (preferred) or `--allow-default-database`.

```sh
# 1. Rehearse against the emulator (no Google access at all)
firebase emulators:exec --only firestore --project demo-driftboard \
  "node dist/scripts/restore-all.js exports/backup-all.v0-driftboard-clone.<ts>.json"
# (run `pnpm restore:all` once first, or `npx tsc -p scripts/tsconfig.json`, to compile dist/)

# 2. Into a scratch database in prod (create it first: firebase firestore:databases:create restore-YYYYMMDD --location <loc> --project prod)
pnpm restore:all exports/backup-all.v0-driftboard-clone.<ts>.json \
  --project v0-driftboard-clone --database restore-YYYYMMDD --i-know-this-overwrites

# 3. Full disaster only: into the live database
pnpm restore:all exports/backup-all.v0-driftboard-clone.<ts>.json \
  --project v0-driftboard-clone --i-know-this-overwrites --allow-default-database
```

The round trip is covered by `tests/integration/backup-restore.test.ts` (part of `pnpm test:integration`): seed the emulator with nested `history` subcollections, Timestamps (top-level, nested in maps and arrays), a GeoPoint, a DocumentReference and 520 docs (multi-batch), dump through JSON, wipe, restore, and compare deep-equal plus Firestore types.

Restoring Firestore data does not touch Auth, security rules or indexes. Rules and indexes are in git (`firestore.rules`, `firestore.indexes.json`); deploy with `firebase deploy --only firestore --project <target>`.

## Safety notes

- Both export kinds contain PII (emails, display names; auth also has password hashes). They live in `exports/`, which is gitignored, with mode 600. Never commit, attach or upload them.
- `exports/` is inside the repo, so Time Machine picks it up - that is the off-machine copy. Check Time Machine is on and the repo is not excluded. Time Machine backups should be encrypted for the same PII reason.
- `scripts/serviceAccountKey.json` is a full admin key for prod. Anything that can read it can read and overwrite the whole database.

## Not covered

- Point-in-time recovery between backups. PITR status was not checked (`firebase firestore:databases:get "(default)" --project prod` shows it); without it, worst case loses the changes since the last managed or local backup (up to a week).
- Firebase Storage (Driftboard does not use it), Remote Config, Hosting config.
- Copies outside this Mac other than Time Machine (no cloud/offsite copy that is independent of both Google and this machine).
- Auth password hash parameters (manual, one-time - see above).
- Docs that exist only as parents of subcollections ("missing" docs in the console): `backup:all` cannot see their subcollections. Driftboard never creates those.

## Restore drill log

### 2026-12-17 - managed backup into scratch database

- Backup: weekly managed backup, snapshot 2026-12-12T06:12Z (`projects/v0-driftboard-clone/locations/nam5/backups/0f77041f-...`).
- Command: `firebase firestore:databases:restore --project prod -d restore-drill -b <backup name>`. Restore took ~3 minutes.
- Verified with Admin SDK counts (`getFirestore(app, "restore-drill")`) vs live `(default)`. All collections present; restored counts were at or slightly below live, matching activity since the snapshot:

| Collection                      | Restored | Live (12-17) |
| ------------------------------- | -------- | ------------ |
| activities                      | 262      | 274          |
| board_memberships               | 14       | 14           |
| boards_current                  | 20       | 20           |
| cards_current                   | 215      | 217          |
| comments_current                | 116      | 117          |
| lists_current                   | 53       | 53           |
| profiles                        | 5        | 5            |
| users                           | 5        | 5            |
| history (all, collection group) | 656      | 671          |

- Cleanup: `firebase firestore:databases:delete restore-drill --project prod --force`. Note: the restored database gets closed (deny-all) rules, so the app can't read it; switching the app to a restored database would need rules deployed to it, or restore over `(default)` via the JSON path.
- Problems found: none.

### 2026-12-17 - local JSON dump into emulator

- Restored the 2026-10-07 prod JSON dump into the emulator with `pnpm restore:all`; all 11 collection counts matched the dump. Round trip (dump, wipe, restore, deep-compare incl. Timestamp/GeoPoint/ref types) is covered by `tests/integration/backup-restore.test.ts`.
- First real `pnpm backup:local` and a launchd `kickstart` run both succeeded (exit 0, Firestore + 5 Auth accounts).
