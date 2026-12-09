// Finished files, kept in IndexedDB so the service worker and the offscreen
// page (which turns them into blob: URLs) can share them.

const DB_NAME = 'scribd-downloader';
const STORE = 'blobs';
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    });
  }
  return opening;
}

async function run(mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE, mode);
    const request = action(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const putBlob = (key, blob) => run('readwrite', (store) => store.put(blob, key));
export const getBlob = (key) => run('readonly', (store) => store.get(key));
export const deleteBlob = (key) => run('readwrite', (store) => store.delete(key));
export const clearBlobs = () => run('readwrite', (store) => store.clear());
