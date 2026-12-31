// Хранилище сессии в IndexedDB: текущая модель и оригинал лежат под
// разными ключами, чтобы при каждом редактировании не перезаписывать
// тяжёлый оригинал.

export const SESSION_DB_NAME = 'scan-studio-session';
const SESSION_STORE = 'session';
const CURRENT_KEY = 'current';
const ORIGINAL_KEY = 'original';

let dbPromise = null;

export function openSessionDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен'));
      return;
    }
    const req = indexedDB.open(SESSION_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSION_STORE)) {
        db.createObjectStore(SESSION_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB: ошибка открытия'));
    req.onblocked = () => reject(new Error('IndexedDB заблокирован'));
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, 'readonly');
    const req = tx.objectStore(SESSION_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB: ошибка чтения'));
  });
}

function idbPut(db, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, 'readwrite');
    tx.objectStore(SESSION_STORE).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB: ошибка записи'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB: запись отменена'));
  });
}

function idbDelete(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SESSION_STORE, 'readwrite');
    tx.objectStore(SESSION_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB: ошибка удаления'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB: удаление отменено'));
  });
}

/** Записывает текущую модель, метаданные, камеру и настройки. */
export async function writeSessionCurrent(payload) {
  const db = await openSessionDb();
  await idbPut(db, {
    key: CURRENT_KEY,
    version: 1,
    savedAt: Date.now(),
    ...payload,
  });
}

/** Записывает оригинал модели (вызывается один раз на загруженный файл). */
export async function writeSessionOriginal(serialized) {
  const db = await openSessionDb();
  await idbPut(db, {
    key: ORIGINAL_KEY,
    version: 1,
    savedAt: Date.now(),
    geometry: serialized,
  });
}

/**
 * Читает сессию. Поддерживает старый формат, где оригинал лежал внутри
 * записи current.
 */
export async function readSession() {
  const db = await openSessionDb();
  const record = await idbGet(db, CURRENT_KEY);
  if (!record || !record.current) return null;
  const originalRecord = await idbGet(db, ORIGINAL_KEY);
  const original = (originalRecord && originalRecord.geometry) || record.original || null;
  return {
    meta: record.meta || {},
    prefs: record.prefs || {},
    camera: record.camera || null,
    current: record.current,
    original,
  };
}

export async function clearSession() {
  const db = await openSessionDb();
  await Promise.all([idbDelete(db, CURRENT_KEY), idbDelete(db, ORIGINAL_KEY)]);
}
