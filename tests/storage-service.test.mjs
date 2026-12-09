import assert from 'node:assert/strict';
import test from 'node:test';
import { createStorageService } from '../app/scripts/services/storage-service.js';

function limitedStorage(quota) {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null,
    removeItem: key => records.delete(key),
    setItem(key, value) {
      const previous = records.get(key) || '';
      const currentSize = [...records.values()].reduce((size, entry) => size + entry.length, 0);
      if ((currentSize - previous.length + value.length) * 2 > quota) {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      }
      records.set(key, value);
    },
  };
}

test('desktop drafts and cache fit alongside existing plain recovery snapshots', () => {
  const storage = limitedStorage(5 * 1024 * 1024);
  const plain = createStorageService(storage, { compactWorkspace: false });
  const desktop = createStorageService(storage, { compactWorkspace: true });
  const legacyKey = 'musche_workflow_unsynced_v11:account';
  const archiveKey = 'musche_workflow_recovery:account:3';
  const pendingKey = 'musche_workflow_pending_v11:account:writer:0';
  const cacheKey = 'musche_cloud_cache_v11';
  const content = { tasks: [], pool: [], settings: { note: '录音交接 🎻 '.repeat(120_000) } };
  const previous = { version: 3, content };
  const latest = { version: 4, content: { ...content, settings: { ...content.settings, changed: '继续编辑' } } };
  plain.saveData(legacyKey, previous);
  plain.saveData(archiveKey, previous);
  assert.throws(() => plain.saveData(pendingKey, latest), { name: 'QuotaExceededError' });

  desktop.saveData(pendingKey, latest);
  desktop.saveData(cacheKey, { ...latest, user: { id: 'account' } });
  assert.deepEqual(desktop.loadData(pendingKey), latest);
  assert.deepEqual(plain.loadData(cacheKey), { ...latest, user: { id: 'account' } });
  assert.equal(storage.getItem(legacyKey), JSON.stringify(previous));
  assert.equal(storage.getItem(archiveKey), JSON.stringify(previous));
  assert.ok(storage.getItem(pendingKey).length < JSON.stringify(latest).length / 4);
});

test('desktop storage still reports real quota failures and writes small preferences as JSON', () => {
  const storage = limitedStorage(600);
  const desktop = createStorageService(storage, { compactWorkspace: true });
  desktop.saveData('musche_cloud_cache_v11', { version: 3 });
  assert.equal(storage.getItem('musche_cloud_cache_v11'), '{"version":3}');
  assert.throws(() => desktop.saveData('musche_workflow_pending_v11:account:writer:0', {
    content: { projectName: '长项目'.repeat(120_000) },
  }), { name: 'QuotaExceededError' });
  assert.deepEqual(desktop.loadData('musche_cloud_cache_v11'), { version: 3 });
});
