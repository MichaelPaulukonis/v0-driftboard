import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { getFirestore } from "firebase-admin/firestore";
import { dumpDatabase, initAdminApp } from "./lib/firestore-dump";

// Whole-database snapshot: every collection, every document, every subcollection (incl. history).
// Read-only. Unlike backup.ts (per-user), this covers shared boards, memberships, users,
// activities and the immutable history trail. Run before any rules/schema/data migration.
//
// Target: prod via scripts/serviceAccountKey.json by default; the Firestore emulator when
// FIRESTORE_EMULATOR_HOST is set (project from GCLOUD_PROJECT). Restore with restore-all.ts.

async function main() {
  const { app, projectId, emulator } = initAdminApp();
  console.log(
    `Backing up ALL data in project: ${projectId}${emulator ? " (emulator)" : ""}`,
  );
  const dump = await dumpDatabase(getFirestore(app), projectId, console.log);

  const filename = `backup-all.${projectId}.${dump.backedUpAt.replace(/[:.]/g, "-")}.json`;
  const exportsDir =
    process.env.BACKUP_DIR ?? path.join(process.cwd(), "exports");
  const filePath = path.join(exportsDir, filename);

  await mkdir(exportsDir, { recursive: true });
  // 0600: dumps include user profiles (emails/display names).
  await writeFile(filePath, JSON.stringify(dump, null, 2), { mode: 0o600 });

  console.log("\nDocument counts (collection path -> docs):");
  Object.entries(dump.counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .forEach(([p, n]) => console.log(`  ${p}: ${n}`));
  console.log(`\nBackup complete: ${filePath}`);
}

main().catch((error) => {
  console.error("Backup failed:", error);
  process.exit(1);
});
