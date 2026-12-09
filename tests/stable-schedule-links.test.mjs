import test from 'node:test';
import assert from 'node:assert/strict';
import { reactive, ref } from 'vue';
import { ensureWorkflowLedger, getPartAllocation, linkWorkPart, appendWorkLog } from '../app/scripts/utils/workflow-ledger.js';
import { getTrackListSectionIndex, projectItemSection, allocateNewSchedule, resolveItemSchedule, unlinkSchedule } from '../app/scripts/utils/stable-schedule.js';
import { registerScheduleTaskActivationFeature } from '../app/scripts/features/schedule-task-activation.js';
import { getScheduleSplitPoint } from '../app/scripts/utils/schedule-split-point.js';
import { registerScheduleDeletionFeature } from '../app/scripts/features/schedule-deletion.js';
import { registerScheduleFeature } from '../app/scripts/features/schedule.js';
import { peekItemSplitState, setItemSplitState } from '../app/scripts/utils/split-state.js';
const fixture = () => {
  const pool = ['a', 'b'].map((id, sectionIndex) => ({id,musicianId:'M',editorId:'E',sessionId:'S',musicDuration:'01:00',sectionIndex,records:{musician:{}}}));
  const blocks = ['A','B'].map((scheduleId,i) => ({scheduleId,stage:'rec',sessionId:'S',musicianId:'M',date:`2026-09-${28+i}`,startTime:'10:00',estDuration:'01:00:00'}));
  const settings = {}; ensureWorkflowLedger(settings,pool,blocks,{bootstrap:true});
  return {pool,blocks,settings};
};
test('calendar reordering changes section projection without moving allocated contents', () => {
  const {settings,pool,blocks}=fixture(); blocks[0].date='2026-09-30'; blocks.reverse();
  assert.equal(projectItemSection(settings,pool[0],'musician',blocks),1);
  assert.equal(projectItemSection(settings,pool[1],'musician',blocks),0);
  assert.equal(getPartAllocation(settings,pool[0],'rec').scheduleId,'A');
});

test('calendar split markers follow live allocations and remain scoped to the stage and session', () => {
  const { settings, pool, blocks } = fixture();
  const state = { settings: reactive(settings) };
  const refs = { itemPool: ref(pool), scheduledTasks: ref(blocks) };
  const { hasScheduleSplit } = registerScheduleFeature({ refs, state, utils: {}, actions: {} });
  assert.equal(hasScheduleSplit(blocks[0]), false);
  setItemSplitState(refs.itemPool.value[0], 'musician', { splitTag: 'Part 1' });
  assert.equal(hasScheduleSplit(blocks[0]), true);
  assert.equal(hasScheduleSplit({ ...blocks[0], stage: 'edit' }), false);
  assert.equal(hasScheduleSplit({ ...blocks[0], sessionId: 'OTHER' }), false);
  assert.equal(hasScheduleSplit({ ...blocks[0], isCalendarEvent: true }), false);
  linkWorkPart(state.settings, pool[0], 'rec', 'B');
  assert.equal(hasScheduleSplit(blocks[0]), false);
  assert.equal(hasScheduleSplit(blocks[1]), true);
});
test('v11 unassigned content never falls back to section zero', () => {
  const {settings,pool,blocks}=fixture(); linkWorkPart(settings,pool[0],'rec',null);
  pool[0].sectionIndex=0;
  assert.equal(resolveItemSchedule(settings,pool[0],'musician',blocks),null);
  assert.equal(projectItemSection(settings,pool[0],'musician',blocks),-1);
});
test('new aggregate binds only unassigned active work in its session and stage', () => {
  const {settings,pool,blocks}=fixture(); unlinkSchedule(settings,pool,blocks[0]);
  const next={...blocks[0],scheduleId:'NEW'};
  allocateNewSchedule(settings,[...pool,{id:'OTHER',sessionId:'OTHER',musicianId:'M'}],next);
  assert.equal(getPartAllocation(settings,pool[0],'rec').scheduleId,'NEW');
  assert.equal(getPartAllocation(settings,pool[1],'rec').scheduleId,'B');
  assert.equal(getPartAllocation(settings,pool[0],'edit'),null);
});
test('delete block unassigns only its content and preserves independent actual logs', () => {
  const {settings,pool,blocks}=fixture();
  appendWorkLog(settings,pool[0],'rec',{actualDuration:'00:10:00'},{scheduleId:'A'});
  const refs={itemPool:ref(pool),scheduledTasks:ref(blocks),currentSessionId:ref('S'),sidebarTab:ref('musician'),trackListData:ref({taskRef:blocks[0]}),showTrackList:ref(true)};
  registerScheduleDeletionFeature({refs,state:{settings},actions:{pushHistory(){},autoUpdateEfficiency(){}}}).deleteCurrentSchedule();
  assert.equal(getPartAllocation(settings,pool[0],'rec')?.scheduleId,null);
  assert.equal(getPartAllocation(settings,pool[1],'rec').scheduleId,'B');
  assert.equal(settings.workflow.workLogs.length,1);
  assert.equal(settings.workflow.workLogs[0].scheduleId,'A');
});

