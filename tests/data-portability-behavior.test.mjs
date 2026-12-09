import assert from 'node:assert/strict';
import test from 'node:test';

import { ref } from 'vue';

import { registerDataPortabilityFeature } from '../app/scripts/features/data-portability.js';
import { registerHistoryFeature } from '../app/scripts/features/history.js';
import { getPartAllocation, getWorkLogs, linkWorkPart } from '../app/scripts/utils/workflow-ledger.js';
import { migrateWorkflowContent, serializeWorkflowContent } from '../app/scripts/utils/workflow-migration.js';
import { readWorkspaceSnapshot } from '../app/scripts/utils/workspace-snapshot.js';

function createPortability(overrides = {}) {
  const calls = { cancel: 0, history: 0 };
  const refs = {
    itemPool: ref([]),
    scheduledTasks: ref([]),
    currentSessionId: ref('S1'),
  };
  const settings = {
    sessions: [{ id: 'S1', name: 'Main' }],
    ...(overrides.settings || {}),
  };
  const actions = {
    openInputModal: () => {},
    openAlertModal: () => {},
    pushHistory: () => { calls.history += 1; },
    cancelPendingTrackSave: () => { calls.cancel += 1; },
    ...(overrides.actions || {}),
  };
  const feature = registerDataPortabilityFeature({
    refs,
    services: { storageService: overrides.storage || {getItem:()=>null, setItem:()=>{}} },
    state: { settings },
    utils: { parseTime: () => 0, getNameById: () => '' },
    actions,
    ioState: { showImportModal: ref(false) },
  });
  return { feature, refs, settings, calls };
}

test('undo and redo a restore replace the settings and restore the active session in both directions', () => {
  let history;
  const sessions = [{ id: 'S1' }, { id: 'S2' }];
  const h = createPortability({
    settings: { sessions, oldOnly: 'local' },
    actions: {
      pushHistory: () => history.pushHistory(),
      readFileAsText: (_file, _encoding, callback) => callback({ target: { result: JSON.stringify({
        pool: [{ id: 'NEW', sessionId: 'S2' }], tasks: [{ scheduleId: 'NEW-BOOKING', sessionId: 'S2' }],
        settings: { sessions, lastSessionId: 'S2', newOnly: 'imported' },
      }) } }),
    },
  });
  h.refs.itemPool.value = [{ id: 'OLD', sessionId: 'S1' }];
  h.refs.scheduledTasks.value = [{ scheduleId: 'OLD-BOOKING', sessionId: 'S1' }];
  history = registerHistoryFeature({
    refs: { ...h.refs, history: ref([]), historyIndex: ref(-1), showTrackList: ref(false) },
    state: { settings: h.settings }, actions: {},
  });

  h.feature.handleJSONFile({ target: { files: [{ name: 'test.json' }], value: '' } });
  for (const action of ['undo', 'redo', 'undo', 'redo']) {
    history[action]();
    const restored = action === 'redo';
    assert.equal(h.refs.currentSessionId.value, restored ? 'S2' : 'S1');
    assert.equal(h.refs.itemPool.value[0].id, restored ? 'NEW' : 'OLD');
    assert.equal(h.refs.scheduledTasks.value[0].scheduleId, restored ? 'NEW-BOOKING' : 'OLD-BOOKING');
    assert.equal(h.settings[restored ? 'newOnly' : 'oldOnly'], restored ? 'imported' : 'local');
    assert.equal(Object.hasOwn(h.settings, restored ? 'oldOnly' : 'newOnly'), false);
  }
});

