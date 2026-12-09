const CLOUD_REFRESH_INTERVAL_MS = 12000;

export function registerAppLifecycleFeature(context = {}) {
  const { refs = {}, values = {}, handlers = {}, actions = {} } = context;
  const {
    currentView = { value: 'week' },
    monthViewMode = { value: 'grid' },
    viewDate = { value: null },
    isBootstrappingData = { value: false },
  } = refs;
  const { isSidebarOpen = { value: false } } = values;
  const {
    handleGlobalKey = () => {},
    handleResizeMove = () => {},
    handleResizeEnd = () => {},
    closeDropdowns = () => {},
  } = handlers;
  const {
    scrollToMonthDate = () => {},
    bootSessionData = async () => {},
    refreshCloudData,
    nextTick = async (callback) => {
      if (callback) callback();
    },
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    getWindow = () => window,
    getDocument = () => document,
  } = actions;

  const globalListeners = [
    ['keydown', handleGlobalKey],
    ['mousemove', handleResizeMove],
    ['mouseup', handleResizeEnd],
    ['click', closeDropdowns],
  ];

  let cloudRefreshTimer;
  const refreshVisibleCloudData = () => {
    if (!isBootstrappingData.value && getDocument().visibilityState === 'visible' && getWindow().navigator.onLine) {
      void refreshCloudData();
    }
  };
  const cloudRefreshEvents = ['focus', 'online', 'pageshow'];

  const mountAppLifecycle = async () => {
    isBootstrappingData.value = true;
    if (currentView.value === 'month' && monthViewMode.value === 'scrolled') {
      await nextTick(() => {
        scrollToMonthDate(viewDate.value);
      });
    }

    const win = getWindow();
    globalListeners.forEach(([type, handler]) => {
      win.addEventListener(type, handler);
    });

    const loader = getDocument().getElementById('global-loader');
    if (loader) {
      setTimeoutFn(() => loader.classList.add('hidden'), 300);
    }

    try {
      await bootSessionData({
        isSidebarOpen,
        skipHistory: false,
      });
    } finally {
      await nextTick();
      isBootstrappingData.value = false;
    }

    if (refreshCloudData) {
      cloudRefreshEvents.forEach(type => win.addEventListener(type, refreshVisibleCloudData));
      getDocument().addEventListener('visibilitychange', refreshVisibleCloudData);
      cloudRefreshTimer = win.setInterval(refreshVisibleCloudData, CLOUD_REFRESH_INTERVAL_MS);
    }
  };

  const unmountAppLifecycle = () => {
    const win = getWindow();
    globalListeners.forEach(([type, handler]) => {
      win.removeEventListener(type, handler);
    });
    if (refreshCloudData) {
      cloudRefreshEvents.forEach(type => win.removeEventListener(type, refreshVisibleCloudData));
      getDocument().removeEventListener('visibilitychange', refreshVisibleCloudData);
      win.clearInterval(cloudRefreshTimer);
    }
  };

  return {
    mountAppLifecycle,
    unmountAppLifecycle,
  };
}
