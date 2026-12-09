import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick, reactive, ref, watch } from 'vue';
import { createTrackListRecords } from '../app/scripts/features/track-list-records.js';
import { appendWorkLog, ensureWorkflowLedger, getWorkLogs, hydrateWorkRecord, setActiveWorkLog } from '../app/scripts/utils/workflow-ledger.js';
import { registerHistoryFeature } from '../app/scripts/features/history.js';
import { registerDataAutosaveFeature } from '../app/scripts/features/data-autosave.js';
import { registerSessionFeature } from '../app/scripts/features/session.js';
import { formatSecs } from '../app/scripts/utils/format.js';

function harness(t, { historicalAssignee = 'M' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const itemPool = ref([{ id:'T', musicianId:'M', editorId:'E', musicDuration:'03:00', records:{musician:{recStart:'10:00',recEnd:'10:30',actualDuration:'00:30:00',assigneeId:'M'},project:{}} }]);
  const block = {scheduleId:'B',stage:'rec',musicianId:'M',date:'2026-09-28',startTime:'10:00',estDuration:'01:00:00'};
  const scheduledTasks=ref([block]);
  const settings=reactive({});
  ensureWorkflowLedger(settings,itemPool.value,scheduledTasks.value,{bootstrap:true});
  appendWorkLog(settings, itemPool.value[0], 'rec', {
    recStart: '', recEnd: '', actualDuration: '', assigneeId: historicalAssignee, date: '2026-09-28',
  });
  hydrateWorkRecord(settings, itemPool.value[0], 'rec');
  const trackListData=ref({items:itemPool.value,schedules:[block],taskRef:block,viewType:'musician'});
  const history=registerHistoryFeature({refs:{itemPool,scheduledTasks,trackListData,history:ref([]),historyIndex:ref(-1),showTrackList:ref(false)},state:{settings},actions:{}});
  history.pushHistory();
  const f=createTrackListRecords({settings,itemPool,scheduledTasks,trackListData,showTrackList:ref(true),formatSecs,getViewType:()=>trackListData.value.viewType,getTargetId:i=>i.musicianId,
    getNameById:()=> 'Player',pushHistory:history.pushHistory,autoUpdateEfficiency(){},openAlertModal(){},openInputModal(){}});
  return {f,settings,itemPool,scheduledTasks,trackListData,history,item:()=>itemPool.value[0]};
}

test('editing an existing rework record updates only that record and supports undo and redo', (t) => {
  const h=harness(t);
  assert.equal(getWorkLogs(h.settings,h.item(),'rec').length,2);
  assert.equal(h.item().records.musician.recStart,'');
  Object.assign(h.item().records.musician,{recStart:'11:00',recEnd:'11:15'});
  h.f.calcTrackDiff(h.item());
  const logs=getWorkLogs(h.settings,h.item(),'rec');
  assert.equal(logs[0].actualDuration,'00:30:00');
  assert.equal(logs[1].actualDuration,'00:15:00');
  assert.equal(logs[1].attemptNumber,2);
  assert.equal(h.scheduledTasks.value[0].estDuration,'01:00:00');
  assert.equal(getWorkLogs(h.settings,h.item(),'edit').length,0);
  h.history.undo();
  assert.equal(getWorkLogs(h.settings,h.item(),'rec')[1].actualDuration,'');
  h.history.redo();
  assert.equal(getWorkLogs(h.settings,h.item(),'rec')[1].actualDuration,'00:15:00');
});

test('recording and its schedule change survive an immediate session switch, undo and redo', async () => {
  const settings = reactive({ sessions: [{ id: 'S1' }, { id: 'S2' }], projects: [{ id: 'P', name: 'Original' }] });
  const currentSessionId = ref('S1');
  const itemPool = ref([{ id: 'T', projectId: 'P', sessionId: 'S1', musicianId: 'M' }]);
  const scheduledTasks = ref([{ scheduleId: 'B', sessionId: 'S1', stage: 'rec', musicianId: 'M', estDuration: '01:00:00' }]);
  const showTrackList = ref(false);
  const trackListData = ref({ viewType: 'musician', schedules: scheduledTasks.value });
  const refs = { currentSessionId, itemPool, scheduledTasks, trackListData, showTrackList, activeDropdown: ref(null), history: ref([]), historyIndex: ref(-1) };
  const state = { settings };
  ensureWorkflowLedger(settings, itemPool.value, scheduledTasks.value, { bootstrap: true });
  const history = registerHistoryFeature({ refs, state, actions: {} });
  const records = createTrackListRecords({ ...refs, settings, formatSecs, pushHistory: history.pushHistory,
    getViewType: () => 'musician', autoResizeScheduleByRecords: (skipHistory, draft) => {
      assert.equal(skipHistory, true);
      if (draft.pool[0].records.musician.recEnd) draft.tasks[0].estDuration = '00:30:00';
    } });
  const saved = [];
  const stop = registerDataAutosaveFeature({ refs, state, vue: { watch },
    services: { storageService: { saveData: (_key, snapshot) => saved.push(snapshot) } } }).mountDataAutosaveWatcher();
  try {
    history.pushHistory();
    settings.projects[0].name = 'Renamed';
    history.pushHistory();
    records.updateTrackTime(itemPool.value[0], 'recStart', '10:00');
    records.updateTrackTime(itemPool.value[0], 'recEnd', '10:30');
    assert.equal(refs.history.value.length, 4);
    await registerSessionFeature({ refs, state, utils: {}, actions: {} }).switchSession('S2');
    await nextTick();
    assert.equal(currentSessionId.value, 'S2');
    assert.equal(saved.at(-1).settings.workflow.workLogs[0].actualDuration, '00:30:00');
    history.undo();
    assert.equal(scheduledTasks.value[0].estDuration, '01:00:00');
    assert.equal(getWorkLogs(settings, itemPool.value[0], 'rec')[0].recStart, '10:00');
    assert.equal(getWorkLogs(settings, itemPool.value[0], 'rec')[0].recEnd ?? '', '');
    history.undo();
    assert.equal(getWorkLogs(settings, itemPool.value[0], 'rec').length, 0);
    assert.equal(settings.projects[0].name, 'Renamed');
    history.redo();
    history.redo();
    assert.equal(getWorkLogs(settings, itemPool.value[0], 'rec')[0].actualDuration, '00:30:00');
    assert.equal(scheduledTasks.value[0].estDuration, '00:30:00');
  } finally {
    stop();
  }
});

test('a failed recording schedule update publishes neither its log nor an autosave', async () => {
  const itemPool = ref([{ id: 'T', sessionId: 'S', musicianId: 'M', records: { musician: {} } }]);
  const scheduledTasks = ref([{ scheduleId: 'B', sessionId: 'S', stage: 'rec', estDuration: '01:00:00' }]);
  const settings = reactive({});
  ensureWorkflowLedger(settings, itemPool.value, scheduledTasks.value);
  const currentSessionId = ref('S');
  const refs = { itemPool, scheduledTasks, currentSessionId, trackListData: ref({ schedules: scheduledTasks.value }) };
  const writes = [], history = [], alerts = [];
  const stop = registerDataAutosaveFeature({ refs, state: { settings }, vue: { watch },
    services: { storageService: { saveData: (...args) => writes.push(args) } } }).mountDataAutosaveWatcher();
  try {
    const records = createTrackListRecords({ ...refs, settings, getViewType: () => 'musician', formatSecs,
      pushHistory: () => history.push(true), openAlertModal: title => alerts.push(title),
      autoResizeScheduleByRecords: (_silent, draft) => {
        assert.equal(draft.settings.workflow.workLogs.length, 1);
        draft.tasks[0].estDuration = '00:20:00';
        throw new Error('Rejected staged schedule update');
      },
    });
    const before = JSON.stringify({ settings, pool: itemPool.value, tasks: scheduledTasks.value });
    records.updateTrackTime(itemPool.value[0], 'recStart', '10:05');
    await nextTick();
    assert.equal(JSON.stringify({ settings, pool: itemPool.value, tasks: scheduledTasks.value }), before);
    assert.deepEqual(alerts, ['操作未保存']);
    assert.deepEqual(writes, []);
    assert.deepEqual(history, []);
  } finally {
    stop();
  }
});

test('editing a saved active historical record leaves other records intact', (t) => {
  const h=harness(t);
  const logs=getWorkLogs(h.settings,h.item(),'rec');
  setActiveWorkLog(h.settings, h.item(), 'rec', logs[0].id);
  assert.equal(h.item().records.musician.recStart,'10:00');
  h.item().records.musician.recEnd='10:40';h.f.calcTrackDiff(h.item());
  assert.equal(getWorkLogs(h.settings,h.item(),'rec')[0].actualDuration,'00:40:00');
  assert.equal(getWorkLogs(h.settings,h.item(),'rec')[1].actualDuration,'');
});

test('clearing current attempt voids only that row and undo restores it', (t) => {
  const h=harness(t);
  Object.assign(h.item().records.musician,{recStart:'11:00',recEnd:'11:15'});h.f.calcTrackDiff(h.item());t.mock.timers.tick(1500);
  h.f.clearTrackTime(h.item());
  assert.equal(getWorkLogs(h.settings,h.item(),'rec').length,1);
  assert.equal(h.settings.workflow.workLogs.length,2);
  h.history.undo();assert.equal(getWorkLogs(h.settings,h.item(),'rec').length,2);
});

test('JSON migration retains each historical assignee and actual duration', async (t) => {
  const h=harness(t, { historicalAssignee: 'NEW' });
  h.item().records.musician.actualDuration='00:12:00';
  h.f.saveWorkAttempt(h.item());
  const {serializeWorkflowContent,migrateWorkflowContent}=await import('../app/scripts/utils/workflow-migration.js');
  const saved=serializeWorkflowContent(h.settings,h.itemPool.value,h.scheduledTasks.value);
  const reloaded=migrateWorkflowContent(JSON.parse(JSON.stringify(saved)));
  const logs=getWorkLogs(reloaded.settings,reloaded.pool[0],'rec');
  assert.deepEqual(logs.map(log=>log.assigneeId),['M','NEW']);
  assert.deepEqual(logs.map(log=>log.actualDuration),['00:30:00','00:12:00']);
});
