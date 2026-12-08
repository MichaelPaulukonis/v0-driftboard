import { initializeApp, getApps, getApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

const useEmulator = process.env.NEXT_PUBLIC_USE_EMULATOR === "true";

const firebaseConfig = {
  apiKey:
    process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
    (useEmulator ? "demo-api-key" : undefined),
  authDomain:
    process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
    (useEmulator ? "demo-driftboard.firebaseapp.com" : undefined),
  projectId:
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    (useEmulator ? "demo-driftboard" : undefined),
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

function getFirebaseInstances() {
  if (process.env.NODE_ENV === "test" && !useEmulator) {
    // Return mock instances for testing - the actual mocking is handled in vitest.setup.ts
    return {
      app: { name: "[DEFAULT]", options: {} },
      auth: {
        currentUser: null,
        onAuthStateChanged: () => () => {}, // Mock unsubscribe function
        signInWithEmailAndPassword: () => Promise.resolve({}),
        signOut: () => Promise.resolve(),
      },
      db: {
        collection: () => ({}),
        doc: () => ({}),
        get: () => Promise.resolve({ exists: true, data: () => ({}) }),
        addDoc: () => Promise.resolve({}),
        updateDoc: () => Promise.resolve(),
        deleteDoc: () => Promise.resolve(),
        query: () => ({}),
        where: () => ({}),
        orderBy: () => ({}),
        getDocs: () => Promise.resolve({ docs: [] }),
      } as any,
    };
  }

  if (
    process.env.NODE_ENV === "development" &&
    !useEmulator &&
    firebaseConfig.projectId === "v0-driftboard-clone" &&
    process.env.NEXT_PUBLIC_ALLOW_PROD_IN_DEV !== "true"
  ) {
    throw new Error(
      "Refusing to run next dev against prod Firebase project (v0-driftboard-clone). " +
        "Link .env.dev to .env.development.local, or use pnpm dev:prod / pnpm dev:emulator.",
    );
  }

  const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
  const auth = getAuth(app);
  const db = getFirestore(app);

  // Opt-in: run against local emulators (pnpm emulators) instead of the live project.
  if (process.env.NEXT_PUBLIC_USE_EMULATOR === "true") {
    try {
      connectAuthEmulator(auth, "http://127.0.0.1:9099", {
        disableWarnings: true,
      });
      connectFirestoreEmulator(db, "127.0.0.1", 8080);
    } catch {
      // Already connected (HMR re-evaluates this module).
    }
  }

  return { app, auth, db };
}

const { app, auth, db } = getFirebaseInstances();

export { app, auth, db };
