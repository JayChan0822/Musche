import assert from 'node:assert/strict';
import test from 'node:test';
import { reactive, ref } from 'vue';
import * as split from '../app/scripts/utils/split-state.js';
import { parseTime, timeToMinutes } from '../app/scripts/utils/time.js';
import { formatSecs } from '../app/scripts/utils/format.js';
import { getScheduleSplitPoint } from '../app/scripts/utils/schedule-split-point.js';
import { registerScheduleTaskActivationFeature } from '../app/scripts/features/schedule-task-activation.js';
import { registerScheduleDragDropFeature } from '../app/scripts/features/schedule-drag-drop.js';
import { registerImportMidiFeature } from '../app/scripts/features/import-midi.js';
import { registerScheduleDeletionFeature } from '../app/scripts/features/schedule-deletion.js';
import { registerScheduleFeature } from '../app/scripts/features/schedule.js';
import { registerSplitTaskFeature } from '../app/scripts/features/split-task.js';
import { registerHistoryFeature } from '../app/scripts/features/history.js';
import { registerGlobalKeyboardFeature } from '../app/scripts/features/global-keyboard.js';
import { createTrackListRecords } from '../app/scripts/features/track-list-records.js';
import { assignItemSchedule, getTrackListSectionIndex, resolveItemSchedule } from '../app/scripts/utils/stable-schedule.js';
import { appendWorkLog, ensureWorkflowLedger, getPartAllocation, getWorkLogs, getWorkPartId, linkWorkPart } from '../app/scripts/utils/workflow-ledger.js';
import { migrateWorkflowContent, serializeWorkflowContent } from '../app/scripts/utils/workflow-migration.js';
import { readWorkspaceSnapshot } from '../app/scripts/utils/workspace-snapshot.js';
import { scheduleMatches, itemMatchesSchedule } from '../app/scripts/utils/schedule-context.js';
import { viewFromStage, stageFromView } from '../app/scripts/utils/workflow.js';

const stateFor = split.peekItemSplitState;
const stages = ['rec', 'edit'];
const sessions = ['S1', 'S2'];
const day = '2026-11-24';
const workDuration = 240;

