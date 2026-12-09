import assert from 'node:assert/strict';
import test from 'node:test';
import { reactive, ref } from 'vue';
import { registerQuickAddFeature } from '../app/scripts/features/quick-add.js';

function createTaskForm(items = []) {
  const itemPool = ref(items);
  const currentSessionId = ref('S_DEFAULT');
  const showMobileTaskInput = ref(true);
  const newItem = reactive({ projectId: 'P', instrumentId: 'I', musicianId: 'A', musicDuration: '01:00' });
  const alerts = [];
  let historyCount = 0;
  let nextId = 0;
  const feature = registerQuickAddFeature({
    refs: { itemPool, currentSessionId, showMobileTaskInput },
    state: { settings: {}, newItem },
    utils: {
      getDefaultRatio: () => 20,
      getNameById: () => 'Violin',
      generateUniqueId: () => `NEW-${++nextId}`,
      calculateEstTime: () => '00:20:00',
      ensureItemRecords: item => item,
    },
    actions: {
      pushHistory: () => { historyCount++; },
      openAlertModal: (...args) => alerts.push(args),
    },
  });
  return { feature, itemPool, currentSessionId, showMobileTaskInput, newItem, alerts, historyCount: () => historyCount };
}

test('creating a task checks project, instrument and performer even if the name, duration or editor differs', () => {
  const h = createTaskForm([{
    id: 'EXISTING', projectId: 'P', instrumentId: 'I', musicianId: 'A',
    name: 'Custom title', musicDuration: '02:00', editorId: 'E1',
  }]);
  h.newItem.editorId = 'E2';
  h.newItem._autoSuggestedName = 'New MIDI name';
  assert.equal(h.feature.hasExistingQuickAddTask.value, true);
  h.feature.addItemToPool();
  assert.equal(h.alerts[0][0], '已创建任务');
  assert.equal(h.itemPool.value.length, 1);
  assert.equal(h.historyCount(), 0);
  assert.equal(h.showMobileTaskInput.value, true);

  h.newItem.musicianId = 'B';
  assert.equal(h.feature.hasExistingQuickAddTask.value, false);
  h.feature.addItemToPool();
  assert.deepEqual(h.itemPool.value.map(item => item.musicianId), ['A', 'B']);
  assert.equal(h.historyCount(), 1);
  assert.equal(h.feature.hasExistingQuickAddTask.value, true);
});

test('the same task combination can be created in a different planning session', () => {
  const h = createTaskForm([{ sessionId: 'S_OTHER', projectId: 'P', instrumentId: 'I', musicianId: 'A' }]);
  assert.equal(h.feature.hasExistingQuickAddTask.value, false);
  h.currentSessionId.value = 'S_OTHER';
  assert.equal(h.feature.hasExistingQuickAddTask.value, true);
  h.currentSessionId.value = 'S_DEFAULT';
  h.feature.addItemToPool();
  assert.equal(h.itemPool.value.at(-1).sessionId, 'S_DEFAULT');
});

test('unassigned drafts can still be created for later assignment', () => {
  const h = createTaskForm([{ projectId: 'P', instrumentId: 'I', musicianId: '' }]);
  h.newItem.musicianId = '';
  assert.equal(h.feature.hasExistingQuickAddTask.value, false);
  h.feature.addItemToPool();
  assert.equal(h.itemPool.value.length, 2);
});

test('creating a task retains the MIDI reference when the suggested display name needs a suffix', () => {
  const h = createTaskForm([{ projectId: 'P', instrumentId: 'I', musicianId: 'B', name: 'Violin 1' }]);
  h.newItem._autoSuggestedName = 'Violin 1';
  const source = { projectId: 'P', instrumentId: 'I', partName: 'Violin 1' };
  h.newItem._midiSource = source;
  h.feature.addItemToPool();
  assert.equal(h.itemPool.value.at(-1).name, 'Violin 1 2');
  assert.deepEqual(h.itemPool.value.at(-1).midiSource, source);
  assert.equal(h.itemPool.value.at(-1).partName, 'Violin 1');
  assert.equal(h.newItem._midiSource, null);
});

test('named MIDI and CSV parts share duplicate checks, including legacy names', () => {
  const h = createTaskForm([
    { projectId: 'P', instrumentId: 'I', musicianId: 'A', name: 'Violin 1' },
    { projectId: 'P', instrumentId: 'I', musicianId: 'A', name: 'Custom label', partName: 'Violin 2' },
  ]);
  const selectPart = partName => {
    h.newItem._autoSuggestedName = partName;
    h.newItem._midiSource = { projectId: 'P', instrumentId: 'I', partName };
  };
  for (const name of ['Violin 1', 'Violin 2']) {
    selectPart(name);
    assert.equal(h.feature.hasExistingQuickAddTask.value, true);
  }
  selectPart('Violin 3');
  assert.equal(h.feature.hasExistingQuickAddTask.value, false);
  h.feature.addItemToPool();
  assert.equal(h.itemPool.value.at(-1).partName, 'Violin 3');
  selectPart('Violin 3');
  assert.equal(h.feature.hasExistingQuickAddTask.value, true);
});

test('the ordinary task and a named part can be created in either order', () => {
  for (const parts of [['', 'Violin 2'], ['Violin 2', '']]) {
    const h = createTaskForm();
    const select = partName => {
      h.newItem._autoSuggestedName = partName;
      h.newItem._midiSource = partName ? { projectId: 'P', instrumentId: 'I', partName } : null;
    };
    for (const partName of parts) {
      select(partName);
      assert.equal(h.feature.hasExistingQuickAddTask.value, false);
      h.feature.addItemToPool();
    }
    assert.deepEqual(h.itemPool.value.map(item => item.partName), parts);
    for (const partName of ['', 'Ｖｉｏｌｉｎ ２']) {
      select(partName);
      assert.equal(h.feature.hasExistingQuickAddTask.value, true);
    }
    h.newItem.musicianId = 'B';
    assert.equal(h.feature.hasExistingQuickAddTask.value, false);
  }
});