test('deleting a split booking can return a whole track to its original booking after a move', () => {
  const { settings, pool, blocks } = fixture();
  blocks[1].splitFromScheduleId = 'A';
  const track = pool[0];
  linkWorkPart(settings, track, 'rec', blocks[1].scheduleId, [blocks[0].scheduleId]);
  appendWorkLog(settings, track, 'rec', { actualDuration: '00:10:00' }, { scheduleId: 'B' });
  const refs = {
    itemPool: ref(pool), scheduledTasks: ref(blocks), currentSessionId: ref('S'),
    trackListData: ref({ taskRef: blocks[1] }), showTrackList: ref(true),
  };
  registerScheduleFeature({ refs, state: { settings }, utils: {}, actions: {} }).cleanupEmptySchedules();
  assert.deepEqual(refs.scheduledTasks.value.map(block => block.scheduleId), ['A', 'B'], 'keep the empty original while the split block exists');

  const reopened = [];
  let snapshots = 0;
  const feature = registerScheduleDeletionFeature({
    refs, state: { settings },
    actions: { pushHistory: () => { snapshots++; }, openTrackListForTask: block => reopened.push(block.scheduleId) },
  });
  feature.deleteCurrentSchedule();
  assert.deepEqual(refs.scheduledTasks.value.map(block => block.scheduleId), ['A']);
  assert.equal(getPartAllocation(settings, track, 'rec').scheduleId, 'A');
  assert.equal(getPartAllocation(settings, pool[1], 'rec').scheduleId, 'A');
  assert.equal(settings.workflow.workLogs[0].scheduleId, 'B', 'actuals retain where they were recorded');
  assert.deepEqual(reopened, ['A']);
  assert.equal(snapshots, 1);
});

test('deleting a legacy split booking returns a recorded part as its own track', () => {
  const { settings, pool, blocks } = fixture();
  blocks[1].date = blocks[0].date;
  blocks[1].startTime = '11:00';
  setItemSplitState(pool[1], 'musician', { splitFromId: 'a', splitTag: 'Part 2' });
  appendWorkLog(settings, pool[1], 'rec', { actualDuration: '00:05:00' }, { scheduleId: 'B' });
  const refs = {
    itemPool: ref(pool), scheduledTasks: ref(blocks),
    trackListData: ref({ taskRef: blocks[1] }), showTrackList: ref(true),
  };
  const feature = registerScheduleDeletionFeature({
    refs, state: { settings },
    actions: { pushHistory() {}, restoreSplitTime: () => assert.fail('an actual work log requires keeping the part') },
  });
  feature.deleteCurrentSchedule();
  assert.deepEqual(refs.itemPool.value.map(item => item.id), ['a', 'b']);
  assert.equal(peekItemSplitState(pool[1], 'musician').splitFromId, 'a');
  assert.equal(getPartAllocation(settings, pool[1], 'rec').scheduleId, 'A');
  assert.equal(settings.workflow.workLogs[0].scheduleId, 'B');
});
test('splitting calendar block retains identity and all prior contents on first half', () => {
  const {settings,pool,blocks}=fixture();
  const refs={scheduledTasks:ref(blocks),itemPool:ref(pool),pxPerMin:ref(1)};
  registerScheduleTaskActivationFeature({refs,state:{settings},utils:{parseTime:()=>3600,formatSecs:s=>String(s)},actions:{getNow:()=>99,pushHistory(){}}})
    .handleTaskDblClick({metaKey:true,clientY:30,currentTarget:{getBoundingClientRect:()=>({top:0})}},blocks[0]);
  assert.ok(refs.scheduledTasks.value.some(b=>b.scheduleId==='A'));
  assert.equal(getPartAllocation(settings,pool[0],'rec').scheduleId,'A');
  assert.equal(refs.scheduledTasks.value.find(b=>b.scheduleId==='A').estDuration,'1800');
});

