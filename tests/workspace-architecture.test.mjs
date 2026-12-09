import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick, reactive, ref, watch } from 'vue';

import { registerAuthFeature } from '../app/scripts/features/auth.js';
import { registerDataAutosaveFeature } from '../app/scripts/features/data-autosave.js';
import { registerDesktopResizeFeature } from '../app/scripts/features/desktop-resize.js';
import { registerGlobalKeyboardFeature } from '../app/scripts/features/global-keyboard.js';
import { registerExportCsvFeature } from '../app/scripts/features/export-csv.js';
import { registerHistoryFeature } from '../app/scripts/features/history.js';
import { registerSettingsFeature } from '../app/scripts/features/settings.js';
import { registerScheduleTaskActivationFeature } from '../app/scripts/features/schedule-task-activation.js';
import { registerScheduleDeletionFeature } from '../app/scripts/features/schedule-deletion.js';
import { getTrackListSectionIndex, resolveItemSchedule } from '../app/scripts/utils/stable-schedule.js';
import { linkWorkPart } from '../app/scripts/utils/workflow-ledger.js';
import { migrateWorkflowContent, serializeWorkflowContent } from '../app/scripts/utils/workflow-migration.js';
import { createDefaultSettings } from '../app/scripts/state/defaults.js';
import { formatSecs } from '../app/scripts/utils/format.js';
import { parseTime, timeToMinutes } from '../app/scripts/utils/time.js';
import { readWorkspaceSnapshot } from '../app/scripts/utils/workspace-snapshot.js';

function workspace() {
  const data = migrateWorkflowContent({
    pool: [{ id: 'T', sessionId: 'ACTIVE', projectId: 'P', instrumentId: 'I', musicianId: 'M', editorId: 'E',
      musicDuration: '01:00', splitViews: { project: { musicDuration: '02:00', estDuration: '00:08:00' } } }],
    tasks: ['ARCHIVE', 'ACTIVE'].map(sessionId => ({ sessionId, scheduleId: 'B', stage: 'rec', musicianId: 'M',
      date: '2026-12-01', startTime: '10:00', estDuration: '01:00:00' })),
    settings: { sessions: [{ id: 'ARCHIVE' }, { id: 'ACTIVE' }] },
  });
  return {
    refs: { itemPool: ref(data.pool), scheduledTasks: ref(data.tasks), currentSessionId: ref('ACTIVE'),
      pxPerMin: ref(1), trackListData: ref(null), showTrackList: ref(false) },
    state: { settings: reactive(data.settings) },
  };
}

test('split and keyboard delete isolate same-ID bookings and their allocations', async () => {
  const h = workspace();
  const [archive, active] = h.refs.scheduledTasks.value;
  const [track] = h.refs.itemPool.value;
  linkWorkPart(h.state.settings, track, 'rec', active.scheduleId);
  assert.equal(resolveItemSchedule(h.state.settings, track, 'musician', h.refs.scheduledTasks.value), active);
  const feature = registerScheduleTaskActivationFeature({ ...h, utils: { parseTime, formatSecs }, actions: { getNow: () => 25 } });
  feature.handleTaskDblClick({ metaKey: true, clientY: 30, currentTarget: { getBoundingClientRect: () => ({ top: 0 }) } }, active);
  assert.equal(h.refs.scheduledTasks.value[0], archive);
  assert.equal(h.refs.scheduledTasks.value[1].estDuration, '00:30:00');
  assert.equal(h.refs.scheduledTasks.value[2].splitFromScheduleId, 'B');

  let signal;
  const saved = new Promise(resolve => { signal = resolve; });
  const { removeBooking } = registerScheduleDeletionFeature({ ...h, actions: { pushHistory: signal } });
  const keyboard = registerGlobalKeyboardFeature({ refs: { ...h.refs, selectedSource: ref('schedule'), selectedTaskId: ref('B') },
    actions: { getActiveElement: () => null, removeBooking } });
  keyboard.handleGlobalKey({ key: 'Delete' });
  await saved;
  assert.deepEqual(h.refs.scheduledTasks.value.map(block => [block.sessionId, block.scheduleId]), [['ARCHIVE', 'B'], ['ACTIVE', 26]]);
  assert.equal(resolveItemSchedule(h.state.settings, track, 'musician', h.refs.scheduledTasks.value), null);
});