test('ICS exports only the selected session and creates distinct stable UIDs for same-ID bookings', () => {
  let save, file;
  const alerts = [];
  const h = createPortability({
    settings: { sessions: [{ id: 'S1' }, { id: 'S2' }, { id: 'EMPTY' }] },
    actions: {
      openInputModal: (_title, _name, _hint, callback) => { save = callback; },
      downloadTextFile: content => { file = content; },
      openAlertModal: title => alerts.push(title),
    },
  });
  h.refs.scheduledTasks.value = ['S1', 'S2'].map(sessionId => ({
    sessionId, scheduleId: 'shared-id', date: '2026-12-01', startTime: '10:00',
    isCalendarEvent: true, calendarTitle: `${sessionId} booking`,
  }));

  h.feature.exportToICS();
  h.refs.currentSessionId.value = 'S2';
  save('calendar');
  assert.match(file, /SUMMARY:S1 booking/);
  assert.doesNotMatch(file, /SUMMARY:S2 booking/);
  const uid1 = file.match(/^UID:(.+)$/m)[1];

  h.feature.exportToICS();
  save('calendar');
  assert.match(file, /SUMMARY:S2 booking/);
  assert.doesNotMatch(file, /SUMMARY:S1 booking/);
  const uid2 = file.match(/^UID:(.+)$/m)[1];
  assert.notEqual(uid1, uid2);
  h.refs.scheduledTasks.value[1].startTime = '11:00';
  h.feature.exportToICS();
  save('calendar');
  assert.equal(file.match(/^UID:(.+)$/m)[1], uid2);

  h.refs.currentSessionId.value = 'EMPTY';
  h.feature.exportToICS();
  assert.equal(alerts.length, 1);
});

test('JSON import cancels pending track-save before replacing the pool', () => {
  let readCallback;
  const { feature, refs, calls } = createPortability({
    actions: {
      readFileAsText: (_file, _encoding, onLoaded) => { readCallback = onLoaded; },
    },
  });

  feature.handleJSONFile({
    target: {
      files: [{ name: 'backup.json' }],
      value: '/fake/path',
    },
  });

  readCallback({
    target: { result: JSON.stringify({ pool: [{ id: 'IMPORTED' }], tasks: [], settings: {} }) },
  });

  assert.equal(calls.cancel, 1, 'import must cancel the pending write-back before replacing the pool');
  assert.equal(refs.itemPool.value[0].id, 'IMPORTED');
  assert.equal(calls.history, 2, 'import pushes history before and after the replacement');
});

test('incomplete or ambiguous JSON cannot replace the current workspace', () => {
  const alerts = [];
  const h = createPortability({ actions: {
    readFileAsText: (file, _encoding, read) => read({ target: { result: JSON.stringify(file.payload) } }),
    openAlertModal: (...args) => alerts.push(args), logError() {},
  } });
  const item = { id: 'ORIGINAL', sessionId: 'S1', musicianId: 'M' };
  const block = { scheduleId: 'REAL', sessionId: 'S1', musicianId: 'M', stage: 'rec', templateId: item.id };
  h.refs.itemPool.value = [item];
  h.refs.scheduledTasks.value = [block];
  const snapshot = serializeWorkflowContent(h.settings, [item], [block]);
  const foreignAllocation = structuredClone(snapshot);
  foreignAllocation.settings.workflow.allocations[0].sessionId = 'S_OTHER';
  const danglingAllocation = structuredClone(snapshot);
  danglingAllocation.tasks = [];
  const missingPart = structuredClone(snapshot);
  missingPart.settings.workflow.workParts.pop();
  const duplicate = { ...snapshot, pool: [...snapshot.pool, { ...snapshot.pool[0], musicianId: 'OTHER' }] };
  for (const [payload, message] of [
    [{ settings: h.settings }, /不完整/],
    [{ ...snapshot, tasks: undefined }, /不完整/],
    [duplicate, /重复编号/],
    [{ ...snapshot, tasks: [{ ...block, scheduleId: 17 }, { ...block, scheduleId: '17' }] }, /重复编号/],
    [foreignAllocation, /不同日程或阶段/],
    [danglingAllocation, /排期已不存在/],
    [missingPart, /缺少对应的工作分段/],
  ]) {
    h.feature.handleJSONFile({ target: { files: [{ name: 'backup.json', payload }], value: '' } });
    assert.equal(alerts.at(-1)[0], '导入失败');
    assert.match(alerts.at(-1)[1], message);
    assert.deepEqual(h.refs.itemPool.value, [item]);
    assert.deepEqual(h.refs.scheduledTasks.value, [block]);
    assert.equal(h.calls.history, 0);
  }
});

