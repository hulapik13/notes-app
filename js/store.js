// Локальное хранилище (IndexedDB). Заметки лежат здесь в открытом виде —
// это осознанно: шифрование защищает данные в облаке и на чужих серверах,
// а не от того, кто уже разблокировал твой телефон. Локальную базу защищает
// блокировка экрана и песочница приложения.
//
// Поля заметки:
//   id           — uuid, не меняется никогда
//   title, body  — содержимое
//   created/updated — миллисекунды epoch
//   deleted, deletedAt — надгробие; нужно, чтобы удаление доехало до других устройств
//   dirty        — есть локальные изменения, не отправленные в облако
//   remoteSha    — sha файла в GitHub на момент последней синхронизации
//   syncedUpdated — значение updated на момент последней успешной синхронизации

const DB_NAME = 'cryptonotes';
const DB_VERSION = 1;

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('notes')) {
        const s = db.createObjectStore('notes', { keyPath: 'id' });
        s.createIndex('updated', 'updated');
      }
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        t.oncomplete = () => resolve(req && req.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

export const kv = {
  get: (k) => tx('kv', 'readonly', (s) => s.get(k)),
  set: (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k)),
  del: (k) => tx('kv', 'readwrite', (s) => s.delete(k)),
};

export const notes = {
  all: () => tx('notes', 'readonly', (s) => s.getAll()),
  get: (id) => tx('notes', 'readonly', (s) => s.get(id)),
  put: (note) => tx('notes', 'readwrite', (s) => s.put(note)),
  purge: (id) => tx('notes', 'readwrite', (s) => s.delete(id)),
  putMany: (list) =>
    tx('notes', 'readwrite', (s) => {
      list.forEach((n) => s.put(n));
      return null;
    }),
};

// Живые (не удалённые) заметки, свежие сверху.
export async function liveNotes() {
  const all = await notes.all();
  return all.filter((n) => !n.deleted).sort((a, b) => b.updated - a.updated);
}

export function newNote(fields = {}) {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    title: '',
    body: '',
    created: now,
    updated: now,
    deleted: false,
    deletedAt: null,
    dirty: true,
    remoteSha: null,
    syncedUpdated: 0,
    ...fields,
  };
}

// Полная очистка — при «выйти и забыть всё на этом устройстве».
export async function wipeLocal() {
  const db = await openDB();
  await new Promise((resolve, reject) => {
    const t = db.transaction(['notes', 'kv'], 'readwrite');
    t.objectStore('notes').clear();
    t.objectStore('kv').clear();
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}
