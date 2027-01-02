// The chats with the AI as a page of the app keeps them on the device, for the checks:
// a script for the page that answers with every list, by its key.
export const CHATS = `new Promise((resolve, reject) => {
  const open = indexedDB.open("pkm-ai-chats", 1);
  open.onupgradeneeded = () => { open.transaction.abort(); resolve({}); };
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction("texts"), keys = tx.objectStore("texts").getAllKeys(), texts = tx.objectStore("texts").getAll();
    tx.oncomplete = () => { open.result.close(); resolve(Object.fromEntries(keys.result.map((key, index) => [key, texts.result[index]]))); };
  };
})`;