test('valid snapshots retain same-ID tasks in different sessions and recordings from a deleted booking', () => {
  const pool = ['S1', 'S2'].map(sessionId => ({ id: 'T', sessionId, musicianId: 'M',
    records: { musician: { recStart: '10:00', actualDuration: '00:10:00' } } }));
  const tasks = ['S1', 'S2'].map(sessionId => ({ scheduleId: 'B', sessionId, stage: 'rec', templateId: 'T' }));
  const migrated = migrateWorkflowContent({ pool, tasks });
  linkWorkPart(migrated.settings, migrated.pool[1], 'rec', null);
  const restored = readWorkspaceSnapshot(serializeWorkflowContent(migrated.settings, migrated.pool, [migrated.tasks[0]]));
  assert.deepEqual(restored.pool.map(item => item.sessionId), ['S1', 'S2']);
  assert.equal(getPartAllocation(restored.settings, restored.pool[1], 'rec').scheduleId, null);
  assert.equal(getWorkLogs(restored.settings, restored.pool[1], 'rec')[0].scheduleId, 'B');
  assert.equal(getWorkLogs(restored.settings, restored.pool[1], 'rec')[0].actualDuration, '00:10:00');
});


test('JSON import aborts before mutation when backup cannot be saved', () => {
 let readCallback; const alerts=[];
 const {feature,refs,calls}=createPortability({storage:{getItem:()=>null,setItem:()=>{throw Error('quota');}},actions:{readFileAsText:(_f,_e,cb)=>{readCallback=cb;},openAlertModal:(...args)=>alerts.push(args),logError:()=>{}}});
 refs.itemPool.value=[{id:'original'}];
 feature.handleJSONFile({target:{files:[{name:'b.json'}],value:''}});
 readCallback({target:{result:JSON.stringify({pool:[{id:'incoming'}],tasks:[]})}});
 assert.equal(refs.itemPool.value[0].id,'original'); assert.equal(calls.history,0);
 assert.ok(alerts[0][1].includes('quota'));
});
test('JSON import/export preserves extension fields and stage assignment',()=>{
 let readCallback;let exported;
 const {feature}=createPortability({actions:{readFileAsText:(_f,_e,cb)=>{readCallback=cb;},openInputModal:(_title,_name,_hint,cb)=>cb('backup.json'),downloadTextFile:text=>{exported=JSON.parse(text);}}});
 feature.handleJSONFile({target:{files:[{name:'b.json'}],value:''}});
 readCallback({target:{result:JSON.stringify({customExtension:{important:true},pool:[{id:'t',editorId:'e'}],tasks:[{scheduleId:1,stage:'edit',musicianId:'m',editorId:'e'}],settings:{musicians:[{id:'e',roles:['editor']}]}})}});
 feature.exportJSON();
 assert.equal(exported.schemaVersion,11);assert.deepEqual(exported.customExtension,{important:true});
 assert.equal(exported.tasks[0].stage,'edit');assert.equal(exported.tasks[0].editorId,'e');
 assert.deepEqual(exported.settings.musicians[0].roles,['editor']);
});