function makeHarness() {
  const settings = reactive({ startHour: 8, endHour: 24 });
  const items = sessions.flatMap(sessionId => ['A', 'B'].map(owner => ({
    id: owner, projectId: 'P', instrumentId: 'I', sessionId, musicianId: owner, editorId: owner,
    musicDuration: formatSecs(workDuration), estDuration: '00:40:00', ratio: 10,
  })));
  for (const item of items) split.ensureItemSplitViews(item);
  const bookings = items.flatMap(item => stages.map((stage, index) => ({
    scheduleId: `${item.sessionId}-${item.id}-${stage}`, sessionId: item.sessionId, date: day,
    stage, startTime: item.id === 'A' ? ['08:00', '14:00'][index] : ['11:00', '18:00'][index],
    estDuration: '02:00:00', templateId: item.id, projectId: 'P', instrumentId: 'I',
    musicianId: stage === 'rec' ? item.id : '', editorId: stage === 'edit' ? item.id : '',
  })));
  const refs = {
    itemPool: ref(items), scheduledTasks: ref(bookings), currentSessionId: ref('S1'), pxPerMin: ref(1),
    sidebarTab: ref('musician'), trackListData: ref({}), showTrackList: ref(false), showSplitModal: ref(false),
    history: ref([]), historyIndex: ref(0), trackListContainerRef: ref(null),
  };
  ensureWorkflowLedger(settings, items, bookings, { bootstrap: true });
  const state = { settings };
  const sync = (item, view) => split.syncLegacySplitFields(item, view);
  const activate = registerScheduleTaskActivationFeature({
    refs, state, utils: { parseTime, formatSecs },
    actions: {
      getNow: () => 1000,
      isItemVisibleForView: split.peekItemVisibilityInView, syncItemForView: sync,
      pushHistory: () => history.pushHistory(),
    },
  });
  const open = task => activate.openTrackListForTask(task, { scroll: false });
  const history = registerHistoryFeature({
    refs, state,
    actions: { reopenTrackListForTask: open, isItemVisibleForView: split.peekItemVisibilityInView, syncItemsForView() {} },
  });
  const alerts = [];
  const openAlertModal = title => alerts.push(title);
  const schedule = registerScheduleFeature({
    refs, state, utils: { parseTime, timeToMinutes }, actions: { pushHistory: history.pushHistory, openTrackListForTask: open },
  });
  let serial = 0;
  const tracks = registerSplitTaskFeature({
    refs, state,
    split: {
      ...split, getSplitViewState: split.getItemSplitState, isItemVisibleInView: split.isItemVisibleInView,
    },
    utils: {
      parseTime, timeToMinutes, formatSecs, generateUniqueId: prefix => `${prefix}-${++serial}`,
      calculateEstTime: (duration, ratio) => formatSecs(parseTime(duration) * ratio),
    },
    actions: {
      getCurrentSplitView: () => refs.trackListData.value?.viewType || refs.sidebarTab.value,
      syncItemForView: sync, ensureItemRecords() {}, openAlertModal, autoSortTrackList() {},
      pushHistory: history.pushHistory, autoUpdateEfficiency() {}, checkOverlap: schedule.checkOverlap,
    },
  });
  const deletion = registerScheduleDeletionFeature({
    refs, state,
    actions: { openAlertModal, restoreSplitTime: tracks.restoreSplitTime, openTrackListForTask: open, pushHistory: history.pushHistory },
  });
  history.resetHistory();
  return {
    refs, settings, tracks, open, history, schedule, deletion, alerts,
    slots: () => refs.scheduledTasks.value,
    items: () => refs.itemPool.value,
    cut: (task, minute) => activate.handleTaskDblClick({
      metaKey: true, clientY: minute, currentTarget: { getBoundingClientRect: () => ({ top: 0 }) },
    }, task),
    reload() {
      const snapshot = migrateWorkflowContent(serializeWorkflowContent(settings, refs.itemPool.value, refs.scheduledTasks.value));
      Object.assign(settings, snapshot.settings);
      refs.itemPool.value = snapshot.pool;
      refs.scheduledTasks.value = snapshot.tasks;
      refs.showTrackList.value = false;
      refs.trackListData.value = {};
      history.resetHistory();
    },
  };
}

test('a cut gives the empty booking a distinct ID and no copy of the track template', () => {
  const h = makeHarness();
  const original = h.slots()[0];
  h.cut(original, 30);
  h.cut(h.slots().find(slot => slot.scheduleId === original.scheduleId), 15);
  assert.equal(new Set(h.slots().map(slot => slot.scheduleId)).size, h.slots().length);
  const children = h.slots().filter(slot => slot.splitFromScheduleId === original.scheduleId);
  assert.equal(children.length, 2);
  assert.ok(children.every(slot => !slot.templateId));
  assert.equal(getPartAllocation(h.settings, h.items()[0], 'rec').scheduleId, original.scheduleId);
  h.schedule.cleanupEmptySchedules();
  assert.equal(h.slots().filter(slot => slot.splitFromScheduleId === original.scheduleId).length, 2);
});

