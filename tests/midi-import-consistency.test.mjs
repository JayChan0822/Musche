import assert from 'node:assert/strict';
import test from 'node:test';
import { reactive, ref, nextTick } from 'vue';
import JZZ from 'jzz';
import installJzzSmf from 'jzz-midi-smf';
import * as midiUtils from '../app/scripts/utils/midi.js';
import { formatSecs } from '../app/scripts/utils/format.js';
import { registerImportMidiFeature } from '../app/scripts/features/import-midi.js';

globalThis.FileReader ??= class {};

function captureReads(t) {
  const reads = [];
  t.mock.method(globalThis, 'FileReader', function () {
    this.readAsText = this.readAsBinaryString = () => reads.push(this);
  });
  return reads;
}

function midiHarness(overrides = {}) {
  const settings = reactive({
    instruments: [{ id: 'I', name: 'Violin', group: 'Strings' }],
    projects: [{ id: 'P', midiData: {} }, { id: 'Q', midiData: {} }],
  });
  const refs = {
    settings, managingProject: ref(settings.projects[0]), showMidiImportModal: ref(false),
    midiImportData: ref([]), midiBpm: ref(120), midiTempoMap: ref(null), midiTimeSigs: ref(null),
    midiViewMode: ref('tracks'), midiTimeSig: ref([4, 4]), activeImportMenu: reactive({}), importMenuPos: reactive({}),
    importSearchQuery: ref(''),
  };
  refs.currentSessionId = ref('S1');
  const alerts = [];
  let history = 0;
  const midi = registerImportMidiFeature({
    refs, utils: { ...midiUtils, formatSecs, generateUniqueId: () => 'I-NEW', generateRandomHexColor: () => '#000000', ...overrides },
    actions: {
      sortedInstruments: ref(settings.instruments), nextTick, pushHistory() { history++; }, openAlertModal(...args) { alerts.push(args); },
      loadMidiSmf: async () => JZZ.MIDI.SMF,
    },
  });
  return { midi, refs, settings, alerts, get history() { return history; } };
}

function generateMidi(trackCount, prefix = 'Violin') {
  midiUtils.installJzzSmfPlugin(JZZ, installJzzSmf);
  const smf = JZZ.MIDI.SMF(1, 480);
  for (let i = 0; i < trackCount; i++) {
    const track = JZZ.MIDI.SMF.MTrk();
    const name = `${prefix} ${String(i + 1).padStart(3, '0')}`;
    track.add(0, JZZ.MIDI.smfSeqName(name));
    track.add(0, JZZ.MIDI.noteOn(0, 60, 100));
    track.add(1920 + i, JZZ.MIDI.noteOff(0, 60));
    smf.push(track);
  }
  return smf.dump();
}

test('MIDI import preserves old-format durations and unselected sections with the same name', () => {
  const h = midiHarness();
  const project = h.settings.projects[0];
  const selectedTrack = name => ({ name, selected: true, instrumentId: 'I', quantizedDuration: 15, _sortIndex: 1 });
  project.midiData.I = '00:01:30';
  h.refs.midiImportData.value = [selectedTrack('Violin 2')];
  h.midi.confirmMidiImport();
  assert.deepEqual(project.midiData.I.map(part => [part.name, part.duration]), [
    ['Violin 2', '00:00:15'], ['Violin', '00:01:30'],
  ]);

  project.midiData.I = [
    { name: 'Violin 2', duration: '00:02:00', order: 0 },
    { name: 'Violin 2', duration: '00:02:30', order: 1 },
  ];
  h.midi.confirmMidiImport();
  assert.deepEqual(project.midiData.I.map(part => [part.duration, part.order]), [
    ['00:02:00', 0], ['00:00:15', 1],
  ]);
});

test('partial MIDI reimport preserves unselected parts for the same instrument', async (t) => {
  const reads = captureReads(t);
  const h = midiHarness();
  const original = generateMidi(128);
  for (let pass = 0; pass < 4; pass++) {
    h.midi.processMidiFile({});
    await reads.at(-1).onload({ target: { result: original } });
    assert.equal(h.refs.midiImportData.value.length, 128);
    h.refs.midiImportData.value.forEach((row, i) => {
      row.instrumentId = 'I';
      row.selected = pass === 0 || i % 4 === pass;
    });
    h.midi.confirmMidiImport();
    assert.equal(h.settings.projects[0].midiData.I.length, 128);
    assert.equal(new Set(h.settings.projects[0].midiData.I.map(row => row.name)).size, 128);
    assert.deepEqual(h.settings.projects[1].midiData, {});
  }
});

test('an older pending MIDI read cannot replace a newer preview for another project', async (t) => {
  const reads = captureReads(t);
  const h = midiHarness();
  h.midi.processMidiFile({});
  h.refs.managingProject.value = h.settings.projects[1];
  h.midi.processMidiFile({});
  await reads[1].onload({ target: { result: generateMidi(2, 'Violin Latest') } });
  await reads[0].onload({ target: { result: generateMidi(1, 'Violin Stale') } });
  assert.ok(h.refs.midiImportData.value.every(row => row.name.includes('Latest')));
  h.refs.managingProject.value = h.settings.projects[0];
  h.midi.confirmMidiImport();
  assert.deepEqual(h.settings.projects[0].midiData, {});
  assert.deepEqual(h.settings.projects[1].midiData, {});
});

test('a MIDI batch failure leaves the project, catalog and history intact', () => {
  const h = midiHarness({ formatSecs: seconds => {
    if (seconds === 30) throw new Error('Duration calculation failed');
    return formatSecs(seconds);
  } });
  h.refs.showMidiImportModal.value = true;
  h.refs.midiImportData.value = [
    { selected: true, createNew: true, name: 'Flute', originalName: 'Flute', quantizedDuration: 20 },
    { selected: true, instrumentId: 'I', name: 'Violin', quantizedDuration: 30 },
  ];
  const before = JSON.stringify(h.settings);
  h.midi.confirmMidiImport();
  assert.equal(JSON.stringify(h.settings), before);
  assert.equal(h.history, 0);
  assert.equal(h.refs.showMidiImportModal.value, true);
  assert.equal(h.alerts.at(-1)[0], '操作未保存');
});

test('an open MIDI preview detects changes to the live catalog and session', async (t) => {
  const reads = captureReads(t);
  const h = midiHarness();
  for (const change of [() => { h.settings.instruments[0].name = 'Updated violin'; }, () => { h.refs.currentSessionId.value = 'S2'; }]) {
    h.midi.processMidiFile({});
    await reads.at(-1).onload({ target: { result: generateMidi(1) } });
    h.refs.midiImportData.value[0].selected = true;
    h.refs.midiImportData.value[0].instrumentId = 'I';
    change();
    h.midi.confirmMidiImport();
    assert.deepEqual(h.settings.projects[0].midiData, {});
    assert.equal(h.history, 0);
    assert.equal(h.alerts.at(-1)[0], '项目已变化');
  }
});
