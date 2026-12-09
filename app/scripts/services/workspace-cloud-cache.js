const cacheKeys = ['musche_cloud_cache_v11', 'musche_cloud_cache_v10', 'musche_cloud_cache_v1'];
const [currentKey] = cacheKeys;

function profile(account) {
  if (!account?.id) return null;
  return { id: account.id, email: account.email || '', user_metadata: account.user_metadata || {} };
}

export function createWorkspaceCloudCache(storage) {
  function load() {
    for (const key of cacheKeys) {
      const entry = storage.loadData?.(key);
      if (entry) return entry;
    }
    return null;
  }

  function clear() {
    try {
      for (const key of cacheKeys) storage.removeItem?.(key);
    } catch (error) {
      console.warn('Cloud cache cleanup failed:', error);
    }
  }

  function save(account, version, snapshot, lastCloudSyncAt) {
    const user = profile(account);
    if (!user || typeof storage.saveData !== 'function') return false;
    try {
      const cached = storage.loadData?.(currentKey);
      // Other tabs can have confirmed a newer revision while this read was in flight.
      if (cached?.user?.id === user.id && cached.version > version) return true;
      storage.saveData(currentKey, { user, version, content: snapshot(), lastCloudSyncAt });
      return true;
    } catch (error) {
      console.warn('Cloud cache save failed:', error);
      return false;
    }
  }

  function updateProfile(account) {
    try {
      const cached = storage.loadData?.(currentKey);
      if (cached?.user?.id && cached.user.id === account?.id) {
        storage.saveData(currentKey, { ...cached, user: profile(account) });
      }
    } catch (error) {
      console.warn('Cached profile update failed:', error);
    }
  }

  return { load, clear, save, updateProfile };
}