test('MIDI import, reassignment, a calendar cut and recording undo independently', async () => {
  const h = makeHarness();
  const track = () => h.items().find(item => item.id === 'A' && item.sessionId === 'S1');
  const logs = () => getWorkLogs(h.settings, track(), 'rec');
  h.settings.projects = [{ id: 'P', name: 'Score' }];
  h.settings.instruments = [{ id: 'I', name: 'Violin' }, { id: 'I2', name: 'Viola' }];
  h.settings.musicians = [{ id: 'A', name: 'Player A' }, { id: 'B', name: 'Player B' }];
  h.items().find(item => item.id === 'B' && item.sessionId === 'S1').instrumentId = 'I2';
  appendWorkLog(h.settings, track(), 'rec', { recStart: '08:10', recEnd: '08:20', actualDuration: '00:10:00' });
  h.history.resetHistory();
  const midiRefs = {
    settings: h.settings, managingProject: ref(h.settings.projects[0]), showMidiImportModal: ref(true),
    midiViewMode: ref('tracks'), midiImportData: ref([{ selected: true, instrumentId: 'I', name: 'Violin 1', quantizedDuration: 60 }]),
  };
  registerImportMidiFeature({ refs: midiRefs, utils: { formatSecs }, actions: {
    pushHistory: h.history.pushHistory, openAlertModal() {},
  } }).confirmMidiImport();
  const drag = registerScheduleDragDropFeature({ refs: h.refs, state: { settings: h.settings }, utils: { formatSecs }, actions: {
    pushHistory: h.history.pushHistory, getDocument: () => ({ querySelectorAll: () => [] }),
  } });
  drag.dragStart({ dataTransfer: {}, target: null }, track(), 'pool');
  await drag.dropToPool({ currentTarget: { classList: { remove() {} } }, target: { closest: () => ({ dataset: { statId: 'B' } }) } });
  assert.equal(track().musicianId, 'B');
  const booking = h.slots().find(block => block.scheduleId === 'S1-B-rec');
  h.cut(booking, 30);
  h.open(booking);
  const recorder = createTrackListRecords({ ...h.refs, settings: h.settings, formatSecs, getViewType: () => 'musician', pushHistory: h.history.pushHistory });
  recorder.updateTrackTime(track(), 'recStart', '11:05');
  recorder.updateTrackTime(track(), 'recEnd', '11:15');
  assert.equal(h.refs.history.value.length, 6);
  assert.deepEqual(logs().map(log => [log.assigneeId, log.recStart]), [['A', '08:10'], ['B', '11:05']]);
  h.history.undo();
  assert.equal(logs()[1].recEnd ?? '', '');
  h.history.undo();
  assert.equal(logs().length, 1);
  h.history.undo();
  assert.equal(h.slots().some(block => block.splitFromScheduleId === booking.scheduleId), false);
  h.history.undo();
  assert.equal(track().musicianId, 'A');
  h.history.undo();
  assert.equal(h.settings.projects[0].midiData, undefined);
  for (let i = 0; i < 5; i++) h.history.redo();
  assert.equal(h.settings.projects[0].midiData.I[0].name, 'Violin 1');
  assert.equal(track().musicianId, 'B');
  assert.deepEqual(logs().map(log => [log.assigneeId, log.recEnd]), [['A', '08:20'], ['B', '11:15']]);
});

