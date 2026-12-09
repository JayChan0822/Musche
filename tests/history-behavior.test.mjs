import assert from 'node:assert/strict';
import test from 'node:test';

import { registerHistoryFeature } from '../app/scripts/features/history.js';

const ref = (value) => ({ value });
const SNAP = (pool, tasks, settings = {}) => JSON.stringify({ pool, tasks, settings });

function createHistory(overrides = {}) {
  const calls = { cancel: 0 };
  const refs = {
    itemPool: ref([]),
    scheduledTasks: ref([]),
    history: ref([]),
    historyIndex: ref(-1),
    showTrackList: ref(false),
    trackListData: ref({ viewType: 'musician', schedules: [], items: [], taskRef: {} }),
    currentSessionId: ref('S1'),
    ...(overrides.refs || {}),
  };
  const state = { settings: {}, ...(overrides.state || {}) };
  const feature = registerHistoryFeature({
    refs,
    state,
    actions: {
      isItemVisibleForView: () => true,
      syncItemsForView: (items) => items,
      reopenTrackListForTask: () => {},
      cancelPendingTrackSave: () => { calls.cancel += 1; },
      ...(overrides.actions || {}),
    },
  });
  return { feature, refs, state, calls };
}

test('pushHistory dedupes an identical snapshot without touching the redo branch', () => {
  const { feature, refs } = createHistory();
  const pool = [{ id: 'A' }];
  const tasks = [{ scheduleId: 1 }];

  refs.itemPool.value = pool;
  refs.scheduledTasks.value = tasks;
  feature.pushHistory();
  feature.pushHistory();
  assert.equal(refs.history.value.length, 1, 'identical snapshots should dedupe into a single entry');
  assert.equal(refs.historyIndex.value, 0);

  refs.itemPool.value = [{ id: 'B' }];
  feature.pushHistory();
  assert.equal(refs.history.value.length, 2);
  assert.equal(refs.historyIndex.value, 1);

  // undo 回到 A，redo 分支存在（B）
  feature.undo();
  assert.equal(refs.historyIndex.value, 0);
  assert.equal(refs.itemPool.value[0].id, 'A');

  // no-op push（快照与当前索引相同）必须不砍 redo 分支
  feature.pushHistory();
  assert.equal(refs.history.value.length, 2, 'no-op push must not truncate the redo branch');
  assert.equal(refs.historyIndex.value, 0, 'no-op push must not advance the index');

  feature.redo();
  assert.equal(refs.historyIndex.value, 1, 'redo must still reach the B snapshot');
  assert.equal(refs.itemPool.value[0].id, 'B', 'redo must restore B after a no-op push');
});

test('pushHistory truncates the redo branch on a real change after undo', () => {
  const { feature, refs } = createHistory();
  refs.itemPool.value = [{ id: 'A' }];
  feature.pushHistory();
  refs.itemPool.value = [{ id: 'B' }];
  feature.pushHistory();

  feature.undo();
  refs.itemPool.value = [{ id: 'C' }]; // 真实变更
  feature.pushHistory();
  assert.equal(refs.history.value.length, 2, 'real change after undo truncates redo');
  assert.equal(refs.historyIndex.value, 1);
  feature.redo();
  assert.equal(refs.itemPool.value[0].id, 'C', 'redo lands on the newest snapshot');
});

test('adjacent undo entries share unchanged rows and restore detached data', () => {
  const { feature, refs } = createHistory();
  refs.itemPool.value = [{ id: 'A', notes: 'original' }, { id: 'B' }];
  refs.scheduledTasks.value = [{ scheduleId: 1 }];
  feature.pushHistory();

  refs.itemPool.value[0].notes = 'updated';
  feature.pushHistory();
  const [before, after] = refs.history.value;
  assert.notEqual(before.pool[0], after.pool[0]);
  assert.equal(before.pool[1], after.pool[1]);
  assert.equal(before.tasks, after.tasks);
  assert.equal(before.settings, after.settings);

  feature.undo();
  assert.equal(refs.itemPool.value[0].notes, 'original');
  refs.itemPool.value[1].notes = 'live edit';
  assert.equal(before.pool[1].notes, undefined);
  feature.redo();
  assert.equal(refs.itemPool.value[0].notes, 'updated');
  assert.equal(refs.itemPool.value[1].notes, undefined);
});

test('undo and redo cancel any pending track-save debounce', () => {
  const { feature, calls } = createHistory();
  feature.undo();
  feature.undo(); // 栈已空，仍应调用 cancel（防 pending 写回打空撤销）
  assert.equal(calls.cancel, 2, 'undo must cancel pending write-back even at the stack bottom');

  feature.redo();
  feature.redo();
  assert.equal(calls.cancel, 4, 'redo must cancel pending write-back too');
});

test('undo fallback refreshes EDIT records by editor across projects',()=>{
 const {feature,refs}=createHistory({actions:{reopenTrackListForTask:undefined}});
 const schedule={scheduleId:'edit',sessionId:'S1',stage:'edit',editorId:'e',projectId:'p1'};
 refs.trackListData.value={viewType:'project',taskRef:schedule,items:[]}; refs.showTrackList.value=true;
 refs.scheduledTasks.value=[schedule];
 refs.itemPool.value=[{id:'a',editorId:'e',projectId:'p1',sessionId:'S1'},{id:'b',editorId:'e',projectId:'p2',sessionId:'S1'},{id:'c',editorId:'other',projectId:'p1',sessionId:'S1'}];
 feature.pushHistory();refs.itemPool.value=[];feature.pushHistory();feature.undo();
 assert.deepEqual(refs.trackListData.value.items.map(i=>i.id),['a','b']);
});
test('undo fallback preserves old project-owned EDIT aggregate',()=>{
 const {feature,refs}=createHistory({actions:{reopenTrackListForTask:undefined}});
 const schedule={scheduleId:'legacy',sessionId:'S1',projectId:'p1'};
 refs.scheduledTasks.value=[schedule];
 refs.trackListData.value={viewType:'project',taskRef:schedule,items:[]};refs.showTrackList.value=true;
 refs.itemPool.value=[{id:'a',projectId:'p1',sessionId:'S1'},{id:'b',projectId:'p2',sessionId:'S1'}];
 feature.pushHistory();refs.itemPool.value=[];feature.pushHistory();feature.undo();
 assert.deepEqual(refs.trackListData.value.items.map(i=>i.id),['a']);
});
