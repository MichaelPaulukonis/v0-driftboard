import * as admin from "firebase-admin";
import { readFileSync } from "fs";
import path from "path";

// Shared by backup-all.ts, restore-all.ts and tests/integration/backup-restore.test.ts.
// Dump format: { projectId, backedUpAt, counts, collections: { [colId]: DocDump[] } }
// with Firestore-specific values tagged via __type so they survive JSON.

export interface DocDump {
  id: string;
  data: unknown;
  subcollections?: Record<string, DocDump[]>;
}

export interface DumpFile {
  projectId: string;
  backedUpAt: string;
  counts: Record<string, number>;
  collections: Record<string, DocDump[]>;
}

type Firestore = admin.firestore.Firestore;

export function serialize(value: unknown): unknown {
  if (value instanceof admin.firestore.Timestamp) {
    return {
      __type: "timestamp",
      seconds: value.seconds,
      nanoseconds: value.nanoseconds,
    };
  }
  if (value instanceof admin.firestore.GeoPoint) {
    return {
      __type: "geopoint",
      latitude: value.latitude,
      longitude: value.longitude,
    };
  }
  if (value instanceof admin.firestore.DocumentReference) {
    return { __type: "ref", path: value.path };
  }
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, serialize(v)]),
    );
  }
  return value;
}

// Refs are rebuilt against the target db, so a restore into another project/database points at itself.
export function deserialize(value: unknown, db: Firestore): unknown {
  if (Array.isArray(value)) return value.map((v) => deserialize(v, db));
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    switch (v.__type) {
      case "timestamp":
        return new admin.firestore.Timestamp(
          v.seconds as number,
          v.nanoseconds as number,
        );
      case "geopoint":
        return new admin.firestore.GeoPoint(
          v.latitude as number,
          v.longitude as number,
        );
      case "ref":
        return db.doc(v.path as string);
    }
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, deserialize(x, db)]),
    );
  }
  return value;
}

// Odd path segments are doc IDs; collapse them so subcollections aggregate (e.g. boards_current/{id}/history).
function countKey(colPath: string): string {
  return colPath
    .split("/")
    .map((seg, i) => (i % 2 === 1 ? "{id}" : seg))
    .join("/");
}

async function dumpCollection(
  col: admin.firestore.CollectionReference,
  counts: Record<string, number>,
): Promise<DocDump[]> {
  const snap = await col.get();
  const key = countKey(col.path);
  counts[key] = (counts[key] ?? 0) + snap.size;

  const docs: DocDump[] = [];
  for (const doc of snap.docs) {
    const entry: DocDump = { id: doc.id, data: serialize(doc.data()) };
    const subs = await doc.ref.listCollections();
    if (subs.length > 0) {
      entry.subcollections = {};
      for (const sub of subs) {
        entry.subcollections[sub.id] = await dumpCollection(sub, counts);
      }
    }
    docs.push(entry);
  }
  return docs;
}

// Note: docs that exist only as parents of subcollections ("missing" docs) are not
// returned by col.get(), so their subcollections are skipped. Driftboard never creates those.
export async function dumpDatabase(
  db: Firestore,
  projectId: string,
  log: (msg: string) => void = () => {},
): Promise<DumpFile> {
  const counts: Record<string, number> = {};
  const collections: Record<string, DocDump[]> = {};
  for (const col of await db.listCollections()) {
    log(`Dumping ${col.id}...`);
    collections[col.id] = await dumpCollection(col, counts);
  }
  return {
    projectId,
    backedUpAt: new Date().toISOString(),
    counts,
    collections,
  };
}

const BATCH_LIMIT = 500;

// Writes every doc with set() (full overwrite). Docs in the target that are NOT in the
// dump are left alone - restore into an empty database for an exact copy.
export async function restoreDatabase(
  db: Firestore,
  dump: Pick<DumpFile, "collections">,
  log: (msg: string) => void = () => {},
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  let batch = db.batch();
  let pending = 0;
  let written = 0;

  const flush = async () => {
    if (pending === 0) return;
    await batch.commit();
    written += pending;
    log(`  committed ${written} docs`);
    batch = db.batch();
    pending = 0;
  };

  const walk = async (colPath: string, docs: DocDump[]) => {
    const key = countKey(colPath);
    counts[key] = (counts[key] ?? 0) + docs.length;
    for (const doc of docs) {
      const ref = db.doc(`${colPath}/${doc.id}`);
      batch.set(ref, deserialize(doc.data, db) as admin.firestore.DocumentData);
      pending++;
      if (pending >= BATCH_LIMIT) await flush();
      for (const [subId, subDocs] of Object.entries(doc.subcollections ?? {})) {
        await walk(`${colPath}/${doc.id}/${subId}`, subDocs);
      }
    }
  };

  for (const [colId, docs] of Object.entries(dump.collections)) {
    log(`Restoring ${colId}...`);
    await walk(colId, docs);
  }
  await flush();
  return counts;
}

// Emulator when FIRESTORE_EMULATOR_HOST is set (no credentials needed), else the
// gitignored service account key (override path with SERVICE_ACCOUNT_KEY).
export function initAdminApp(projectOverride?: string): {
  app: admin.app.App;
  projectId: string;
  emulator: boolean;
} {
  const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  if (emulator) {
    const projectId =
      projectOverride ?? process.env.GCLOUD_PROJECT ?? "demo-driftboard";
    return {
      app: admin.initializeApp({ projectId }),
      projectId,
      emulator,
    };
  }
  const keyPath =
    process.env.SERVICE_ACCOUNT_KEY ??
    path.join(process.cwd(), "scripts", "serviceAccountKey.json");
  const key = JSON.parse(readFileSync(keyPath, "utf8")) as {
    project_id: string;
  };
  return {
    app: admin.initializeApp({
      credential: admin.credential.cert(key as admin.ServiceAccount),
      projectId: projectOverride ?? key.project_id,
    }),
    projectId: projectOverride ?? key.project_id,
    emulator,
  };
}
