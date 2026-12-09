import { calculateScheduleResize, commitScheduleResize } from '../utils/schedule-resize.js';
import { bookingConflictMessage } from '../domain/booking-conflicts.js';
export function registerMobileResizeFeature(context) {
  const { refs, utils, actions = {} } = context;
  const {
    isMobile,
    isResizingMobile,
    mobileResizeState,
    pxPerMin,
    scheduledTasks,
    currentSessionId,
  } = refs;
  const {
    addWindowListener = (...args) => window.addEventListener(...args),
    removeWindowListener = (...args) => window.removeEventListener(...args),
    requestAnimationFrameFn = requestAnimationFrame,
    cancelAnimationFrameFn = cancelAnimationFrame,
    getDocumentBody = () => document.body,
    checkOverlap = () => false,
    openAlertModal = () => {},
    pushHistory = () => {},
  } = actions;

  let resizeRaf = null;

  const initMobileResize = (event, task) => {
    if (!isMobile.value) return;

    event.stopPropagation();

    const touch = event.touches[0];
    const taskEl = event.target.closest('.task-block');
    const rect = taskEl.getBoundingClientRect();

    isResizingMobile.value = true;
    mobileResizeState.task = task;
    mobileResizeState.taskEl = taskEl;
    mobileResizeState.startY = touch.clientY;
    mobileResizeState.startHeight = rect.height;
    mobileResizeState.originalDuration = task.estDuration;
    mobileResizeState.originalStartTime = task.startTime;
    mobileResizeState.originalDate = task.date;
    mobileResizeState.draftDuration = task.estDuration;

    addWindowListener('touchmove', handleMobileResizeMove, { passive: false });
    addWindowListener('touchend', handleMobileResizeEnd, true);
    addWindowListener('touchcancel', handleMobileResizeEnd, true);
  };

  const handleMobileResizeMove = (event) => {
    if (!isResizingMobile.value) return;

    if (event.cancelable) event.preventDefault();

    const touch = event.touches[0];
    const deltaY = touch.clientY - mobileResizeState.startY;
    mobileResizeState.draftDuration = calculateScheduleResize(mobileResizeState, deltaY, pxPerMin.value, 15, utils);
  };

  const handleMobileResizeEnd = (event) => {
    const wasResizing = isResizingMobile.value;
    isResizingMobile.value = false;
    const taskEl = mobileResizeState.taskEl;

    removeWindowListener('touchmove', handleMobileResizeMove);
    removeWindowListener('touchend', handleMobileResizeEnd, true);
    removeWindowListener('touchcancel', handleMobileResizeEnd, true);

    if (resizeRaf) cancelAnimationFrameFn(resizeRaf);

    resizeRaf = requestAnimationFrameFn(() => {
      const body = getDocumentBody();
      body.style.display = 'none';
      body.offsetHeight;
      body.style.display = '';

      if (taskEl) {
        taskEl.style.opacity = '';
        taskEl.style.transition = '';
      }
    });

    const result = wasResizing && event?.type !== 'touchcancel'
      ? commitScheduleResize(mobileResizeState, { scheduledTasks, currentSessionId, checkOverlap, parseTime: utils.parseTime })
      : 'unchanged';
    mobileResizeState.task = null;
    mobileResizeState.taskEl = null;
    if (result === 'overlap') openAlertModal('冲突', bookingConflictMessage);
    if (result === 'saved') pushHistory();
  };

  return {
    initMobileResize,
    handleMobileResizeMove,
    handleMobileResizeEnd,
  };
}
