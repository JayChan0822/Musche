import { appMidiModalComponents } from './app-midi-modal-components.js';

export const AppMidiModalsShell = {
  name: 'AppMidiModalsShell',
  components: appMidiModalComponents,
  props: {
    ctx: {
      type: Object,
      required: true,
    },
  },
  template: `
    <app-midi-manager-modal :ctx="ctx.appMidiManagerModal"></app-midi-manager-modal>
    <app-midi-import-modal :ctx="ctx.appMidiImportModal"></app-midi-import-modal>
  `,
};
