// Keeps the StateStore of this origin in IndexedDB, shared by its tabs and apps.
import { AuthError } from "./common.js";
import { StateStore } from "./state.js";

export const STATE_DB_NAME = "mistseed-auth";
const OBJECT_STORE = "state", KEY = "v1";

export interface AuthState {
  readonly store: StateStore;
  /** Joins what other tabs saved into `store` and saves the result. Cheap when nothing changed. */
  save(): Promise<void>;
  close(): void;
}

type Row = { rev: number; json: string };

function request<T>(run: () => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const r = run();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return request(() => {
    const r = factory.open(STATE_DB_NAME, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(OBJECT_STORE); };
    return r;
  });
}

/** Writes only if nobody saved since `rev` was read. */
function writeIf(db: IDBDatabase, rev: number, json: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OBJECT_STORE, "readwrite"), rows = tx.objectStore(OBJECT_STORE);
    let written = false;
    const read = rows.get(KEY) as IDBRequest<Row | undefined>;
    read.onsuccess = () => {
      if ((read.result?.rev ?? 0) !== rev) return;
      rows.put({ rev: rev + 1, json } satisfies Row, KEY);
      written = true;
    };
    tx.oncomplete = () => resolve(written);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

/**
 * Opens the state records saved on this origin. Throws AuthError: `store-unavailable` without IndexedDB, `store-damaged` when
 * what was saved cannot be read. Do not continue with an empty store then: revoked devices would be let in again.
 */
export async function openAuthState(factory?: IDBFactory): Promise<AuthState> {
  let db: IDBDatabase;
  try {
    db = await open(factory ?? globalThis.indexedDB);
  } catch { throw new AuthError("store-unavailable"); }
  db.onversionchange = () => db.close();
  const read = () => request(() => db.transaction(OBJECT_STORE).objectStore(OBJECT_STORE).get(KEY) as IDBRequest<Row | undefined>);
  async function parse(row: Row): Promise<StateStore> {
    try { return await StateStore.restore(JSON.parse(row.json)); } catch { throw new AuthError("store-damaged"); }
  }

  let row = await read();
  const store = row ? await parse(row) : new StateStore();
  let rev = row?.rev ?? 0, saved = row?.json ?? "";
  async function save(): Promise<void> {
    for (;;) {
      row = await read();
      if (row && row.rev !== rev) {
        store.absorb(await parse(row));
        rev = row.rev;
        saved = row.json;
      }
      const json = JSON.stringify(store.toJSON());
      if (json === saved) return;
      // A removed database starts again at 0; ours is then the only copy.
      if (await writeIf(db, row?.rev ?? 0, json)) { rev = (row?.rev ?? 0) + 1; saved = json; return; }
    }
  }
  let queue: Promise<void> = Promise.resolve();
  return {
    store,
    save: () => { const done = queue.then(save); queue = done.catch(() => undefined); return done; },
    close: () => db.close(),
  };
}
