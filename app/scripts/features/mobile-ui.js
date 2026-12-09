import { computed } from 'vue';

const SIDEBAR_BREAKPOINT = 1100;
const SIDEBAR_BREAKPOINT_BUFFER = 24;
const RESIZE_IDLE_MS = 150;

export function registerMobileUiFeature(context) {
  const { refs, services, actions } = context;
  const {
    isMobile,
    showMobileMenu,
    showProfileMenu,
    activeDropdown,
    themeMode,
    isDark,
  } = refs;
  const { storageService } = services;
  const { handlePageUnload, setSidebarCompact } = actions;

  let systemThemeMedia = null;
  let handleSystemThemeChange = null;
  let handleVisibilityRefresh = null;
  let handlePageShowRefresh = null;
  let coarsePointerMedia = null;
  let compactDesktop = null;
  let resizeIdleTimer = null;
  let isMobileUA = false;

  function applyTheme() {
    let shouldBeDark = false;

    if (themeMode.value === 'auto') {
      shouldBeDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    } else {
      shouldBeDark = themeMode.value === 'dark';
    }

    const html = document.documentElement;
    if (shouldBeDark) {
      html.classList.add('dark');
      isDark.value = true;
    } else {
      html.classList.remove('dark');
      isDark.value = false;
    }
  }

  function toggleTheme() {
    const modes = ['auto', 'light', 'dark'];
    const nextIndex = (modes.indexOf(themeMode.value) + 1) % modes.length;
    themeMode.value = modes[nextIndex];
    storageService.setItem('theme_mode', themeMode.value);
    applyTheme();
  }

  const getThemeLabel = computed(() => {
    if (themeMode.value === 'auto') return { text: '跟随系统', icon: 'fa-desktop' };
    if (themeMode.value === 'dark') return { text: '深色模式', icon: 'fa-moon' };
    return { text: '浅色模式', icon: 'fa-sun' };
  });

  function refreshLayout() {
    const width = window.innerWidth;
    isMobile.value = width < 800 && (isMobileUA || coarsePointerMedia?.matches === true);

    const breakpoint = compactDesktop === null
      ? SIDEBAR_BREAKPOINT
      : SIDEBAR_BREAKPOINT + (compactDesktop ? SIDEBAR_BREAKPOINT_BUFFER : -SIDEBAR_BREAKPOINT_BUFFER);
    const nextCompact = isMobile.value ? null : width < breakpoint;
    if (nextCompact === compactDesktop) return;
    compactDesktop = nextCompact;
    setSidebarCompact(compactDesktop === true);
  }

  function endViewportResize() {
    resizeIdleTimer = null;
    document.documentElement.removeAttribute('data-window-resizing');
  }

  function handleViewportResize() {
    refreshLayout();
    if (resizeIdleTimer === null) {
      document.documentElement.setAttribute('data-window-resizing', '');
    } else {
      window.clearTimeout(resizeIdleTimer);
    }
    resizeIdleTimer = window.setTimeout(endViewportResize, RESIZE_IDLE_MS);
  }

  function toggleMobileMenu() {
    const wasOpen = showMobileMenu.value;
    activeDropdown.value = null;
    showProfileMenu.value = false;
    showMobileMenu.value = !wasOpen;
  }

  function mountShellLifecycle() {
    isMobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    coarsePointerMedia = window.matchMedia('(pointer: coarse)');
    coarsePointerMedia.addEventListener('change', handleViewportResize);
    refreshLayout();
    applyTheme();

    systemThemeMedia = window.matchMedia('(prefers-color-scheme: dark)');
    handleSystemThemeChange = () => {
      if (themeMode.value === 'auto') {
        applyTheme();
      }
    };
    systemThemeMedia.addEventListener('change', handleSystemThemeChange);

    handleVisibilityRefresh = () => {
      if (document.visibilityState === 'visible') {
        refreshLayout();
        setTimeout(refreshLayout, 200);
      }
    };

    handlePageShowRefresh = (event) => {
      if (event.persisted) {
        refreshLayout();
      }
    };

    window.addEventListener('resize', handleViewportResize);
    document.addEventListener('visibilitychange', handleVisibilityRefresh);
    window.addEventListener('pageshow', handlePageShowRefresh);
    if (handlePageUnload) {
      window.addEventListener('beforeunload', handlePageUnload);
      window.addEventListener('pagehide', handlePageUnload);
    }
  }

  function unmountShellLifecycle() {
    window.removeEventListener('resize', handleViewportResize);
    coarsePointerMedia?.removeEventListener('change', handleViewportResize);
    coarsePointerMedia = null;
    if (resizeIdleTimer !== null) {
      window.clearTimeout(resizeIdleTimer);
      endViewportResize();
    }
    if (handleVisibilityRefresh) {
      document.removeEventListener('visibilitychange', handleVisibilityRefresh);
    }
    if (handlePageShowRefresh) {
      window.removeEventListener('pageshow', handlePageShowRefresh);
    }
    if (systemThemeMedia && handleSystemThemeChange) {
      systemThemeMedia.removeEventListener('change', handleSystemThemeChange);
    }
    if (handlePageUnload) {
      window.removeEventListener('beforeunload', handlePageUnload);
      window.removeEventListener('pagehide', handlePageUnload);
    }
  }

  return {
    applyTheme,
    toggleTheme,
    getThemeLabel,
    refreshLayout,
    toggleMobileMenu,
    mountShellLifecycle,
    unmountShellLifecycle,
  };
}
