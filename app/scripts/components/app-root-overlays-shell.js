import { appRootOverlayShellComponents } from './app-root-overlay-shell-components.js';

export const AppRootOverlaysShell = {
  name: 'AppRootOverlaysShell',
  components: appRootOverlayShellComponents,
  props: {
    ctx: {
      type: Object,
      required: true,
    },
  },
  template: `
    <Teleport to="body">
    <app-standalone-overlays-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appStandaloneOverlaysShell"></app-standalone-overlays-shell>
    <app-task-action-modals-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appTaskActionModalsShell"></app-task-action-modals-shell>
    <app-account-modals-shell :ctx="ctx.appAccountModalsShell"></app-account-modals-shell>
    <app-utility-modals-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appUtilityModalsShell"></app-utility-modals-shell>
    <app-universal-modals-shell :ctx="ctx.appUniversalModalsShell"></app-universal-modals-shell>
    <app-picker-modals-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appPickerModalsShell"></app-picker-modals-shell>
    <app-export-credit-modals-shell :ctx="ctx.appExportCreditModalsShell"></app-export-credit-modals-shell>
    <app-midi-modals-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appMidiModalsShell"></app-midi-modals-shell>
    <app-metadata-info-modals-shell v-if="!ctx.workspaceLocked()" :ctx="ctx.appMetadataInfoModalsShell"></app-metadata-info-modals-shell>
    </Teleport>
  `,
};