test('the split point follows clock quarters for a block with an off-grid start', () => {
  assert.deepEqual(getScheduleSplitPoint('09:07', 3600, 0), { offsetMinutes: 8, time: '09:15' });
  assert.deepEqual(getScheduleSplitPoint('09:07', 3600, 13), { offsetMinutes: 8, time: '09:15' });
  assert.deepEqual(getScheduleSplitPoint('09:07', 3600, 17), { offsetMinutes: 23, time: '09:30' });
  assert.deepEqual(getScheduleSplitPoint('09:07', 3600, 59), { offsetMinutes: 53, time: '10:00' });
  assert.equal(getScheduleSplitPoint('09:00', 900, 8), null);
});

test('a populated TrackList refreshes its booking references immediately after a split', () => {
  const { settings, pool, blocks } = fixture();
  const original = blocks[0];
  const refs = {
    scheduledTasks: ref([original]), itemPool: ref(pool), pxPerMin: ref(1), currentSessionId: ref('S'),
    trackListData: ref({ taskRef: original, items: [pool[0]], schedules: [original], totalSections: 1 }),
    showTrackList: ref(true),
  };
  const feature = registerScheduleTaskActivationFeature({
    refs, state: { settings }, utils: { parseTime: () => 3600, formatSecs: String },
    actions: { getNow: () => 99 },
  });
  feature.handleTaskDblClick({ metaKey: true, clientY: 30, currentTarget: { getBoundingClientRect: () => ({ top: 0 }) } }, original);
  assert.deepEqual(refs.trackListData.value.schedules.map(block => [block.startTime, block.estDuration]), [
    ['10:00', '1800'], ['10:30', '1800'],
  ]);
  assert.equal(refs.trackListData.value.totalSections, 2);
  assert.equal(refs.trackListData.value.taskRef, refs.scheduledTasks.value[0]);
  assert.deepEqual(refs.trackListData.value.items.map(item => item.id), ['a']);
  assert.equal(getPartAllocation(settings, pool[0], 'rec').scheduleId, 'A');
});
test('cleanup after calendar reorder uses allocations and never reassigns to a neighbor', () => {
  const {settings,pool,blocks}=fixture(); blocks[0].date='2026-10-01';
  linkWorkPart(settings,pool[1],'rec',null);
  const refs={scheduledTasks:ref(blocks),itemPool:ref(pool),currentSessionId:ref('S')};
  registerScheduleFeature({refs,state:{settings},utils:{},actions:{}}).cleanupEmptySchedules();
  assert.deepEqual(refs.scheduledTasks.value.map(b=>b.scheduleId),['A']);
  assert.equal(getPartAllocation(settings,pool[0],'rec').scheduleId,'A');
});

test('saved v11 snapshot preserves reordered and canceled links on restore', async () => {
  const { serializeWorkflowContent, migrateWorkflowContent } = await import('../app/scripts/utils/workflow-migration.js');
  const {settings,pool,blocks}=fixture();
  blocks[0].date='2026-10-01'; linkWorkPart(settings,pool[1],'rec',null);
  pool[0].sectionIndex=0; pool[1].sectionIndex=0;
  const restored=migrateWorkflowContent(JSON.parse(JSON.stringify(serializeWorkflowContent(settings,pool,blocks))));
  const sorted=restored.tasks.sort((a,b)=>a.date.localeCompare(b.date));
  assert.equal(projectItemSection(restored.settings,restored.pool[0],'musician',sorted),1);
  assert.equal(projectItemSection(restored.settings,restored.pool[1],'musician',sorted),-1);
  assert.equal(getPartAllocation(restored.settings,restored.pool[0],'rec').scheduleId,'A');
});

