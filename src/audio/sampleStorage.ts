import { SoundFontBankRecord, SoundFontPatch } from "../types/audio";

const DB_NAME = "timbreforge_studio_db";
const STORE_NAME = "soundfont_bank";
const LEGACY_BANK_KEY = "active_bank_v1";
const LIBRARY_KEY = "banks_library_v2";

interface LegacyStoredBank {
  bankName: string;
  patches: SoundFontPatch[];
}

export interface StoredLibrary {
  activeBankId: string;
  banks: SoundFontBankRecord[];
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLibraryToDb(
  activeBankId: string,
  banks: SoundFontBankRecord[]
): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(
        { activeBankId, banks } satisfies StoredLibrary,
        LIBRARY_KEY
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser blocks IndexedDB in private mode
  }
}

export async function loadLibraryFromDb(): Promise<StoredLibrary | null> {
  try {
    const db = await openDb();
    return await new Promise<StoredLibrary | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(LIBRARY_KEY);
      req.onsuccess = () => {
        const lib = req.result as StoredLibrary | undefined;
        if (lib && Array.isArray(lib.banks) && lib.banks.length > 0) {
          resolve(lib);
          return;
        }
        const legacyReq = store.get(LEGACY_BANK_KEY);
        legacyReq.onsuccess = () => {
          const legacy = legacyReq.result as LegacyStoredBank | undefined;
          if (legacy) {
            const migratedId = "bank_default_1";
            resolve({
              activeBankId: migratedId,
              banks: [
                {
                  id: migratedId,
                  name: legacy.bankName || "TimbreForge_Custom_Bank",
                  createdAt: Date.now(),
                  patches: legacy.patches || [],
                },
              ],
            });
          } else {
            resolve(null);
          }
        };
        legacyReq.onerror = () => resolve(null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}
