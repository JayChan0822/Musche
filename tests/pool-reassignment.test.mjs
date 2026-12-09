import test from 'node:test';
import assert from 'node:assert/strict';
import { reassignPoolTask } from '../app/scripts/utils/pool-reassignment.js';
import { ensureWorkflowLedger, linkWorkPart, appendWorkLog, getPartAllocation } from '../app/scripts/utils/workflow-ledger.js';

test('reassigning to another performer cannot duplicate an existing task', () => {
  const settings = { musicians: [{ id: 'M2' }] };
  const task = { id: 'T1', sessionId: 'S1', projectId: 'P', instrumentId: 'I', musicianId: 'M1' };
  const existing = { ...task, id: 'T2', musicianId: 'M2' };
  assert.equal(reassignPoolTask(settings, [task, existing], [], task.id, 'musician', 'M2'), false);
  assert.equal(task.musicianId, 'M1');
  existing.sessionId = 'S2';
  assert.equal(reassignPoolTask(settings, [task, existing], [], task.id, 'musician', 'M2'), true);
  assert.equal(task.musicianId, 'M2');
});

for (const [view,stage,key] of [['musician','rec','musicianId'],['project','edit','editorId']]) {
 test(`${stage} reassignment clears only its allocation and preserves history`,()=>{
  const settings={musicians:[{id:'new',roles:['musician','editor']}]};
  const item={id:'a',musicianId:'old',editorId:'old'};const other={id:'b',musicianId:'old',editorId:'old'};
  const pool=[item,other];const tasks=[{scheduleId:'s',stage}];
  ensureWorkflowLedger(settings,pool,tasks,{bootstrap:true});
  linkWorkPart(settings,item,stage,'s');linkWorkPart(settings,other,stage,'s');
  appendWorkLog(settings,item,stage,{actualDuration:'01:00',assigneeId:'old'},{scheduleId:'s'});
  const logs=JSON.stringify(settings.workflow.workLogs);
  assert.equal(reassignPoolTask(settings,pool,tasks,item.id,view,'new'),true);
  assert.equal(item[key],'new');assert.equal(item[key==='editorId'?'musicianId':'editorId'],'old');
  assert.equal(getPartAllocation(settings,item,stage).scheduleId,null);
  assert.equal(getPartAllocation(settings,other,stage).scheduleId,'s');assert.equal(tasks.length,1);
  assert.equal(JSON.stringify(settings.workflow.workLogs),logs);
  assert.equal(reassignPoolTask(settings,pool,tasks,item.id,view,'new'),false);
  assert.equal(reassignPoolTask(settings,pool,tasks,item.id,view,'missing'),false);
  assert.equal(reassignPoolTask(settings,pool,tasks,item.id,view,'__UNASSIGNED__'),true);
  assert.equal(item[key],'');
 });
}

test('reassignment removes an empty unrecorded booking but never a recorded one', () => {
 for (const recorded of [false,true]) {
  const settings={musicians:[{id:'new',roles:['musician']}]};
  const item={id:'a',musicianId:'old'};const schedules=[{scheduleId:'s',stage:'rec'}];
  ensureWorkflowLedger(settings,[item],schedules,{bootstrap:true});
  linkWorkPart(settings,item,'rec','s');
  if(recorded) appendWorkLog(settings,item,'rec',{recStart:'10:00'},{scheduleId:'s'});
  reassignPoolTask(settings,[item],schedules,'a','musician','new');
  assert.equal(schedules.length,recorded?1:0);
 }
});

test('joins the only matching schedule and rejects ambiguous or invalid destinations', () => {
 const settings={musicians:[{id:'new',roles:['editor']}]};
 const item={id:'a',sessionId:'S',editorId:'old'};
 const tasks=[{scheduleId:'B',sessionId:'S',stage:'edit',editorId:'new',date:'2026-09-28',startTime:'10:00'},
 {scheduleId:'other-stage',sessionId:'S',stage:'rec',musicianId:'new'},
 {scheduleId:'other-session',sessionId:'X',stage:'edit',editorId:'new'}];
 assert.equal(reassignPoolTask(settings,[item],tasks,'a','project','new'),true);
 assert.equal(getPartAllocation(settings,item,'edit').scheduleId,'B');
 item.editorId='old';tasks.push({...tasks[0],scheduleId:'C'});
 assert.equal(reassignPoolTask(settings,[item],tasks,'a','project','new'),false);
 assert.equal(item.editorId,'old');
 assert.equal(reassignPoolTask(settings,[item],tasks,'a','project','new','other-session'),false);
 assert.equal(reassignPoolTask(settings,[item],tasks,'a','project','new','C'),true);
 assert.equal(getPartAllocation(settings,item,'edit').scheduleId,'C');
});

