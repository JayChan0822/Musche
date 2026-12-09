import assert from 'node:assert/strict';
import test from 'node:test';

import { registerTaskEditorFeature } from '../app/scripts/features/task-editor.js';
import { registerScheduleDeletionFeature } from '../app/scripts/features/schedule-deletion.js';

function createEditorHarness({ scheduleId = 501, templateId = 'POOL_1' } = {}) {
  const scheduledTask = {
    scheduleId,
    templateId,
    musicianId: 'M1',
    projectId: 'P1',
    instrumentId: 'I1',
  };
  const refs = {
    itemPool: { value: templateId ? [{ id: templateId, musicianId: 'M1', records: { musician: { recStart: '10:00' } } }] : [] },
    scheduledTasks: { value: [scheduledTask] },
    editingItem: { value: {} },
    editingSource: { value: '' },
    showEditor: { value: false },
    sidebarTab: { value: 'musician' },
    trackListData: { value: { viewType: 'musician' } },
  };
  let historyCount = 0;
  const state = { settings: {} };
  const { removeBooking } = registerScheduleDeletionFeature({ refs, state, actions: { pushHistory: () => { historyCount += 1; } } });

  const feature = registerTaskEditorFeature({
    refs,
    state,
    split: {
      ensureItemSplitViews: () => {},
      normalizeSplitViewType: (viewType) => viewType || 'musician',
      getSplitViewState: () => ({ splitFromId: null }),
      setItemSplitState: () => {},
      syncLegacySplitFields: () => {},
      rebalanceSplitFamilyDuration: () => ({ ok: true }),
      syncFamilyLegacyFields: () => {},
      syncFamilySharedIdentity: () => {},
      syncFamilyOrchestration: () => {},
      syncFamilyTotalDuration: () => {},
      syncScheduledDurationsFromFamily: () => {},
    },
    utils: {
      calculateEstTime: () => '01:00:00',
      getDefaultRatio: () => 20,
    },
    actions: {
      checkCanDeleteSplit: () => true,
      restoreSplitTime: () => true,
      removeBooking,
      cleanupEmptySchedules: () => {},
      openAlertModal: () => {},
      autoUpdateEfficiency: () => {},
      pushHistory: () => { historyCount += 1; },
    },
  });

  return {
    feature,
    refs,
    scheduledTask,
    get historyCount() { return historyCount; },
  };
}

test('deleting a scheduled edit item keeps the execution history', async () => {
  const harness = createEditorHarness({ scheduleId: 501, templateId: 'POOL_1' });

  harness.feature.openEditModal(harness.scheduledTask, 'schedule');
  await harness.feature.deleteEditingItem();

  assert.equal(harness.refs.itemPool.value[0].records.musician.recStart, '10:00');
  assert.deepEqual(harness.refs.scheduledTasks.value, []);
  assert.equal(harness.refs.showEditor.value, false);
  assert.equal(harness.historyCount, 1);
});

test('deleting an imported schedule id keeps the execution history', async () => {
  const harness = createEditorHarness({ scheduleId: 'SCHED_IMPORTED', templateId: 'POOL_IMPORTED' });

  harness.feature.openEditModal(harness.scheduledTask, 'schedule');
  await harness.feature.deleteEditingItem();

  assert.equal(harness.refs.itemPool.value[0].records.musician.recStart, '10:00');
  assert.deepEqual(harness.refs.scheduledTasks.value, []);
  assert.equal(harness.refs.showEditor.value, false);
  assert.equal(harness.historyCount, 1);
});
