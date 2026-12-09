import { appRootShellComponents } from './app-root-shell-components.js';
import { nextTick, ref } from 'vue';

export const AppRootShell = {
  name: 'AppRootShell',
  components: appRootShellComponents,
  props: {
    ctx: {
      type: Object,
      required: true,
    },
  },
  setup() {
    const libraryOpen = ref(false);
    const closeLibrary = async () => {
      libraryOpen.value = false;
      await nextTick();
      document.getElementById('library-toggle')?.focus({ preventScroll: true });
    };
    return { libraryOpen, closeLibrary, retryWorkspace: () => window.location.reload() };
  },
  template: `
    <div v-if="ctx.showWorkspaceRecovery()" role="status"
         class="flex items-center justify-center gap-3 bg-amber-100 px-3 py-2 text-sm text-amber-950">
        <span>工作区暂不可编辑。请确认连接后重试。</span>
        <button type="button" class="shrink-0 underline" @click="retryWorkspace">重新加载</button>
    </div>
    <div :inert="ctx.workspaceLocked()" class="liquid-window isolate flex-1 flex flex-col overflow-hidden relative">
        <app-header :ctx="ctx.appHeader" :library-open="libraryOpen" @toggle-library="libraryOpen = !libraryOpen"></app-header>

        <div class="flex-1 min-w-0 flex overflow-hidden relative isolate">
            <app-sidebar :ctx="ctx.appSidebar"></app-sidebar>

            <app-main-content :ctx="ctx.appMainContent"></app-main-content>

            <div id="desktop-track-list-slot"></div>

            <app-resource-sidebar :ctx="ctx.appResourceLibrary" :open="libraryOpen && !ctx.workspaceLocked()" @close="closeLibrary"></app-resource-sidebar>

            <app-mobile-controls :ctx="ctx.appMobileControls"></app-mobile-controls>
        </div>
    </div>
  `,
};
