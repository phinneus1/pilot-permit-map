// Everything stays on this device, in IndexedDB. No account, no server.
const DB = "pilotpermit", STORE = "permits";
let dbp;
function db() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r && r.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
export const listPermits = async () => (await tx("readonly", s => s.getAll())).sort((a, b) => b.createdAt - a.createdAt);
export const getPermit = id => tx("readonly", s => s.get(id));
export const savePermit = p => tx("readwrite", s => s.put(p));
export const deletePermit = id => tx("readwrite", s => s.delete(id));
export async function askPersist() { try { await navigator.storage?.persist?.(); } catch {} }
