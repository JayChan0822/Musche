import { computed, ref } from 'vue';
import { registerSidebarNavigationFeature } from './sidebar-navigation.js';
import { registerSidebarPreferencesFeature } from './sidebar-preferences.js';

export function registerSidebarFeature(context) {
  const { refs, services, actions } = context;

  const sidebarPreferencesFeature = registerSidebarPreferencesFeature({
    refs: {
      sidebarWidth: refs.sidebarWidth,
    },
    services: {
      storageService: services.storageService,
    },
  });

  const sidebarOpenPreference = sidebarPreferencesFeature.isSidebarOpen;
  // A manual toggle at compact widths lasts until the window leaves that mode.
  const compactSidebarOpen = ref(null);
  const isSidebarOpen = computed({
    get: () => compactSidebarOpen.value ?? sidebarOpenPreference.value,
    set: (open) => {
      if (compactSidebarOpen.value === null) sidebarOpenPreference.value = open;
      else compactSidebarOpen.value = open;
    },
  });

  const sidebarNavigationFeature = registerSidebarNavigationFeature({
    refs: {
      isMobile: refs.isMobile,
      isSidebarOpen,
      sidebarTab: refs.sidebarTab,
    },
    actions: {
      isDragActive: actions.isDragActive,
    },
  });

  return {
    isSidebarOpen,
    sidebarOpenPreference,
    setSidebarCompact: (compact) => { compactSidebarOpen.value = compact ? false : null; },
    sidebarTransitionName: sidebarNavigationFeature.sidebarTransitionName,
    sidebarScrollRef: sidebarNavigationFeature.sidebarScrollRef,
    toggleSidebar: sidebarNavigationFeature.toggleSidebar,
    scrollToSidebarItem: sidebarNavigationFeature.scrollToSidebarItem,
    switchSidebarTab: sidebarNavigationFeature.switchSidebarTab,
    onSidebarTouchStart: sidebarNavigationFeature.onSidebarTouchStart,
    onSidebarTouchEnd: sidebarNavigationFeature.onSidebarTouchEnd,
  };
}