test('multi-schedule drop waits for selection and cancellation leaves source untouched', async () => {
 const { registerScheduleDragDropFeature }=await import('../app/scripts/features/schedule-drag-drop.js');
 for(const chosen of [null,'B2']) {
  const item={id:'a',sessionId:'S',editorId:'old'};
  const settings={musicians:[{id:'new',roles:['editor']}]};
  const tasks=['B1','B2'].map(scheduleId=>({scheduleId,stage:'edit',sessionId:'S',editorId:'new'}));
  let choose,history=0;
  const feature=registerScheduleDragDropFeature({refs:{itemPool:{value:[item]},scheduledTasks:{value:tasks},sidebarTab:{value:'project'},currentSessionId:{value:'S'},pxPerMin:{value:1}},state:{settings},utils:{formatSecs:String},actions:{getDocument:()=>({querySelectorAll:()=>[]}),pushHistory:()=>history++,chooseSchedule:()=>new Promise(resolve=>choose=resolve)}});
  feature.dragStart({dataTransfer:{},target:null},item,'pool');
  const pending=feature.dropToPool({currentTarget:{classList:{remove(){}}},target:{closest:()=>({dataset:{statId:'new'}})}});
  assert.equal(item.editorId,'old');
  feature.handleDragEnd({target:null});
  choose(chosen);await pending;
  assert.equal(item.editorId,chosen?'new':'old');
  assert.equal(history,chosen?1:0);
  if(chosen)assert.equal(getPartAllocation(settings,item,'edit').scheduleId,'B2');
 }
});

test('drop is scoped to the current session and cannot update a track replaced while choosing a booking', async () => {
  const { registerScheduleDragDropFeature } = await import('../app/scripts/features/schedule-drag-drop.js');
  const foreign = { id: 'same', sessionId: 'OTHER', musicianId: 'old' };
  const original = { id: 'same', sessionId: 'CURRENT', musicianId: 'old' };
  const settings = { musicians: [{ id: 'new', roles: ['musician'] }] };
  const refs = {
    itemPool: { value: [foreign, original] },
    scheduledTasks: { value: ['B1', 'B2'].map(scheduleId => ({ scheduleId, stage: 'rec', sessionId: 'CURRENT', musicianId: 'new' })) },
    sidebarTab: { value: 'musician' }, currentSessionId: { value: 'CURRENT' }, pxPerMin: { value: 1 },
  };
  let choose;
  const feature = registerScheduleDragDropFeature({
    refs, state: { settings }, utils: { formatSecs: String },
    actions: { getDocument: () => ({ querySelectorAll: () => [] }), chooseSchedule: () => new Promise(resolve => { choose = resolve; }) },
  });
  const drop = (item) => {
    feature.dragStart({ dataTransfer: {}, target: null }, item, 'pool');
    return feature.dropToPool({ currentTarget: { classList: { remove() {} } }, target: { closest: () => ({ dataset: { statId: 'new' } }) } });
  };
  const pending = drop(original);
  const restored = { ...original };
  refs.itemPool.value = [foreign, restored];
  choose('B1');
  await pending;
  assert.equal(restored.musicianId, 'old');
  assert.equal(foreign.musicianId, 'old');

  const successful = drop(restored);
  choose('B2');
  await successful;
  assert.equal(restored.musicianId, 'new');
  assert.equal(foreign.musicianId, 'old');
  assert.equal(getPartAllocation(settings, restored, 'rec').scheduleId, 'B2');
});

