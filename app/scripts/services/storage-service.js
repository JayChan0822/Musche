import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate';

const PACKED_WORKSPACE_FORMAT = 'musche-workspace-zlib-v1';
const MIN_COMPACT_LENGTH = 128 * 1024;
const isWorkspaceRecord = key => /^musche_(?:cloud_cache_v\d+$|workflow_(?:pending_v11|unsynced(?:_v11)?|recovery):)/.test(key);

function compactWorkspaceJSON(json) {
  try {
    const payload = btoa(strFromU8(zlibSync(strToU8(json), { level: 3 }), true));
    const packed = JSON.stringify({ format: PACKED_WORKSPACE_FORMAT, payload });
    if (packed.length < json.length) return packed;
  } catch {
    // Keep accepting plain snapshots when the codec is unavailable.
  }
  return json;
}

export function createStorageService(
  storage = globalThis.window?.localStorage,
  { compactWorkspace = Boolean(globalThis.window?.__TAURI_INTERNALS__) } = {},
) {
  if (
    typeof storage?.getItem !== 'function'
    || typeof storage?.setItem !== 'function'
    || typeof storage?.removeItem !== 'function'
  ) {
    throw new TypeError('createStorageService requires a storage backend with getItem, setItem, and removeItem');
  }

  return {
    getItem(key) {
      return storage.getItem(key);
    },
    setItem(key, value) {
      storage.setItem(key, value);
    },
    removeItem(key) {
      storage.removeItem(key);
    },
    listKeys(prefix) {
      const keys = [];
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      return keys;
    },
    loadData(key) {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!isWorkspaceRecord(key) || data?.format !== PACKED_WORKSPACE_FORMAT) return data;
      const bytes = strToU8(atob(data.payload), true);
      return JSON.parse(strFromU8(unzlibSync(bytes)));
    },
    saveData(key, value) {
      const json = JSON.stringify(value);
      if (compactWorkspace && json?.length >= MIN_COMPACT_LENGTH && isWorkspaceRecord(key)) {
        storage.setItem(key, compactWorkspaceJSON(json));
        return;
      }
      storage.setItem(key, json);
    },
  };
}
