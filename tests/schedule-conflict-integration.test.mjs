import assert from 'node:assert/strict';
import test from 'node:test';
import { ref } from 'vue';
import { registerScheduleFeature } from '../app/scripts/features/schedule.js';
import { registerDesktopResizeFeature } from '../app/scripts/features/desktop-resize.js';
import { registerTaskEditorFeature } from '../app/scripts/features/task-editor.js';
import { registerRecInfoFeature } from '../app/scripts/features/rec-info.js';
import { parseTime, timeToMinutes } from '../app/scripts/utils/time.js';
import { formatSecs } from '../app/scripts/utils/format.js';

function setup() {
  const refs = { scheduledTasks: ref([
    { scheduleId: 'A', stage: 'rec', musicianId: 'M1', date: '2026-09-29', startTime: '10:00', estDuration: '01:00:00', recordingInfo: { studio: 'Studio A' } },
    { scheduleId: 'B', stage: 'rec', musicianId: 'M2', date: '2026-09-29', startTime: '11:00', estDuration: '01:00:00', recordingInfo: { studio: 'Studio A' } },
  ]), currentSessionId: ref('S_DEFAULT'), itemPool: ref([]), sidebarTab: ref('musician') };
  const utils = { parseTime, timeToMinutes, formatSecs };
  const schedule = registerScheduleFeature({ refs, state: { settings: {} }, utils, actions: {} });
  const alerts = [], history = [];
  const actions = { checkOverlap: schedule.checkOverlap, openAlertModal: (...args) => alerts.push(args), pushHistory: () => history.push(1) };
  return { refs, utils, actions, alerts, history };
}

test('resizing into another booking rejects a shared studio and allows a different studio', () => {
  const h = setup();
  const task = h.refs.scheduledTasks.value[0];
  const resize = registerDesktopResizeFeature({ refs: { ...h.refs, resizing: ref(null), pxPerMin: ref(2) }, utils: h.utils,
    actions: { ...h.actions, getDocumentBody: () => ({ style: {} }) } });
  const extend = () => {
    resize.initResize({ preventDefault() {}, stopPropagation() {}, clientY: 100, target: { closest: () => ({ offsetHeight: 120 }) } }, task);
    resize.handleResizeMove({ clientY: 130 });
    resize.handleResizeEnd();
  };
  extend();
  assert.equal(task.estDuration, '01:00:00');
  assert.match(h.alerts[0][0], /冲突/);
  assert.equal(h.history.length, 0);
  h.refs.scheduledTasks.value[1].recordingInfo.studio = 'Studio B';
  extend();
  assert.equal(task.estDuration, '01:15:00');
  assert.equal(h.history.length, 1);
});

test('editing a schedule into a conflict keeps its draft open and leaves saved data untouched', () => {
  const h = setup();
  const refs = { ...h.refs, editingItem: ref({ ...h.refs.scheduledTasks.value[0], startTime: '10:30' }), editingSource: ref('schedule'), showEditor: ref(true), trackListData: ref({}) };
  const editor = registerTaskEditorFeature({ refs, split: { normalizeSplitViewType: x => x, ensureItemSplitViews() {}, syncLegacySplitFields() {}, setItemSplitState() {}, getSplitViewState: () => ({}) },
    utils: { calculateEstTime: () => '01:00:00', getDefaultRatio: () => 20 }, actions: { ...h.actions, autoUpdateEfficiency() {} } });
  editor.openEditModal(refs.scheduledTasks.value[0], 'schedule');
  refs.editingItem.value.startTime = '10:30';
  editor.saveEdit();
  assert.equal(refs.scheduledTasks.value[0].startTime, '10:00');
  assert.equal(refs.showEditor.value, true);
  assert.equal(h.history.length, 0);
  assert.match(h.alerts[0][0], /冲突/);

  h.refs.scheduledTasks.value[1].recordingInfo.studio = 'Studio B';
  editor.saveEdit();
  assert.equal(h.refs.scheduledTasks.value[0].startTime, '10:30');
  assert.equal(refs.showEditor.value, false);
  assert.equal(h.history.length, 1);
});

test('a shared studio still conflicts when one session lists several studios', () => {
  const h = setup();
  const [task, other] = h.refs.scheduledTasks.value;
  task.recordingInfo = { studio: 'Studio A / Studio B' };
  other.stage = 'edit';
  other.recordingInfo = { studio: 'Studio C / Studio B' };
  assert.equal(h.actions.checkOverlap(other.date, other.startTime, task.estDuration, task.scheduleId, 'musician', task), true);
  other.recordingInfo.studio = 'Studio AB';
  assert.equal(h.actions.checkOverlap(other.date, other.startTime, task.estDuration, task.scheduleId, 'musician', task), false);
});

test('changing the studio in Recording Info cannot double-book it', () => {
  const h = setup();
  const [first, second] = h.refs.scheduledTasks.value;
  first.startTime = '11:00';
  first.studioId = 'S1';
  second.recordingInfo.studio = 'Studio B';
  const feature = registerRecInfoFeature({
    refs: { ...h.refs, trackListData: ref({ taskRef: first }) },
    state: { settings: { studios: [{ id: 'S1', name: 'Studio A' }] } },
    utils: {}, actions: h.actions,
  });
  feature.openRecInfoModal();
  feature.recInfoForm.studio = 'studio b';
  feature.saveRecInfo();
  assert.equal(first.recordingInfo.studio, 'Studio A');
  assert.equal(first.studioId, 'S1');
  assert.equal(feature.showRecInfoModal.value, true);
  assert.equal(h.history.length, 0);
  assert.match(h.alerts[0][1], /录音棚/);

  feature.recInfoForm.studio = 'Studio C';
  feature.saveRecInfo();
  assert.equal(first.recordingInfo.studio, 'Studio C');
  assert.equal(first.studioId, undefined);
  assert.equal(h.history.length, 1);
});
