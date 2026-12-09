import assert from 'node:assert/strict';
import test from 'node:test';

import { createTrackListRecords } from '../app/scripts/features/track-list-records.js';

const ref = (value) => ({ value });

function createRecords(overrides = {}) {
  const calls = { efficiency: [], history: 0, resize: 0 };
  const deps = {
    trackListData: ref({ viewType: 'musician', schedules: [], items: [], taskRef: {} }),
    itemPool: ref([]),
    scheduledTasks: ref([]),
    showTrackList: ref(false),
    formatSecs: (secs) => `${secs}s`,
    openInputModal: () => {},
    openAlertModal: () => {},
    pushHistory: () => { calls.history += 1; },
    autoUpdateEfficiency: (...args) => calls.efficiency.push(args),
    checkCanDeleteSplit: () => true,
    restoreSplitTime: () => false,
    pruneEmptySchedules: () => {},
    getViewType: () => 'musician',
    getTargetId: (item) => item.musicianId,
    autoResizeScheduleByRecords: () => { calls.resize += 1; },
    ...overrides,
  };
  const records = createTrackListRecords(deps);
  return { records, calls, deps };
}

test('recording duration and schedule updates are present in the same history entry', () => {
  const item = {
    id: 'T1',
    musicianId: 'M1',
    records: { musician: { recStart: '09:00', recEnd: '09:05', breakMinutes: 1 } },
  };
  const events = [];
  const { records } = createRecords({
    autoResizeScheduleByRecords: skipHistory => events.push(['resize', skipHistory]),
    autoUpdateEfficiency: (...args) => events.push(args),
    pushHistory: () => events.push(['history', item.records.musician.actualDuration]),
  });
  records.calcTrackDiff(item);
  assert.deepEqual(events, [['resize', true], ['history', '240s'], ['M1', 'musician']]);
});

test('recording break commits once and an old modal cannot change the other stage', () => {
  let confirm;
  let view = 'musician';
  const item = { records: { musician: { recStart: '09:00', recEnd: '09:05' } } };
  const { records, calls } = createRecords({
    itemPool: ref([item]), getViewType: () => view,
    openInputModal: (_title, _initial, _placeholder, callback) => { confirm = callback; },
  });
  records.setTrackBreak(item);
  confirm('2');
  assert.equal(calls.history, 1);
  assert.equal(item.records.musician.actualDuration, '180s');
  records.setTrackBreak(item);
  view = 'project';
  confirm('4');
  assert.equal(calls.history, 1);
  assert.equal(item.records.musician.breakMinutes, 2);
  assert.equal(item.records.project, undefined);
});

test('clearing actual recording time preserves booked schedule duration', () => {
  const { records, calls } = createRecords();
  const item = {musicianId:'M1',records:{musician:{actualDuration:'01:00:00',recStart:'10:00',recEnd:'11:00'}}};
  records.clearTrackTime(item);
  assert.equal(item.records.musician.actualDuration,'');
  assert.equal(calls.resize,0);
});

test('EDIT section adjustment never moves REC block for the same template', () => {
  const rec={templateId:'T',stage:'rec',date:'2026-09-27',startTime:'10:00'};
  const edit={templateId:'T',stage:'edit',date:'2026-09-27',startTime:'11:00'};
  const target={stage:'edit',date:'2026-09-28',startTime:'12:00'};
  const { records } = createRecords({getViewType:()=> 'project',scheduledTasks:ref([rec,edit]),trackListData:ref({schedules:[target]})});
  records.syncTrackItemScheduleSection({id:'T',sectionIndex:0});
  assert.equal(rec.date,'2026-09-27'); assert.equal(rec.startTime,'10:00');
  assert.equal(edit.date,'2026-09-28'); assert.equal(edit.startTime,'12:00');
});

test('actual save captures execution owner and date once and preserves it after reassignment', () => {
  test.mock.timers.enable({apis:['setTimeout']});
  try {
    const { records }=createRecords({getViewType:()=> 'project',trackListData:ref({schedules:[{stage:'edit',date:'2026-09-28'}]})});
    const item={editorId:'E1',records:{project:{recStart:'10:00'}}};
    records.saveTrackRecord(item);
    assert.equal(item.records.project.assigneeId,'E1');
    assert.equal(item.records.project.date,'2026-09-28');
    item.editorId='E2';
    records.saveTrackRecord(item);
    assert.equal(item.records.project.assigneeId,'E1');
  } finally { test.mock.timers.reset(); }
});

test('empty actual data or missing assignee never invents historical ownership', () => {
  const {records}=createRecords();
  const item={musicianId:'M',records:{musician:{}}};
  records.calcTrackDiff(item);
  assert.equal(item.records.musician.assigneeId,undefined);
  delete item.musicianId;
  item.records.musician.recStart='10:00';
  records.calcTrackDiff(item);
  assert.equal(item.records.musician.assigneeId,'');
  assert.equal(item.records.musician.date,undefined);
});

test('recording times immediately updates the linked schedule through layout', () => {
  const { records, calls } = createRecords();
  records.calcTrackDiff({ records: { musician: { recStart: '10:03', recEnd: '10:17' } } });
  assert.equal(calls.resize, 1);
});

for (const [view, stage, other] of [['musician', 'rec', 'edit'], ['project', 'edit', 'rec']]) {
  test(`${stage} recording times update only its own workflow status`, () => {
    const { records } = createRecords({ getViewType: () => view });
    const item = { workflowStatus: { [stage]: 'not-started', [other]: 'completed' }, records: { [view]: { recStart: '10:00' } } };
    records.calcTrackDiff(item);
    assert.equal(item.workflowStatus[stage], 'in-progress');
    item.records[view].recEnd = '10:15';
    records.calcTrackDiff(item);
    assert.equal(item.workflowStatus[stage], 'completed');
    records.clearTrackTime(item);
    assert.equal(item.workflowStatus[stage], 'not-started');
    assert.equal(item.workflowStatus[other], 'completed');
  });
}

test('latest rework controls status even when an older attempt is edited', async () => {
  const { ensureWorkflowLedger, appendWorkLog, setActiveWorkLog } = await import('../app/scripts/utils/workflow-ledger.js');
  const settings = {};
  const item = { id: 'rework', records: { musician: {} } };
  ensureWorkflowLedger(settings, [item], [], { bootstrap: true });
  const old = appendWorkLog(settings, item, 'rec', { recStart: '09:00', recEnd: '10:00', actualDuration: '01:00:00' });
  const latest = appendWorkLog(settings, item, 'rec', { recStart: '11:00' });
  setActiveWorkLog(settings, item, 'rec', old.id);
  const { records } = createRecords({ settings, itemPool: ref([item]) });
  records.saveWorkAttempt(item);
  assert.equal(item.workflowStatus.rec, 'in-progress');
  setActiveWorkLog(settings, item, 'rec', latest.id);
  item.records.musician.recEnd = '11:20';
  records.calcTrackDiff(item);
  assert.equal(item.workflowStatus.rec, 'completed');
  assert.equal(settings.workflow.workParts.find(part => part.stage === 'rec').status, 'completed');
});