test('resizing from actuals isolates booking IDs shared by different sessions', async () => {
  const { createTrackListLayout } = await import('../app/scripts/features/track-list-layout.js');
  const { parseTime } = await import('../app/scripts/utils/time.js');
  const { formatSecs } = await import('../app/scripts/utils/format.js');
  const { settings, pool, blocks } = fixture();
  const active = blocks[0];
  const foreign = { ...active, sessionId: 'OTHER' };
  appendWorkLog(settings, pool[0], 'rec', { recStart: '10:30', recEnd: '10:50' },
    { scheduleId: 'A', date: active.date });
  const layout = createTrackListLayout({
    trackListData: ref({ schedules: [active], items: [pool[0]] }),
    scheduledTasks: ref([foreign, active]), settings, parseTime, formatSecs,
    getViewType: () => 'musician', pushHistory() {}, openAlertModal() {},
  });
  layout.autoResizeScheduleByRecords();
  assert.equal(foreign.startTime, '10:00');
  assert.equal(active.startTime, '10:30');
});

test('resizing a booking includes actuals for tracks since reassigned elsewhere', async () => {
  const { createTrackListLayout } = await import('../app/scripts/features/track-list-layout.js');
  const { parseTime } = await import('../app/scripts/utils/time.js');
  const { formatSecs } = await import('../app/scripts/utils/format.js');
  const { settings, pool, blocks } = fixture();
  const active = blocks[0];
  appendWorkLog(settings, pool[0], 'rec', { recStart: '10:30', recEnd: '10:50' },
    { scheduleId: 'A', date: active.date });
  linkWorkPart(settings, pool[0], 'rec', 'B');
  const layout = createTrackListLayout({
    trackListData: ref({ schedules: [active], items: [] }),
    scheduledTasks: ref(blocks), settings, parseTime, formatSecs,
    getViewType: () => 'musician', pushHistory() {}, openAlertModal() {},
  });
  layout.autoResizeScheduleByRecords();
  assert.equal(active.startTime, '10:30');
  assert.equal(active.estDuration, '00:20:00');
});

