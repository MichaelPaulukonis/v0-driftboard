import { readFile } from "fs/promises";
import { getFirestore } from "firebase-admin/firestore";
import {
  initAdminApp,
  restoreDatabase,
  type DumpFile,
} from "./lib/firestore-dump";

// Restores a backup-all JSON (scripts/backup-all.ts) with the Admin SDK: every doc and
// subcollection, set() in batches of <=500. Overwrites docs with the same path; leaves
// other docs alone. See docs/reference/backup-restore.md.
//
// Emulator (default, only target allowed without flags):
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 pnpm restore:all exports/backup-all.X.json
// Real project (service account key), preferably into a new named database:
//   pnpm restore:all <file> --project <id> --database <name> --i-know-this-overwrites
// Into the live (default) database additionally needs --allow-default-database.

const USAGE = `Usage: pnpm restore:all <backup-all.json> [--project <id>] [--database <name>]
         [--i-know-this-overwrites] [--allow-default-database]`;

function parseArgs(argv: string[]) {
  const opts: {
    file: string;
    project?: string;
    database?: string;
    confirm: boolean;
    allowDefault: boolean;
  } = { file: "", confirm: false, allowDefault: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project") opts.project = argv[++i];
    else if (a === "--database") opts.database = argv[++i];
    else if (a === "--i-know-this-overwrites") opts.confirm = true;
    else if (a === "--allow-default-database") opts.allowDefault = true;
    else if (a.startsWith("--")) throw new Error(`Unknown flag ${a}`);
    else if (!opts.file) opts.file = a;
    else throw new Error(`Unexpected argument ${a}`);
  }
  if (!opts.file) throw new Error("Missing backup file");
  return opts;
}

function refuse(msg: string): never {
  console.error(`REFUSING: ${msg}\n\n${USAGE}`);
  process.exit(2);
}

async function main() {
  let opts: ReturnType<typeof parseArgs>;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    refuse((e as Error).message);
  }

  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  if (!emulator) {
    if (!opts.project || !opts.confirm) {
      refuse(
        "FIRESTORE_EMULATOR_HOST is not set, so this would write to a real project. " +
          "Pass --project <id> --i-know-this-overwrites to do that deliberately.",
      );
    }
    if (!opts.database && !opts.allowDefault) {
      refuse(
        "No --database given: that targets the live (default) database. Restore into a " +
          "separate database (--database <name>, create it first) or add --allow-default-database.",
      );
    }
  }

  const dump = JSON.parse(await readFile(opts.file, "utf8")) as DumpFile;
  if (!dump.collections) refuse(`${opts.file} is not a backup-all dump`);

  const { app, projectId } = initAdminApp(opts.project);
  const database = opts.database ?? "(default)";
  console.log(
    `Restoring ${opts.file}\n  from project ${dump.projectId} @ ${dump.backedUpAt}\n` +
      `  into ${emulator ? "EMULATOR " : ""}project ${projectId}, database ${database}`,
  );

  const db = opts.database
    ? getFirestore(app, opts.database)
    : getFirestore(app);
  const counts = await restoreDatabase(db, dump, console.log);

  console.log("\nRestored (collection path -> docs, backup count):");
  let mismatch = false;
  Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([p, n]) => {
      const expected = dump.counts?.[p];
      if (expected !== undefined && expected !== n) mismatch = true;
      console.log(`  ${p}: ${n} (${expected ?? "?"})`);
    });
  if (mismatch) {
    console.error("Count mismatch between dump file and restored docs");
    process.exit(1);
  }
  console.log("\nRestore complete.");
}

main().catch((error) => {
  console.error("Restore failed:", error);
  process.exit(1);
});
