import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateWorkflowContent, preserveWorkflowBackup, createWorkflowContent } from '../app/scripts/utils/workflow-migration.js';

test('migration is lossless, non-mutating and idempotent', () => {
 const old = { unknown: { keep: true }, pool: [{ id:'a', records:{project:{actualDuration:'01:00'}}, splitViews:{musician:{active:false}} }], tasks:[{projectId:'p'},{projectId:'p',musicianId:'m'}], settings:{musicians:[{id:'m',name:'A'},{id:'e',roles:['editor']}]}};
 const before = JSON.stringify(old); const migrated = migrateWorkflowContent(old);
 assert.equal(JSON.stringify(old),before); assert.equal(migrated.schemaVersion,11);
 assert.deepEqual(migrated.tasks.map(x=>x.stage),['edit','rec']);
 assert.equal(migrated.pool[0].editorId,''); assert.equal(migrated.pool[0].records.project.actualDuration,old.pool[0].records.project.actualDuration);
 assert.deepEqual(migrated.settings.musicians.map(x=>x.roles),[['musician'],['editor']]);
 assert.deepEqual(migrateWorkflowContent(migrated),migrated);
 assert.deepEqual(migrated.unknown, old.unknown);
});
test('future schemas and malformed data are refused',()=>{
 assert.throws(()=>migrateWorkflowContent({schemaVersion:12}),/newer/);
 assert.throws(()=>migrateWorkflowContent({pool:{}}),/pool/);
});
test('part migration retains documented legacy part names and manual titles', () => {
  const pool = [
    { id: 'csv', name: 'Violin ２' },
    { id: 'ordinary', name: 'Violin 2', instrumentNameSuffix: ' 2' },
    { id: 'custom', name: 'Opening theme' },
    { id: 'midi', name: 'Custom display', midiSource: { instrumentId: 'I', projectId: 'P', partName: 'Solo' } },
    { id: 'midi-base', name: 'Violin', midiSource: { instrumentId: 'I', projectId: 'P', partName: 'VIOLIN' } },
    { id: 'explicit', name: 'Violin 2', partName: '' },
  ].map(item => ({ instrumentId: 'I', projectId: 'P', ...item }));
  const data = migrateWorkflowContent({ pool, tasks: [], settings: { instruments: [{ id: 'I', name: 'Violin' }] } });
  assert.deepEqual(data.pool.map(item => item.partName), ['Violin ２', '', '', 'Solo', '', '']);
  assert.deepEqual(data.pool.map(item => item.name), pool.map(item => item.name));
  data.settings.instruments[0].name = 'Fiddle';
  assert.deepEqual(migrateWorkflowContent(data).pool.map(item => item.partName), data.pool.map(item => item.partName));
});
test('backup preserves first original for each source and fails closed',()=>{
 const data=new Map();const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
 const original={pool:[{id:'original'}]}; const key=preserveWorkflowBackup(storage,original,'guest');
 preserveWorkflowBackup(storage,{pool:[]},'guest'); assert.deepEqual(JSON.parse(data.get(key)),original);
 assert.throws(()=>preserveWorkflowBackup({getItem:()=>null,setItem:()=>{throw Error('quota');}},original,'guest'),/quota/);
});
test('serialization retains loaded extension fields and schema marker',()=>{
 assert.deepEqual(createWorkflowContent({extension:7},{pool:[],tasks:[],settings:{}}),{extension:7,pool:[],tasks:[],settings:{},schemaVersion:11});
});

test('historical execution owner and stage duration survive later reassignment',()=>{
 const original={pool:[{id:'t',musicianId:'old-musician',editorId:'',musicDuration:'03:00',splitViews:{musician:{musicDuration:'01:00'}},records:{musician:{actualDuration:'10:00'},project:{recStart:'10:00',recEnd:'10:30'}}}],tasks:[]};
 const first=migrateWorkflowContent(original);
 assert.equal(first.pool[0].records.musician.assigneeId,'old-musician');
 assert.equal(first.pool[0].records.musician.musicDuration,'01:00');
 assert.equal(first.pool[0].records.project.assigneeId,'');
 first.pool[0].musicianId='new-musician';first.pool[0].editorId='new-editor';first.pool[0].musicDuration='05:00';
 const next=migrateWorkflowContent(first);
 assert.equal(next.pool[0].records.musician.assigneeId,'old-musician');
 assert.equal(next.pool[0].records.project.assigneeId,'');
 assert.equal(next.pool[0].records.project.musicDuration,'03:00');
});
test('empty records are not assigned historical identity',()=>{
 const data=migrateWorkflowContent({pool:[{records:{musician:{},project:{}}}]});
 assert.deepEqual(data.pool[0].records,{musician:{},project:{}});
});
test('first serialization bootstraps snapshot ledger without mutating runtime state',async()=>{
 const {serializeWorkflowContent}=await import('../app/scripts/utils/workflow-migration.js');
 const settings={},pool=[{id:'new',musicianId:'m',records:{musician:{actualDuration:'10:00'}}}],tasks=[{scheduleId:'s',musicianId:'m'}];
 const saved=serializeWorkflowContent(settings,pool,tasks);
 assert.equal(saved.settings.workflow.workLogs.length,1);
 assert.equal(settings.workflow,undefined);
 assert.equal(saved.settings.workflow.allocations[0].scheduleId,'s');
 const again=serializeWorkflowContent(settings,pool,tasks);
 assert.deepEqual(again,saved);
});