test('an actual session that overlaps the next booking can be recorded without changing its planned time', async () => {
  const { createTrackListLayout } = await import('../app/scripts/features/track-list-layout.js');
  const { parseTime, timeToMinutes } = await import('../app/scripts/utils/time.js');
  const { formatSecs } = await import('../app/scripts/utils/format.js');
  const { settings, pool, blocks } = fixture();
  blocks[1].date = blocks[0].date;
  blocks[1].startTime = '11:00';
  const log = appendWorkLog(settings, pool[0], 'rec', { recStart: '10:30', recEnd: '11:30' },
    { scheduleId: 'A', date: blocks[0].date });
  const refs = { scheduledTasks: ref(blocks), currentSessionId: ref('S') };
  const alerts = [];
  const { checkOverlap } = registerScheduleFeature({ refs, state: { settings }, utils: { parseTime, timeToMinutes }, actions: {} });
  const layout = createTrackListLayout({
    ...refs, trackListData: ref({ schedules: blocks, items: pool }),
    settings, parseTime, formatSecs, checkOverlap, getViewType: () => 'musician',
    pushHistory() {}, openAlertModal: title => alerts.push(title),
  });
  layout.autoResizeScheduleByRecords();
  assert.equal(blocks[0].startTime, '10:00');
  assert.equal(settings.workflow.workLogs[0], log);
  assert.deepEqual(alerts, ['日程时间冲突']);
});
test('explicit schedule resize reads all attempts only on the selected block date', async () => {
  const { createTrackListLayout } = await import('../app/scripts/features/track-list-layout.js');
  const {settings,pool,blocks}=fixture();
  appendWorkLog(settings,pool[0],'rec',{recStart:'10:15',recEnd:'10:30'},{scheduleId:'A',date:blocks[0].date});
  appendWorkLog(settings,pool[0],'rec',{recStart:'10:45',recEnd:'11:00'},{scheduleId:'A',date:blocks[0].date});
  appendWorkLog(settings,pool[0],'rec',{recStart:'08:00',recEnd:'18:00'},{scheduleId:'A',date:'2026-10-01'});
  appendWorkLog(settings,pool[0],'rec',{recStart:'07:00',recEnd:'20:00'},{scheduleId:'OTHER',date:blocks[0].date});
  const tasks=ref(blocks);
  const layout=createTrackListLayout({settings,scheduledTasks:tasks,trackListData:ref({items:pool,schedules:blocks}),getViewType:()=> 'musician',formatSecs:s=>String(s)});
  layout.autoResizeScheduleByRecords(true);
  assert.equal(tasks.value[0].startTime,'10:15');
  assert.equal(tasks.value[0].estDuration,'2700');
});
test('history fallback rebuilds canonical sections and excludes canceled rows after undo/redo', async () => {
  const { registerHistoryFeature } = await import('../app/scripts/features/history.js');
  const {settings,pool,blocks}=fixture();
  const refs={itemPool:ref(pool),scheduledTasks:ref(blocks),history:ref([]),historyIndex:ref(-1),showTrackList:ref(true),currentSessionId:ref('S'),trackListData:ref({taskRef:blocks[0],schedules:blocks,items:pool})};
  const history=registerHistoryFeature({refs,state:{settings},actions:{isItemVisibleForView:()=>true,syncItemsForView(){}}});
  history.pushHistory();
  refs.scheduledTasks.value[0].date='2026-10-01'; linkWorkPart(settings,pool[1],'rec',null); history.pushHistory();
  const sections = () => refs.trackListData.value.items.map(item => [item.id,
    getTrackListSectionIndex(settings, item, 'musician', refs.trackListData.value.schedules)]);
  history.undo();
  assert.deepEqual(sections(), [['a',0],['b',1]]);
  history.redo();
  assert.deepEqual(refs.trackListData.value.schedules.map(block=>block.scheduleId),['B','A']);
  assert.deepEqual(sections(), [['a',1]]);
  assert.equal(refs.trackListData.value.currentSectionIndex,1);
});
test('automatic cleanup and prune preserve unallocated blocks referenced by historical work', () => {
  const {settings,pool,blocks}=fixture();
  appendWorkLog(settings,pool[0],'rec',{actualDuration:'00:10:00'},{scheduleId:'A',date:blocks[0].date});
  unlinkSchedule(settings,pool,blocks[0]);
  const refs={scheduledTasks:ref(blocks),itemPool:ref(pool),currentSessionId:ref('S'),sidebarTab:ref('musician'),showTrackList:ref(true),trackListData:ref({schedules:blocks,items:pool,totalSections:2,currentSectionIndex:0})};
  const schedule=registerScheduleFeature({refs,state:{settings},utils:{},actions:{}});
  schedule.cleanupEmptySchedules(); schedule.pruneEmptySchedules();
  assert.deepEqual(refs.scheduledTasks.value.map(b=>b.scheduleId),['A','B']);
  assert.equal(getPartAllocation(settings,pool[0],'rec').scheduleId,null);
  assert.equal(getPartAllocation(settings,pool[1],'rec').scheduleId,'B');
});

test('indexed cleanup preserves other sessions and historical empty blocks', () => {
 const {settings,pool,blocks}=fixture();
 appendWorkLog(settings,pool[0],'rec',{recStart:'10:00'},{scheduleId:'A',date:blocks[0].date});
 const refs={itemPool:ref([]),scheduledTasks:ref([...blocks,{...blocks[0],scheduleId:'OTHER',sessionId:'OTHER'}]),currentSessionId:ref('S')};
 registerScheduleFeature({refs,state:{settings},utils:{},actions:{}}).cleanupEmptySchedules();
 assert.deepEqual(refs.scheduledTasks.value.map(block=>block.scheduleId),['A','OTHER']);
});