test('reassignment allows distinct parts in both directions and preserves recorded ownership', () => {
  for (const [sourcePart, existingPart] of [['', 'Violin 2'], ['Violin 2', '']]) {
    const settings = { musicians: [{ id: 'A' }, { id: 'B' }], instruments: [{ id: 'I', name: 'Violin' }] };
    const identity = { sessionId: 'S', projectId: 'P', instrumentId: 'I' };
    const source = { ...identity, id: 'source', partName: sourcePart, musicianId: 'A' };
    const existing = { ...identity, id: 'existing', partName: existingPart, musicianId: 'B' };
    const duplicate = { ...identity, id: 'duplicate', partName: sourcePart.toUpperCase(), musicianId: 'A' };
    const pool = [source, existing, duplicate];
    ensureWorkflowLedger(settings, pool, []);
    const record = appendWorkLog(settings, source, 'rec', { actualDuration: '00:12:00' });
    assert.equal(reassignPoolTask(settings, pool, [], source.id, 'musician', 'B'), true);
    assert.equal(reassignPoolTask(settings, pool, [], duplicate.id, 'musician', 'B'), false);
    assert.equal(source.musicianId, 'B');
    assert.equal(record.assigneeId, 'A');
    assert.equal(record.actualDuration, '00:12:00');
  }
});

test('reassignment stress keeps opposite stages, neighboring sessions and recorded attempts isolated', () => {
  const stages = ['rec', 'edit'];
  const sessionIds = ['X', 'Y', 'Z'];
  let seed = 386449;
  const random = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 9) % n;
  };
  for (let run = 0; run < 40; run++) {
    const settings = { musicians: ['A', 'B', 'C'].map(id => ({ id, roles: ['musician', 'editor'] })) };
    const items = sessionIds.flatMap(sessionId => ['T1', 'T2', 'T3'].map(id => ({
      sessionId, id, musicianId: 'A', editorId: 'A', musicDuration: '02:00',
    })));
    const schedules = sessionIds.flatMap(sessionId => stages.flatMap(stage => ['A', 'B', 'C'].map(owner => ({
      sessionId, stage, scheduleId: `${stage}-${owner}`,
      musicianId: stage === 'rec' ? owner : '', editorId: stage === 'edit' ? owner : '',
    }))));
    ensureWorkflowLedger(settings, items, schedules);
    for (const item of items) for (const stage of stages) {
      linkWorkPart(settings, item, stage, `${stage}-A`);
      appendWorkLog(settings, item, stage, { actualDuration: '00:01:00' });
    }
    const logs = JSON.stringify(settings.workflow.workLogs);
    for (let step = 0; step < 110; step++) {
      const item = items[random(items.length)];
      const stage = stages[random(2)];
      const owner = ['A', 'B', 'C', '__UNASSIGNED__'][random(4)];
      const view = stage === 'rec' ? 'musician' : 'project';
      const key = stage === 'rec' ? 'musicianId' : 'editorId';
      const before = items.map(entry => stages.map(phase => [
        getPartAllocation(settings, entry, phase)?.scheduleId ?? null,
        phase === 'rec' ? entry.musicianId : entry.editorId,
      ]));
      const destination = schedules.find(block => block.sessionId === item.sessionId && block.stage === stage && block[key] === owner);
      const nextOwner = owner === '__UNASSIGNED__' ? '' : owner;
      const changed = item[key] !== nextOwner;
      assert.equal(reassignPoolTask(settings, items, schedules, item.id, view, owner, undefined, item.sessionId), changed);
      if (changed) before[items.indexOf(item)][stages.indexOf(stage)] = [destination?.scheduleId ?? null, nextOwner];
      const current = items.map(entry => stages.map(phase => [
        getPartAllocation(settings, entry, phase)?.scheduleId ?? null,
        phase === 'rec' ? entry.musicianId : entry.editorId,
      ]));
      assert.deepEqual(current, before, `run=${run} step=${step}`);
      assert.equal(JSON.stringify(settings.workflow.workLogs), logs);
      assert.ok(settings.workflow.allocations.every(link => link.scheduleId == null ||
        schedules.some(block => block.sessionId === link.sessionId && block.stage === link.stage && block.scheduleId === link.scheduleId)));
    }
  }
});
