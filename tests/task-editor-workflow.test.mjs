import test from 'node:test';
import assert from 'node:assert/strict';
import { registerTaskEditorFeature } from '../app/scripts/features/task-editor.js';
import { getConnectedSplitItemIds } from '../app/scripts/utils/split-state.js';
function harness(view) {
 const item={id:'T',musicianId:'M',editorId:'E',musicDuration:'00:03:00',ratio:20,workflowStatus:{rec:'completed',edit:'not-started'}};
 const refs={itemPool:{value:[item]},scheduledTasks:{value:[{templateId:'T',stage:'rec',estDuration:'REC'}, {templateId:'T',stage:'edit',estDuration:'EDIT'}]},editingItem:{value:{}},editingSource:{value:''},showEditor:{value:false},sidebarTab:{value:view},trackListData:{value:{}}};
 const calls=[],syncs=[],alerts=[];
 const f=registerTaskEditorFeature({refs,split:{ensureItemSplitViews(){},normalizeSplitViewType:x=>x,getSplitViewState:()=>({}),setItemSplitState(){},syncLegacySplitFields(){},rebalanceSplitFamilyDuration:()=>({ok:true}),syncFamilyLegacyFields(){},syncFamilySharedIdentity(){},syncFamilyOrchestration(){},syncFamilyTotalDuration(){},syncScheduledDurationsFromFamily:(_item,stage)=>syncs.push(stage),getConnectedSplitItemIds},utils:{calculateEstTime:(_duration,ratio)=>String(ratio),getDefaultRatio:(id,stage)=>{calls.push([id,stage]);return stage==='project'?8:15}},actions:{pushHistory(){},autoUpdateEfficiency(){},checkCanDeleteSplit:()=>true,cleanupEmptySchedules(){},openAlertModal:title=>alerts.push(title)}});
 return {f,refs,calls,syncs,item,alerts};
}
for(const [view,id,ratio] of [['musician','M',15],['project','E',8]]) test(`editing ${view} selects its own estimate and preserves the other stage schedule`,()=>{
 const {f,refs,item,calls,syncs}=harness(view);f.openEditModal(item,'pool'); assert.equal(refs.editingItem.value.ratio,ratio); assert.deepEqual(calls.at(-1),[id,view]);
 refs.editingItem.value.workflowStatus.edit='in-progress';f.saveEdit();
 assert.equal(refs.itemPool.value[0].workflowStatus.rec,'completed');assert.equal(refs.itemPool.value[0].workflowStatus.edit,'in-progress');
 assert.equal(refs.scheduledTasks.value[view==='musician'?1:0].estDuration,view==='musician'?'EDIT':'REC'); assert.deepEqual(syncs,[view]);
});

test('saving a pool item repairs the instrument in its linked calendar copies', () => {
  const { f, refs, item } = harness('musician');
  item.instrumentId = 'CURRENT';
  const unrelated = { templateId: item.id, sessionId: 'OTHER', stage: 'rec', instrumentId: 'OTHER' };
  refs.scheduledTasks.value.push(unrelated);
  refs.scheduledTasks.value[1].instrumentId = 'OLD';
  f.openEditModal(item, 'pool');
  f.saveEdit();
  assert.deepEqual(refs.scheduledTasks.value.map(task => task.instrumentId), ['CURRENT', 'CURRENT', 'OTHER']);
  assert.equal(refs.scheduledTasks.value[2], unrelated);
});

test('opening the editor from a REC display row preserves the stored global Skip flag', () => {
  const { f, refs, item } = harness('musician');
  item.workflowStatus = { rec: 'not-required', edit: 'in-progress' };
  f.openEditModal({ ...item, isSkipped: true }, 'pool');
  assert.equal(Boolean(refs.editingItem.value.isSkipped), false);
  f.saveEdit();
  assert.equal(Boolean(refs.itemPool.value[0].isSkipped), false);
  assert.equal(refs.itemPool.value[0].workflowStatus.edit, 'in-progress');
});

test('deleting a pool item preserves same-ID tasks and schedules in another session', async () => {
  const { f, refs, item } = harness('musician');
  const otherItem = { ...item, sessionId: 'OTHER' };
  const otherSchedule = { templateId: item.id, sessionId: 'OTHER', stage: 'rec' };
  refs.itemPool.value.push(otherItem);
  refs.scheduledTasks.value.push(otherSchedule);
  f.openEditModal(item, 'pool');
  await f.deleteEditingItem();
  assert.deepEqual(refs.itemPool.value, [otherItem]);
  assert.deepEqual(refs.scheduledTasks.value, [otherSchedule]);
});

test('pool edits reject a duplicate assignment without changing either task', () => {
  const { f, refs, item, alerts } = harness('musician');
  Object.assign(item, { projectId: 'P', instrumentId: 'I', sessionId: 'ACTIVE' });
  refs.itemPool.value.push({ ...item, id: 'T2', musicianId: 'M2' });
  f.openEditModal(item, 'pool');
  refs.editingItem.value.musicianId = 'M2';
  f.saveEdit();
  assert.equal(refs.showEditor.value, true);
  assert.deepEqual(refs.itemPool.value.map(task => task.musicianId), ['M', 'M2']);
  assert.deepEqual(alerts, ['已创建任务']);
});

test('pool edits allow a reassignment shared only with its split family and a different session', () => {
  const { f, refs, item, alerts } = harness('musician');
  Object.assign(item, { projectId: 'P', instrumentId: 'I', sessionId: 'ACTIVE' });
  refs.itemPool.value.push(
    { ...item, id: 'PART', musicianId: 'M2', splitFromId: item.id },
    { ...item, id: 'T', musicianId: 'M2', sessionId: 'OTHER' },
  );
  f.openEditModal(item, 'pool');
  refs.editingItem.value.musicianId = 'M2';
  f.saveEdit();
  assert.equal(refs.itemPool.value[0].musicianId, 'M2');
  assert.equal(refs.showEditor.value, false);
  assert.deepEqual(alerts, []);
});