for (const stage of stages) {
  test(`${stage} deleting a cut booking restores only the work moved from its source`, () => {
    const h = makeHarness();
    const view = viewFromStage(stage);
    const original = h.slots().find(block => block.scheduleId === `S1-A-${stage}`);
    const other = { ...original, scheduleId: 'OTHER', templateId: 'extra', date: '2026-11-25' };
    h.slots().push(other);
    h.items().push({ id: 'extra', sessionId: 'S1', musicianId: 'A', editorId: 'A', musicDuration: '00:40' });
    const fromOriginal = () => h.items().find(item => item.id === 'A' && item.sessionId === 'S1');
    const fromElsewhere = () => h.items().find(item => item.id === 'extra');
    const allocation = track => getPartAllocation(h.settings, track, stage);
    linkWorkPart(h.settings, fromElsewhere(), stage, other.scheduleId);
    h.history.resetHistory();

    h.cut(original, 60);
    const child = h.slots().find(block => block.splitFromScheduleId === original.scheduleId);
    h.open(child);
    const section = h.refs.trackListData.value.schedules.indexOf(child);
    const records = createTrackListRecords({ ...h.refs, settings: h.settings, getViewType: () => view });
    assert.equal(records.syncTrackItemScheduleSection(fromOriginal(), 0, section), true);
    assert.equal(records.syncTrackItemScheduleSection(fromElsewhere(), 2, section), true);
    assert.deepEqual(allocation(fromOriginal()).returnScheduleIds, [original.scheduleId]);
    assert.deepEqual(allocation(fromElsewhere()).returnScheduleIds, []);
    const log = appendWorkLog(h.settings, fromElsewhere(), stage, { recStart: '09:01' }, { scheduleId: child.scheduleId });

    const restored = readWorkspaceSnapshot(serializeWorkflowContent(h.settings, h.items(), h.slots()));
    Object.assign(h.settings, restored.settings);
    h.refs.itemPool.value = restored.pool;
    h.refs.scheduledTasks.value = restored.tasks;
    h.open(child);
    h.history.resetHistory();
    assert.equal(h.deletion.deleteCurrentSchedule(), true);
    assert.equal(h.refs.history.value.length, 2);
    assert.equal(h.refs.trackListData.value.taskRef.scheduleId, original.scheduleId);
    assert.deepEqual(h.refs.trackListData.value.items.map(item => item.id), ['A']);
    assert.equal(allocation(fromOriginal()).scheduleId, original.scheduleId);
    assert.equal(allocation(fromElsewhere()).scheduleId, null);
    assert.equal(h.settings.workflow.workLogs.find(row => row.id === log.id).scheduleId, child.scheduleId);
    assert.equal(getPartAllocation(h.settings, fromOriginal(), stage === 'rec' ? 'edit' : 'rec').scheduleId,
      `S1-A-${stage === 'rec' ? 'edit' : 'rec'}`);

    h.history.undo();
    assert.equal(allocation(fromOriginal()).scheduleId, child.scheduleId);
    assert.equal(allocation(fromElsewhere()).scheduleId, child.scheduleId);
    h.history.redo();
    assert.equal(allocation(fromElsewhere()).scheduleId, null);
    assert.equal(h.deletion.removeBooking(child, { expectedBlock: child }), false);
    assert.equal(h.refs.history.value.length, 2);
  });
}

test('nested cuts retain the original route after deleting either cut first', () => {
  for (const fromSource of [true, false]) {
    for (const removeInnerFirst of [true, false]) {
      const h = makeHarness();
      const original = h.slots().find(block => block.scheduleId === 'S1-A-rec');
      const track = h.items().find(item => item.id === 'A' && item.sessionId === 'S1');
      const allocation = () => getPartAllocation(h.settings, track, 'rec');
      const records = createTrackListRecords({ ...h.refs, settings: h.settings, getViewType: () => 'musician' });
      const moveTo = booking => {
        h.open(booking);
        const list = h.refs.trackListData.value;
        return records.syncTrackItemScheduleSection(track, null, list.schedules.indexOf(booking));
      };

      h.cut(original, 30);
      const outer = h.slots().find(block => block.splitFromScheduleId === original.scheduleId);
      if (fromSource) assert.equal(moveTo(outer), true);
      else linkWorkPart(h.settings, track, 'rec', outer.scheduleId);
      h.cut(outer, 30);
      const inner = h.slots().find(block => block.splitFromScheduleId === outer.scheduleId);
      assert.equal(moveTo(inner), true);
      assert.deepEqual(allocation().returnScheduleIds, fromSource ? [outer.scheduleId, original.scheduleId] : [outer.scheduleId]);
      const order = removeInnerFirst ? [inner, outer] : [outer, inner];
      assert.equal(h.deletion.removeBooking(order[0]), true);
      assert.deepEqual(allocation().returnScheduleIds, fromSource ? [original.scheduleId] : []);
      assert.equal(h.deletion.removeBooking(order[1]), true);
      assert.equal(allocation().scheduleId, fromSource ? original.scheduleId : null);
      assert.equal(h.items().includes(track), true);
    }
  }
});