test('opening canonical TrackList projects rows without changing saved fields', async () => {
  const h = workspace();
  const [track] = h.refs.itemPool.value;
  const active = h.refs.scheduledTasks.value[1];
  Object.assign(active, { stage: 'edit', editorId: 'E' });
  linkWorkPart(h.state.settings, track, 'edit', active.scheduleId);
  const before = JSON.stringify({ track, settings: h.state.settings });
  const writes = [];
  const stop = registerDataAutosaveFeature({ ...h, vue: { watch },
    services: { storageService: { saveData: (...args) => writes.push(args) } } }).mountDataAutosaveWatcher();
  const feature = registerScheduleTaskActivationFeature({ ...h, utils: { parseTime, formatSecs } });
  feature.openTrackListForTask(active, { scroll: false });
  await nextTick();
  assert.equal(JSON.stringify({ track, settings: h.state.settings }), before);
  assert.equal(writes.length, 0);
  assert.equal(h.refs.trackListData.value.items[0], track);
  assert.equal(getTrackListSectionIndex(h.state.settings, track, 'project', h.refs.trackListData.value.schedules), 0);
  stop();
});

test('a resize preview does not enter autosave and commits only after validation', async () => {
  const h = workspace();
  const active = h.refs.scheduledTasks.value[1];
  const resizing = ref(null);
  const writes = [];
  const stop = registerDataAutosaveFeature({ ...h, vue: { watch },
    services: { storageService: { saveData: (_key, value) => writes.push(value) } } }).mountDataAutosaveWatcher();
  let overlap = true;
  const feature = registerDesktopResizeFeature({ refs: { ...h.refs, resizing }, utils: { parseTime, formatSecs, timeToMinutes },
    actions: { getDocumentBody: () => ({ style: {} }), checkOverlap: () => overlap } });
  const start = () => feature.initResize({ clientY: 100, preventDefault() {}, stopPropagation() {},
    target: { closest: () => ({ offsetHeight: 60 }) } }, active);

  start();
  feature.handleResizeMove({ clientY: 160 });
  await nextTick();
  assert.equal(resizing.value.draftDuration, '02:00:00');
  assert.equal(writes.length, 0);
  feature.handleResizeEnd();
  await nextTick();
  assert.equal(writes.length, 0);
  overlap = false;
  start();
  feature.handleResizeMove({ clientY: 160 });
  feature.handleResizeEnd();
  await nextTick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].tasks[0].estDuration, '01:00:00');
  assert.equal(writes[0].tasks[1].estDuration, '02:00:00');
  stop();
});

test('changing the visible session persists a device preference without marking cloud data dirty', async () => {
  const h = workspace();
  const saveStatus = ref('saved');
  const preferences = new Map();
  let requests = 0;
  const stop = registerDataAutosaveFeature({ ...h, refs: { ...h.refs, user: ref({ id: 'TEST' }), saveStatus }, vue: { watch },
    services: { storageService: { setItem: (key, value) => preferences.set(key, value) } },
    actions: { setTimeout: () => { requests++; } } }).mountDataAutosaveWatcher();
  h.refs.currentSessionId.value = 'ARCHIVE';
  await nextTick();
  assert.equal(preferences.get('musche_viewed_session:TEST'), 'ARCHIVE');
  assert.equal(saveStatus.value, 'saved');
  assert.equal(requests, 0);
  h.refs.scheduledTasks.value[1].date = '2026-12-02';
  await nextTick();
  assert.equal(saveStatus.value, 'unsaved');
  assert.equal(requests, 1);
  stop();
});

test('cloud refresh applies removed settings and prefers the account-specific local session', async () => {
  const h = workspace();
  const settings = reactive(createDefaultSettings());
  let revision = 1;
  const refs = { ...h.refs, user: ref({ id: 'TEST' }), saveStatus: ref('saved'), localDataVersion: ref(0) };
  const feature = registerAuthFeature({ refs, state: { settings }, utils: { ensureItemRecords: item => item },
    actions: { openAlertModal() {}, openConfirmModal() {}, pushHistory() {}, setSaveStatus: status => { refs.saveStatus.value = status; } },
    services: {
      storageService: { getItem: key => key === 'musche_viewed_session:TEST' ? 'ARCHIVE' : null, loadData: () => null, saveData() {}, removeItem() {} },
      supabaseService: { loadUserData: async () => ({ data: { version: revision, content: migrateWorkflowContent({
        pool: [], tasks: [], settings: { ...h.state.settings, lastSessionId: 'ACTIVE', ...(revision === 1 ? { oldOnly: 'old' } : {}) },
      }) } }) },
    },
  });
  await feature.loadCloudData();
  assert.equal(refs.currentSessionId.value, 'ARCHIVE');
  assert.equal(settings.oldOnly, 'old');
  revision++;
  await feature.loadCloudData();
  assert.equal(Object.hasOwn(settings, 'oldOnly'), false);
  assert.equal(refs.currentSessionId.value, 'ARCHIVE');
});

