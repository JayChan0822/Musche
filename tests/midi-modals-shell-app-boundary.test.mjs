import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertRootShellCtx,
  appRootContextWiringModule,
  appScript,
  appStateFactoriesModule,
} from './helpers/app-boundary-assertions.mjs';

test('app bootstrap creates MIDI modal group ctx through a focused state factory', () => {
  assert.match(
    appStateFactoriesModule,
    /import \{ createMidiModalsShellState \} from '\.\.\/state\/midi-modals-shell-state\.js';/,
    'app state factories should import the MIDI modal group shell ctx factory',
  );
  assert.match(
    appStateFactoriesModule,
    /function createRootMidiModalsShellState\(options\)\s*\{[\s\S]*return createMidiModalsShellState\(\{[\s\S]*reactive,[\s\S]*\.\.\.options,[\s\S]*\}\);[\s\S]*\}/,
    'app state factories should bind Vue reactive for the MIDI modal group shell ctx factory',
  );
  assert.match(
    appScript,
    /const\s+\{[\s\S]*\bcreateRootMidiModalsShellState\b[\s\S]*\}\s*=\s*createAppDependencies\(\);/,
    'app.js should get the MIDI modal group shell ctx factory from createAppDependencies()',
  );
  assertRootShellCtx({
    ctxName: 'appMidiModalsShell',
    factoryName: 'createRootMidiModalsShellState',
    dependencies: [
      'appMidiManagerModal',
      'appMidiImportModal',
    ],
  });
  assert.match(
    appStateFactoriesModule,
    /import \{ createMidiImportModalShellState \} from '\.\.\/state\/midi-import-modal-shell-state\.js';/,
    'app state factories should import the MIDI import modal shell ctx factory',
  );
  assert.match(
    appStateFactoriesModule,
    /function createRootMidiImportModalShellState\(options\)\s*\{[\s\S]*return createMidiImportModalShellState\(\{[\s\S]*reactive,[\s\S]*\.\.\.options,[\s\S]*\}\);[\s\S]*\}/,
    'app state factories should bind Vue reactive for the MIDI import modal shell ctx factory',
  );
  assert.match(
    appScript,
    /const\s+\{[\s\S]*\bcreateRootMidiImportModalShellState\b[\s\S]*\}\s*=\s*createAppDependencies\(\);/,
    'app.js should get the MIDI import modal shell ctx factory from createAppDependencies()',
  );
  assertRootShellCtx({
    ctxName: 'appMidiImportModal',
    factoryName: 'createRootMidiImportModalShellState',
    dependencies: [
      'showMidiImportModal',
      'midiBpm',
      'midiViewMode',
      'midiGroupData',
      'currentMidiDisplayList',
      'confirmMidiImport',
      'selectImportGroup',
    ],
  });
  assert.doesNotMatch(
    appScript,
    /const appMidiImportModal\s*=\s*reactive\(\{[\s\S]*get showMidiImportModal\(\)[\s\S]*selectImportGroup[\s\S]*\}\);/,
    'app.js should not own the MIDI import modal reactive ctx object after shell ctx extraction',
  );
  assert.doesNotMatch(
    appScript,
    /const appMidiModalsShell\s*=\s*reactive\(\{[\s\S]*appMidiManagerModal[\s\S]*appMidiImportModal[\s\S]*\}\);/,
    'app.js should not own the MIDI modal group reactive ctx object after shell ctx extraction',
  );
});