test('a track cut follows the clicked track section and the full family total survives three parts', () => {
  const h = makeHarness();
  const original = h.slots()[0];
  h.cut(original, 30);
  const later = h.slots().find(slot => slot.splitFromScheduleId === original.scheduleId);
  h.open(later);
  h.tracks.openSplitSlider(h.items()[0]);
  h.tracks.confirmSplitSlider();
  const second = h.items().at(-1);
  assert.equal(getPartAllocation(h.settings, second, 'rec').scheduleId, later.scheduleId);

  h.tracks.openSplitSlider(second);
  h.tracks.confirmSplitSlider();
  const third = h.items().at(-1);
  assert.equal(h.tracks.getFamilyTotalDuration(third), workDuration);
  const restored = serializeWorkflowContent(h.settings, h.items(), h.slots());
  const parts = restored.settings.workflow.workParts;
  assert.equal(parts.find(part => part.id === getWorkPartId(third, 'rec')).taskId,
    parts.find(part => part.id === getWorkPartId(h.items()[0], 'rec')).taskId);
});

test('confirming a stale split after reloading the pool cannot append a remainder', () => {
  const h = makeHarness();
  h.open(h.slots()[0]);
  h.tracks.openSplitSlider(h.items()[0]);
  h.reload();
  h.tracks.confirmSplitSlider();
  assert.equal(h.items().length, 4);
  assert.equal(stateFor(h.items()[0], 'musician').musicDuration, formatSecs(workDuration));
});

for (const stage of stages) {
  test(`${stage} split remainders stay in TrackList when no second booking fits`, () => {
    const h = makeHarness();
    const view = viewFromStage(stage);
    const original = h.slots().find(slot => slot.scheduleId === `S1-A-${stage}`);
    if (stage === 'rec') {
      const blocker = h.slots().find(slot => slot.scheduleId === 'S1-B-rec');
      blocker.startTime = '10:00';
      blocker.recordingInfo = { studio: 'Shared Studio' };
      original.recordingInfo = { studio: 'Shared Studio' };
    } else h.settings.endHour = 16;
    h.items().push({ ...h.items()[0], id: 'UNRELATED' });
    h.open(original);
    h.history.resetHistory();

    const visible = () => h.refs.trackListData.value.items;
    const splitLast = item => {
      h.tracks.openSplitSlider(item);
      h.tracks.confirmSplitSlider();
      return h.items().at(-1);
    };
    const part2 = splitLast(visible()[0]);
    assert.deepEqual(visible().map(item => item.id), ['A', part2.id]);
    const part3 = splitLast(part2);
    const expected = ['A', part2.id, part3.id];
    assert.deepEqual(visible().map(item => item.id), expected);
    assert.equal(h.slots().length, 8);
    for (const part of [part2, part3]) {
      assert.equal(getTrackListSectionIndex(h.settings, part, view, h.refs.trackListData.value.schedules), -1);
      assert.equal(getPartAllocation(h.settings, part, stage)?.scheduleId ?? null, null);
    }

    h.history.undo();
    assert.deepEqual(visible().map(item => item.id), ['A', part2.id]);
    h.history.redo();
    assert.deepEqual(visible().map(item => item.id), expected);
    h.reload();
    h.open(original);
    assert.deepEqual(visible().map(item => item.id), expected);
    h.open(h.slots().find(slot => slot.scheduleId === `S1-B-${stage}`));
    assert.deepEqual(visible().map(item => item.id), ['B']);
  });
}

test('task-pool Delete removes only the selected ordinary task in the active session', () => {
  const h = makeHarness();
  const { refs } = h;
  refs.selectedPoolIds = ref(new Set(['A']));
  refs.selectedSource = ref('pool');
  const keyboard = registerGlobalKeyboardFeature({
    refs,
    actions: {
      getSettings: () => h.settings, getActiveElement: () => null,
      checkCanDeleteSplit: h.tracks.checkCanDeleteSplit, restoreSplitTime: h.tracks.restoreSplitTime,
      cleanupEmptySchedules: h.schedule.cleanupEmptySchedules,
    },
  });
  keyboard.handleGlobalKey({ key: 'Delete', preventDefault() {} });
  assert.deepEqual(h.items().map(item => `${item.sessionId}/${item.id}`), ['S1/B', 'S2/A', 'S2/B']);
  assert.ok(h.slots().some(slot => slot.scheduleId === 'S2-A-rec'));
});