test('large snapshots preserve session-scoped split families and round-trip byte for byte', () => {
  const pool = Array.from({ length: 1280 }, (_, i) => ({
    id: 'T' + (i % 640), sessionId: i < 640 ? 'S1' : 'S2', projectId: 'P', instrumentId: 'I',
    musicDuration: '03:00', ...(i % 2 ? { splitFromId: 'T' + (i % 640 - 1) } : {}),
  }));
  const snapshot = serializeWorkflowContent({}, pool, []);
  assert.equal(snapshot.settings.workflow.baseTasks.length, 640);
  assert.equal(snapshot.settings.workflow.workParts.length, 2560);
  const reloaded = migrateWorkflowContent(snapshot);
  assert.equal(JSON.stringify(serializeWorkflowContent(reloaded.settings, reloaded.pool, reloaded.tasks)), JSON.stringify(snapshot));
});

test('Excel exports every allocated part when legacy schedule IDs differ in type', async () => {
  const h = workspace();
  const settings = h.state.settings;
  const pool = h.refs.itemPool;
  const tasks = h.refs.scheduledTasks;
  settings.instruments = [{ id: 'I', name: 'Flute' }];
  pool.value.push({ ...pool.value[0], id: 'T2', name: 'Second part' }, {
    ...pool.value[0], id: 'T3', sessionId: 'ARCHIVE', name: 'Other session',
  });
  pool.value[0].name = 'First part';
  tasks.value.forEach(task => { task.scheduleId = 7; });
  for (const item of pool.value) linkWorkPart(settings, item, 'rec', '7');
  const restored = readWorkspaceSnapshot(serializeWorkflowContent(settings, pool.value, tasks.value));
  const XLSX = (await import('xlsx-js-style')).default;
  let contents;
  let exportPromise;
  const feature = registerExportCsvFeature({
    ...h, refs: { ...h.refs, itemPool: ref(restored.pool), scheduledTasks: ref(restored.tasks) },
    state: { settings: restored.settings },
    utils: { parseTime, getNameById: id => id },
    actions: {
      openInputModal: (_title, _file, _hint, save) => { exportPromise = save('fixture.xlsx'); },
      loadXlsx: async () => ({
        ...XLSX,
        writeFile: book => { contents = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }); },
      }),
    },
  });
  feature.openExportModal();
  assert.equal(feature.exportPreviewCount.value, 2);
  await feature.confirmExport();
  await exportPromise;
  const book = XLSX.read(contents, { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 }).slice(1);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row[5]).sort(), ['First part', 'Second part']);
});

test('one instrument merge migrates MIDI provenance, bookings and catalog in one undo step', () => {
  const h = workspace();
  const pool = h.refs.itemPool;
  const tasks = h.refs.scheduledTasks;
  const settings = h.state.settings;
  settings.instruments = [{ id: 'I', name: 'Flute' }, { id: 'OB', name: 'Oboe' }];
  settings.projects = [{ id: 'P', name: 'Suite', midiData: { I: '01:00', OB: [{ name: 'Solo', duration: '02:00' }] } }];
  pool.value[0].name = 'Flute';
  pool.value[0].midiSource = { projectId: 'P', instrumentId: 'I', partName: 'Flute' };
  tasks.value[1].instrumentId = 'I';

  const history = ref([]);
  const historyFeature = registerHistoryFeature({
    ...h, refs: { ...h.refs, history, historyIndex: ref(-1) }, actions: {},
  });
  historyFeature.resetHistory();
  const alerts = [];
  const feature = registerSettingsFeature({
    ...h, utils: {},
    actions: {
      pushHistory: historyFeature.pushHistory,
      openConfirmModal: (_title, _message, apply) => apply(),
      openAlertModal: title => alerts.push(title),
    },
  });

  const merge = () => feature.handleItemRename('instrument', settings.instruments[0], { target: { value: 'Oboe' } });
  merge();
  assert.equal(history.value.length, 2);
  assert.equal(pool.value[0].instrumentId, 'OB');
  assert.equal(pool.value[0].midiSource.instrumentId, 'OB');
  assert.equal(tasks.value[1].instrumentId, 'OB');
  assert.deepEqual(settings.projects[0].midiData, { OB: [{ name: 'Solo', duration: '02:00' }, { name: 'Flute', duration: '01:00' }] });
  historyFeature.undo();
  assert.equal(pool.value[0].midiSource.instrumentId, 'I');
  assert.equal(settings.projects[0].midiData.I, '01:00');
  historyFeature.redo();
  assert.equal(pool.value[0].midiSource.instrumentId, 'OB');

  historyFeature.undo();
  settings.projects[0].midiData.OB[0].name = 'ＦＬＵＴＥ';
  merge();
  assert.equal(alerts.at(-1), '操作未保存');
  assert.equal(pool.value[0].instrumentId, 'I');
  assert.equal(settings.projects[0].midiData.I, '01:00');
  assert.equal(history.value.length, 2);
});
