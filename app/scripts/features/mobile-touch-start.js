export function registerMobileTouchStartFeature(context) {
  const { refs, state, actions = {} } = context;
  const { isMobile, mobileTab } = refs;
  const {
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    isTaskGhost = () => false,
    startMobileDrag = () => {},
  } = actions;

  const storeTouchStartState = (event, item, sourceType, dateStr = null) => {
    const touch = event.touches[0];
    // The first touch may wait for the lazy feature to load after dispatch.
    const targetEl = event.currentTarget || event.target?.closest(
      sourceType === 'schedule' ? '.task-block' : '[data-stat-id]',
    );
    if (!touch || !targetEl || state.longPressTimeout || state.dragElClone) return null;

    state.dragSourceType = sourceType;
    state.startX = touch.clientX;
    state.startY = touch.clientY;
    state.dragSourceTask = item;
    if (dateStr !== null) state.dragStartDate = dateStr;

    const rect = targetEl.getBoundingClientRect();
    state.cloneOffsetX = touch.clientX - rect.left;
    state.cloneOffsetY = touch.clientY - rect.top;
    state.dragClickOffsetY = touch.clientY - rect.top;

    return { touch, targetEl };
  };

  const handleTouchStart = (event, task, dateStr) => {
    if (!isMobile.value) return null;

    const start = storeTouchStartState(event, task, 'schedule', dateStr);
    if (!start) return null;
    const { touch, targetEl } = start;

    state.longPressTimeout = setTimeoutFn(() => {
      state.longPressTimeout = null;
      if (!isTaskGhost(task)) {
        startMobileDrag(targetEl, touch);
      }
    }, 300);

    return state.longPressTimeout;
  };

  const handlePoolTouchStart = (event, item, type = 'pool') => {
    if (!isMobile.value) return null;
    if (type === 'pool') return null;

    if (type === 'aggregate' && (item.isUnassigned || item.isFullyScheduled ||
      ['completed', 'full', 'in-progress'].includes(item.statusKey))) {
      return null;
    }

    const start = storeTouchStartState(event, item, type);
    if (!start) return null;
    const { touch, targetEl } = start;

    state.longPressTimeout = setTimeoutFn(() => {
      state.longPressTimeout = null;
      startMobileDrag(targetEl, touch);
      mobileTab.value = 'schedule';
    }, 300);

    return state.longPressTimeout;
  };

  return {
    handleTouchStart,
    handlePoolTouchStart,
  };
}