test('task-pool Delete protects a task that has split children in the other stage', () => {
  const h = makeHarness();
  h.open(h.slots().find(slot => slot.scheduleId === 'S1-A-edit'));
  h.tracks.openSplitSlider(h.items()[0]);
  h.tracks.confirmSplitSlider();
  const { refs } = h;
  refs.showTrackList.value = false;
  refs.selectedPoolIds = ref(new Set(['A']));
  refs.selectedSource = ref('pool');
  registerGlobalKeyboardFeature({
    refs,
    actions: {
      getSettings: () => h.settings, getActiveElement: () => null,
      checkCanDeleteSplit: h.tracks.checkCanDeleteSplit, restoreSplitTime: h.tracks.restoreSplitTime,
      cleanupEmptySchedules: h.schedule.cleanupEmptySchedules,
    },
  }).handleGlobalKey({ key: 'Delete', preventDefault() {} });
  assert.equal(h.alerts.at(-1), '无法删除');
  assert.equal(h.items().length, 5);
  checkInvariants(h);
});

test('removing a normal track from TrackList persists the unassignment, keeping other stages and history', () => {
  const h = makeHarness();
  h.open(h.slots()[0]);
  const item = h.items()[0];
  const log = appendWorkLog(h.settings, item, 'rec', { actualDuration: '00:01:00' });
  const records = createTrackListRecords({
    ...h.refs, settings: h.settings, getViewType: () => 'musician',
    checkCanDeleteSplit: h.tracks.checkCanDeleteSplit, restoreSplitTime: h.tracks.restoreSplitTime,
    pushHistory: h.history.pushHistory,
  });
  records.deleteTrackFromList(item);
  h.reload();
  h.open(h.slots()[0]);
  assert.equal(h.refs.trackListData.value.items.length, 0);
  const restored = h.items()[0];
  assert.equal(getPartAllocation(h.settings, restored, 'edit').scheduleId, 'S1-A-edit');
  assert.equal(h.settings.workflow.workLogs[0].id, log.id);
});

function checkInvariants(h) {
  const slots = h.slots();
  const pools = h.items();
  assert.equal(new Set(slots.map(slot => String(slot.scheduleId))).size, slots.length, 'duplicate booking ID');
  const index = new Map(pools.map(item => [`${item.sessionId}/${item.id}`, item]));
  assert.equal(index.size, pools.length, 'duplicate track ID within a session');
  for (const slot of slots) {
    const start = timeToMinutes(slot.startTime);
    const end = start + parseTime(slot.estDuration) / 60;
    assert.ok(start < end && end <= 24 * 60, 'booking is outside the day');
    for (const other of slots) {
      if (other === slot || other.sessionId !== slot.sessionId || other.date !== slot.date || other.stage !== slot.stage) continue;
      const otherStart = timeToMinutes(other.startTime);
      assert.ok(start >= otherStart + parseTime(other.estDuration) / 60 || otherStart >= end, 'overlapping bookings');
    }
  }
  const sums = new Map();
  for (const item of pools) {
    for (const stage of stages) {
      const view = viewFromStage(stage);
      const part = stateFor(item, view);
      const allocation = getPartAllocation(h.settings, item, stage);
      if (allocation?.scheduleId != null) {
        const block = slots.find(slot => String(slot.scheduleId) === String(allocation.scheduleId));
        assert.equal(part.active, true, 'hidden stage still has a booking');
        assert.ok(block && block.sessionId === item.sessionId && block.stage === stage &&
          itemMatchesSchedule(item, block), 'allocation points to a missing or incompatible booking');
      }
      if (!part.active) continue;
      let root = item;
      const visited = new Set();
      while (stateFor(root, view).splitFromId) {
        assert.ok(!visited.has(root.id), 'split loop');
        visited.add(root.id);
        root = index.get(`${root.sessionId}/${stateFor(root, view).splitFromId}`);
        assert.ok(root && stateFor(root, view).active, 'missing active split parent');
      }
      const key = `${root.sessionId}/${root.id}/${stage}`;
      sums.set(key, (sums.get(key) || 0) + parseTime(part.musicDuration));
    }
  }
  for (const session of sessions) for (const owner of ['A', 'B']) for (const stage of stages) {
    assert.equal(sums.get(`${session}/${owner}/${stage}`), workDuration, 'split changed the total score duration');
  }
  if (!h.refs.showTrackList.value) return;
  const list = h.refs.trackListData.value;
  assert.ok(slots.includes(list.taskRef), 'TrackList is attached to a stale booking');
  assert.equal(list.schedules.length, list.totalSections);
  assert.ok(list.schedules.every(slot => slots.includes(slot) && scheduleMatches(slot, list.taskRef)));
  for (const item of list.items) {
    assert.ok(pools.includes(item), 'TrackList contains a stale track');
    const section = getTrackListSectionIndex(h.settings, item, list.viewType, list.schedules);
    assert.equal(list.schedules[section] ?? null, resolveItemSchedule(h.settings, item, list.viewType, list.schedules));
  }
}