test('quota-full import downloads the previous state before restoring the source file', () => {
 let callback, backup;
 const {feature,refs}=createPortability({storage:{getItem:()=>null,setItem:()=>{throw new DOMException('full','QuotaExceededError');}},actions:{readFileAsText:(_f,_e,cb)=>{callback=cb;},downloadTextFile:text=>{backup=JSON.parse(text);}}});
 refs.scheduledTasks.value=[{scheduleId:'previous'}];
 feature.handleJSONFile({target:{files:[{name:'recovery.json'}],value:''}});
 callback({target:{result:JSON.stringify({pool:[{id:'restored'}],tasks:[{scheduleId:'recovered'}],settings:{}})}});
 assert.equal(backup.tasks[0].scheduleId,'previous');
 assert.equal(refs.scheduledTasks.value[0].scheduleId,'recovered');
});

test('rapidly selecting backups only restores the latest selection', () => {
  const callbacks = [];
  const { feature, refs, calls } = createPortability({
    actions: { readFileAsText: (_file, _encoding, callback) => callbacks.push(callback) },
  });
  const select = () => feature.handleJSONFile({ target: { files: [{ name: 'same.json' }], value: '' } });
  const finish = (i, id) => callbacks[i]({ target: { result: JSON.stringify({ pool: [{ id }], tasks: [] }) } });
  select();
  select();
  finish(1, 'LATEST');
  finish(0, 'STALE');
  assert.equal(refs.itemPool.value[0].id, 'LATEST');
  assert.equal(calls.history, 2);
});

test('backup stress keeps the active session, dated work logs and exact pre-restore snapshots', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-24T00:00:00Z') });
  const storage = new Map();
  const downloads = [];
  let read;
  let alerts = [];
  const h = createPortability({
    storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    actions: {
      readFileAsText: (_file, _encoding, cb) => { read = cb; },
      openInputModal: (_title, _name, _hint, cb) => cb('backup.json'),
      downloadTextFile: text => downloads.push(JSON.parse(text)),
      openAlertModal: title => alerts.push(title),
      logError() {},
    },
  });
  const load = (data) => {
    h.feature.handleJSONFile({ target: { files: [{ name: 'same.json' }], value: '' } });
    read({ target: { result: JSON.stringify(data) } });
  };
  for (let i = 1; i <= 60; i++) {
    const sessions = [{ id: 'S1' }, { id: 'S2' }];
    const pool = sessions.map(({ id: sessionId }) => ({
      id: 'shared-id', sessionId, name: `${sessionId}-${i}`, musicianId: 'M',
      records: { musician: { date: '2026-11-24', actualDuration: '00:10:00' } },
    }));
    const tasks = sessions.map(({ id: sessionId }) => ({
      scheduleId: 'shared-booking', sessionId, musicianId: 'M', stage: 'rec', templateId: 'shared-id', date: '2026-11-24',
    }));
    load({ pool, tasks, settings: { sessions, lastSessionId: 'S1' }, note: i });
    h.refs.currentSessionId.value = 'S2';
    h.feature.exportJSON();
    const backup = downloads.at(-1);
    assert.equal(backup.settings.lastSessionId, 'S2');
    load(backup);
    assert.equal(h.refs.currentSessionId.value, 'S2');
    assert.equal(backup.note, i);
    for (const item of h.refs.itemPool.value) {
      assert.equal(getPartAllocation(h.settings, item, 'rec').scheduleId, 'shared-booking');
      const [log] = getWorkLogs(h.settings, item, 'rec');
      assert.equal(log.date, '2026-11-24');
      assert.equal(log.name, `${item.sessionId}-${i}`);
    }
    if (i % 5 === 0) {
      const untouched = JSON.stringify(h.refs.itemPool.value);
      load({ ...backup, schemaVersion: 999 });
      assert.equal(alerts.at(-1), '导入失败');
      assert.equal(JSON.stringify(h.refs.itemPool.value), untouched);
    }
  }
  const prior = [...storage.entries()].filter(([key]) => key.endsWith('%3Aprevious'));
  assert.equal(prior.length, 120);
  assert.ok(prior.some(([, data]) => JSON.parse(data).pool?.[0]?.name === 'S1-59'));
});
