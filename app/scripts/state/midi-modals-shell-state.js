import { defineShellState } from './shell-state-factory.js';

export const createMidiModalsShellState = defineShellState('createMidiModalsShellState', {
    values: [
        'shells.appMidiManagerModal',
        'shells.appMidiImportModal',
    ],
});