test('randomized mixed split sequences conserve tracks, stage totals and stable allocations', () => {
  const cases = Number(process.env.MUSCHE_SPLIT_CASES || 48);
  const steps = 90;
  const exercised = new Set();
  for (let seed = 1; seed <= cases; seed++) {
    const h = makeHarness();
    let random = seed;
    const next = n => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return (random >>> 8) % n;
    };
    const pick = list => list.length ? list[next(list.length)] : null;
    const journal = [];
    for (let step = 0; step < steps; step++) {
      const method = next(10);
      const block = pick(h.slots());
      h.refs.currentSessionId.value = block.sessionId;
      h.open(block);
      const list = h.refs.trackListData.value;
      const view = list.viewType;
      let operation;
      try {
        if (method === 0 && getScheduleSplitPoint(block.startTime, parseTime(block.estDuration), 15)) {
          operation = `cut calendar ${block.scheduleId}`;
          h.cut(block, 15);
        } else if (method === 1) {
          const item = pick(list.items.filter(item => parseTime(stateFor(item, view).musicDuration) > 1 &&
            !list.items.some(child => stateFor(child, view).splitFromId === item.id)));
          if (item) {
            operation = `cut track ${item.id}`;
            h.tracks.openSplitSlider(item);
            if (h.refs.showSplitModal.value) h.tracks.confirmSplitSlider();
          }
        } else if (method === 2 && list.totalSections > 1) {
          operation = 'move divider';
          h.schedule.moveDivider(1 + next(list.totalSections - 1), next(2) ? 'up' : 'down');
        } else if (method === 3) {
          const child = pick(list.schedules.filter(slot => slot.splitFromScheduleId != null));
          if (child) {
            operation = `delete split ${child.scheduleId}`;
            h.open(child);
            h.deletion.deleteCurrentSchedule();
          }
        } else if (method === 4) {
          operation = 'undo';
          h.history.undo();
        } else if (method === 5) {
          operation = 'redo';
          h.history.redo();
        } else if (method === 6) {
          operation = 'reload';
          h.reload();
        } else if (method === 7 && list.items.length) {
          operation = 'record';
          const item = pick(list.items);
          appendWorkLog(h.settings, item, stageFromView(view), { actualDuration: '00:00:20' });
          h.history.pushHistory();
        } else if (method === 8) {
          operation = 'prune';
          h.schedule.cleanupEmptySchedules();
          h.history.pushHistory();
        } else if (method === 9) {
          const item = pick(h.items().filter(item => item.sessionId === block.sessionId &&
            itemMatchesSchedule(item, block) && stateFor(item, view).active));
          if (item) {
            operation = `reassign ${item.id} to ${block.scheduleId}`;
            assignItemSchedule(h.settings, item, view, block, list.schedules.indexOf(block));
            h.open(block);
            h.history.pushHistory();
          }
        }
        if (operation) {
          exercised.add(method);
          journal.push(operation);
        }
        checkInvariants(h);
      } catch (error) {
        throw new Error(`seed=${seed} step=${step + 1} action=${operation}: ${journal.slice(-14).join(' → ')}\n${error.message}`, { cause: error });
      }
    }
  }
  assert.equal(exercised.size, 10);
});
