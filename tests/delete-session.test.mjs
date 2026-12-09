import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteSessionData } from '../app/scripts/utils/delete-session.js';
import { ensureWorkflowLedger, appendWorkLog, linkWorkPart } from '../app/scripts/utils/workflow-ledger.js';
import { registerHistoryFeature } from '../app/scripts/features/history.js';
import { migrateWorkflowContent, serializeWorkflowContent } from '../app/scripts/utils/workflow-migration.js';

test('session deletion cascades through ledger and exclusive projects, retaining shared resources', () => {
 const settings={sessions:[{id:'A'},{id:'B'}],projects:[{id:'exclusive'},{id:'shared'},{id:'unused'}],musicians:[{id:'M'}],instruments:[{id:'I'}]};
 const pool=[{id:'a',sessionId:'A',projectId:'exclusive'},{id:'b',sessionId:'A',projectId:'shared'},{id:'c',sessionId:'B',projectId:'shared'}];
 const tasks=[{scheduleId:'a',sessionId:'A'},{scheduleId:'b',sessionId:'B'}];
 ensureWorkflowLedger(settings,pool,tasks,{bootstrap:true});
 appendWorkLog(settings,pool[0],'rec',{actualDuration:'10:00'});
 const result=deleteSessionData(settings,pool,tasks,'A');
 assert.deepEqual(result.pool.map(x=>x.id),['c']);assert.deepEqual(result.tasks.map(x=>x.scheduleId),['b']);
 assert.deepEqual(settings.projects.map(x=>x.id),['shared','unused']);
 for(const name of ['baseTasks','stageWorks','workParts','workLogs','allocations']) assert.ok(settings.workflow[name].every(x=>x.sessionId!=='A'));
 assert.equal(settings.musicians.length,1);assert.equal(settings.instruments.length,1);
 assert.equal(deleteSessionData(settings,result.pool,result.tasks,'B'),null);
});

test('session deletion stress preserves shared data and restores ledger records on undo', () => {
  const ids = ['A', 'B', 'C', 'D'];
  let seed = 65807;
  const random = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const ref = value => ({ value });
  for (let run = 0; run < 20; run++) {
    const settings = {
      sessions: ids.map(id => ({ id })),
      projects: [{ id: 'SHARED' }, ...ids.map(id => ({ id: `P-${id}`, sessionId: id }))],
    };
    const pool = ids.flatMap(sessionId => [
      { id: 'same-id', sessionId, projectId: `P-${sessionId}`, musicianId: 'M' },
      { id: 'shared-task', sessionId, projectId: 'SHARED', musicianId: 'M' },
    ]);
    const bookings = ids.map(sessionId => ({ scheduleId: 'same-booking', sessionId, stage: 'rec', musicianId: 'M' }));
    ensureWorkflowLedger(settings, pool, bookings);
    pool.forEach(item => {
      linkWorkPart(settings, item, 'rec', 'same-booking');
      appendWorkLog(settings, item, 'rec', { actualDuration: '00:03:00' });
    });
    const refs = {
      itemPool: ref(pool), scheduledTasks: ref(bookings), currentSessionId: ref('A'),
      showTrackList: ref(false), trackListData: ref({}), history: ref([]), historyIndex: ref(0),
    };
    const history = registerHistoryFeature({ refs, state: { settings }, actions: {} });
    history.resetHistory();
    for (let step = 0; step < 50; step++) {
      const before = settings.sessions.map(({ id }) => id);
      switch (random(4)) {
        case 0: {
          const selected = before[random(before.length)];
          const result = deleteSessionData(settings, refs.itemPool.value, refs.scheduledTasks.value, selected);
          if (result) {
            refs.itemPool.value = result.pool;
            refs.scheduledTasks.value = result.tasks;
            if (refs.currentSessionId.value === selected) refs.currentSessionId.value = settings.sessions[0].id;
            history.pushHistory();
          }
          break;
        }
        case 1: history.undo(); break;
        case 2: history.redo(); break;
        case 3: {
          const restored = migrateWorkflowContent(serializeWorkflowContent(settings, refs.itemPool.value, refs.scheduledTasks.value));
          Object.assign(settings, restored.settings);
          refs.itemPool.value = restored.pool;
          refs.scheduledTasks.value = restored.tasks;
          break;
        }
      }
      const active = settings.sessions.map(({ id }) => id);
      assert.ok(active.length && active.includes(refs.currentSessionId.value));
      assert.deepEqual(refs.scheduledTasks.value.map(row => row.sessionId), active);
      assert.deepEqual(settings.projects.map(row => row.id), ['SHARED', ...active.map(id => `P-${id}`)]);
      for (const sessionId of ids) {
        const count = active.includes(sessionId) ? 2 : 0;
        assert.equal(refs.itemPool.value.filter(row => row.sessionId === sessionId).length, count);
        assert.equal(settings.workflow.workLogs.filter(row => row.sessionId === sessionId).length, count);
        assert.equal(settings.workflow.allocations.filter(row => row.sessionId === sessionId).length, count);
      }
    }
  }
});
