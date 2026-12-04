/**
 * Autosave and crash recovery, in IndexedDB.
 *
 * Two things are kept: the last full project file and the engine journal since the checkpoint
 * that project was written at. The pair is always written in one transaction, because a project
 * from one moment with a journal from another is worse than no save at all: replaying steps the
 * project already contains would draw them twice.
 *
 * The journal is written after every step, so a forced reload loses at most the step that was in
 * progress. The full project is written every thirty seconds (and once at start), so the journal
 * stays short and recovery is quick.
 */

const DB_NAME = "pegbar-studio";
const DB_VERSION = 1;
const STORE = "session";
const PROJECT = "project";
const JOURNAL = "journal";
const SAVED_AT = "savedAt";

export interface SavedSession {
  /** The project file as it stood at the last checkpoint. */
  project: Uint8Array;
  /** Engine journal entries recorded after that checkpoint, oldest first. */
  journal: unknown[];
}

export function storageAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  const { promise, resolve, reject } = Promise.withResolvers<IDBDatabase>();
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("the autosave database did not open"));
  request.onblocked = () => reject(new Error("the autosave database is blocked by another tab"));
  return promise;
}

let connection: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!connection) {
    connection = openDb().catch((error: unknown) => {
      connection = null;
      throw error;
    });
  }
  return connection;
}

/** Read the project and the journal together, so they cannot come from different saves. */
export function readSession(): Promise<SavedSession | null> {
  if (!storageAvailable()) return Promise.resolve(null);
  const { promise, resolve, reject } = Promise.withResolvers<SavedSession | null>();
  void db().then(
    (database) => {
      const transaction = database.transaction(STORE, "readonly");
      const store = transaction.objectStore(STORE);
      const project = store.get(PROJECT);
      const journal = store.get(JOURNAL);
      transaction.oncomplete = () => {
        const bytes = project.result;
        if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
          resolve(null);
          return;
        }
        resolve({
          project: bytes,
          journal: Array.isArray(journal.result) ? (journal.result as unknown[]) : [],
        });
      };
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("the autosave could not be read"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("the autosave read was aborted"));
    },
    reject,
  );
  return promise;
}

/**
 * Write the project, the journal and the time in one transaction. A project of `undefined`
 * leaves the stored project alone (the journal-only write after an ordinary step); `null`
 * removes it.
 */
export function writeSession(
  project: Uint8Array | null | undefined,
  journal: unknown[],
): Promise<void> {
  if (!storageAvailable()) return Promise.resolve();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  void db().then(
    (database) => {
      const transaction = database.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      if (project === null) store.delete(PROJECT);
      else if (project !== undefined) store.put(project, PROJECT);
      store.put(journal, JOURNAL);
      store.put(Date.now(), SAVED_AT);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("the autosave could not be written"));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("the autosave write was aborted"));
    },
    reject,
  );
  return promise;
}

export type AutoState = "idle" | "writing" | "saved" | "error";

/**
 * One writer, one queue. Writes land in the order they were asked for, so a journal-only write
 * queued before a full save never overwrites the full save, and the last write in a busy stroke
 * is the one that stays.
 */
export class SessionWriter {
  private tail: Promise<void> = Promise.resolve();
  private busy = 0;
  state: AutoState = "idle";
  savedAt: number | null = null;

  constructor(
    private readonly write: (
      project: Uint8Array | null | undefined,
      journal: unknown[],
    ) => Promise<void>,
    private readonly onChange?: (state: AutoState, savedAt: number | null) => void,
  ) {}

  private publish(state: AutoState): void {
    this.state = state;
    this.onChange?.(state, this.savedAt);
  }

  /** Queue a write. The returned promise rejects if this write failed; the queue carries on. */
  enqueue(project: Uint8Array | null | undefined, journal: unknown[]): Promise<void> {
    this.busy += 1;
    this.publish("writing");
    const run = this.tail
      .catch(() => undefined)
      .then(() => this.write(project, journal));
    const settled = run.then(
      () => {
        this.busy -= 1;
        this.savedAt = Date.now();
        if (this.busy === 0) this.publish("saved");
      },
      (error: unknown) => {
        this.busy -= 1;
        this.publish("error");
        throw error;
      },
    );
    this.tail = settled.catch(() => undefined);
    return settled;
  }
}
