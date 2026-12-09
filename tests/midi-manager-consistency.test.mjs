import assert from 'node:assert/strict';
import test from 'node:test';
import { reactive, ref } from 'vue';

import { registerMidiManagerFeature } from '../app/scripts/features/midi-manager.js';
import { peekItemSplitState } from '../app/scripts/utils/split-state.js';

function createManager() {
  const task = (id, name, musicDuration, sessionId = 'ACTIVE') => ({
    id, name, musicDuration, sessionId, projectId: 'P', instrumentId: 'I',
    ratios: { musician: 12, project: 4 },
  });
  const settings = reactive({
    instruments: [{ id: 'I', name: 'Violin' }], musicians: [], projects: [{ id: 'P', midiData: { I: [
      { name: 'Violin 1', duration: '01:00' }, { name: 'Violin 2', duration: '02:00' },
    ] } }],
  });
  const refs = {
    managingProject: ref(settings.projects[0]), itemPool: ref([]), scheduledTasks: ref([]),
    showMidiManager: ref(false), currentSessionId: ref('ACTIVE'), isMobile: ref(false),
    newItem: reactive({}), showMobileTaskInput: ref(false),
  };
  const manager = registerMidiManagerFeature({
    refs, state: { settings },
    utils: { calculateEstTime: (duration, ratio) => `${duration} x ${ratio}`, getNameById: () => 'Violin' },
    actions: { pushHistory() {} },
  });
  return { refs, settings, manager, task };
}

test('MIDI edits match the source part across reordered tasks and leave other sessions intact', () => {
  const { refs, manager, task } = createManager();
  const foreign = task('T1', 'Violin 1', '06:00', 'OTHER');
  const samePartWithCustomName = {
    ...task('T3', 'Overdub', '01:00'),
    midiSource: { projectId: 'P', instrumentId: 'I', partName: 'Violin 1' },
  };
  refs.itemPool.value = [task('T2', 'Violin 2', '02:00'), task('T1', 'Violin 1', '01:00'), samePartWithCustomName, foreign];
  refs.scheduledTasks.value = [
    { sessionId: 'ACTIVE', templateId: 'T1', stage: 'rec', musicDuration: '01:00' },
    { sessionId: 'ACTIVE', templateId: 'T1', stage: 'edit', musicDuration: '01:00' },
    { sessionId: 'OTHER', templateId: 'T1', stage: 'rec', musicDuration: '06:00' },
  ];
  manager.updateMidiDuration('I', 0, '03:00');
  assert.equal(refs.managingProject.value.midiData.I[0].duration, '03:00');
  assert.deepEqual(refs.itemPool.value.map(item => item.musicDuration), ['02:00', '03:00', '03:00', '06:00']);
  assert.equal(peekItemSplitState(refs.itemPool.value[1], 'project').estDuration, '03:00 x 4');
  assert.deepEqual(refs.scheduledTasks.value.map(item => item.musicDuration), ['03:00', '03:00', '06:00']);
  assert.deepEqual(refs.scheduledTasks.value.map(item => item.estDuration), ['03:00 x 12', '03:00 x 4', undefined]);
});

test('changing a MIDI reference leaves already split allocations and ambiguous duplicate names intact', () => {
  const { refs, manager, task } = createManager();
  refs.itemPool.value = [
    task('T1', 'Violin 1', '00:30'),
    { ...task('PART', 'Violin 1', '00:30'), splitFromId: 'T1' },
    task('T2', 'Violin 2', '02:00'),
  ];
  manager.updateMidiDuration('I', 0, '03:00');
  assert.equal(refs.managingProject.value.midiData.I[0].duration, '03:00');
  assert.deepEqual(refs.itemPool.value.map(item => item.musicDuration), ['00:30', '00:30', '02:00']);
  refs.managingProject.value.midiData.I.push({ name: 'Violin 2', duration: '04:00' });
  manager.updateMidiDuration('I', 1, '05:00');
  assert.equal(refs.managingProject.value.midiData.I[1].duration, '05:00');
  assert.equal(refs.itemPool.value[2].musicDuration, '02:00');
});
