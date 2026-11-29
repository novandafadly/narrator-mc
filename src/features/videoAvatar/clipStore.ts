import { clipKey } from "./videoPlan";

/**
 * Pre-rendered clips kept in the browser (IndexedDB), grouped by the server's clip profile
 * (photo + voice + video settings). They survive a page reload and still play when the
 * GPU server is down. Every call fails soft: without IndexedDB nothing is stored.
 */
const DB_NAME = "nara-video-clips";
const STORE = "clips";
const PROFILE_KEY = "nara_video_clip_profile";

type StoredClip = { profile: string; key: string; blob: Blob; savedAt: number };

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: ["profile", "key"] });
          store.createIndex("profile", "profile");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

/** Loads every clip saved for `profile` and deletes clips of other profiles. */
export async function loadProfileClips(profile: string): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>();
  const db = await openDb();
  if (!db) return out;
  try {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const cursorReq = store.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      const value = cursor.value as StoredClip;
      if (value.profile === profile) out.set(value.key, value.blob);
      else cursor.delete();
      cursor.continue();
    };
    await done(tx);
  } catch (err) {
    console.warn("Clip store load failed:", err);
  } finally {
    db.close();
  }
  return out;
}

export async function saveClip(
  profile: string,
  text: string,
  emotion: string | undefined,
  blob: Blob,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    const record: StoredClip = { profile, key: clipKey(text, emotion), blob, savedAt: Date.now() };
    tx.objectStore(STORE).put(record);
    await done(tx);
  } catch (err) {
    console.warn("Clip store save failed:", err);
  } finally {
    db.close();
  }
}

export function getLastProfile(): string {
  try {
    return window.localStorage.getItem(PROFILE_KEY) || "";
  } catch {
    return "";
  }
}

export function setLastProfile(profile: string): void {
  try {
    window.localStorage.setItem(PROFILE_KEY, profile);
  } catch {
    // storage unavailable
  }
}
