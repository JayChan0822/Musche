import { calculateScheduleResize, commitScheduleResize } from '../utils/schedule-resize.js';
import { bookingConflictMessage } from '../domain/booking-conflicts.js';
export function registerDesktopResizeFeature(context) {
  const { refs, utils, actions = {} } = context;
  const { resizing, pxPerMin, weekContainer, scheduledTasks, currentSessionId } = refs;
  const {
    getDocumentBody = () => document.body,
    checkOverlap = () => false,
    openAlertModal = () => {},
    pushHistory = () => {},
  } = actions;

  const initResize = (event, task) => {
    event.preventDefault();
    event.stopPropagation();

    const taskEl = event.target.closest('.task-block');
    resizing.value = {
      task,
      startY: event.clientY,
      startH: taskEl.offsetHeight,
      originalDuration: task.estDuration,
      originalStartTime: task.startTime,
      originalDate: task.date,
      draftDuration: task.estDuration,
      container: weekContainer?.value || null,
      startScrollTop: weekContainer?.value?.scrollTop || 0,
      pixelsPerMinute: pxPerMin.value,
    };

    getDocumentBody().style.cursor = 'ns-resize';
  };

  const handleResizeMove = (event) => {
    if (!resizing.value) return;

    const { startY, container, startScrollTop, pixelsPerMinute } = resizing.value;
    const delta = event.clientY - startY + (container?.scrollTop || 0) - startScrollTop;
    resizing.value.draftDuration = calculateScheduleResize(resizing.value, delta, pixelsPerMinute, event.metaKey ? 1 : 15, utils);
  };

  const handleResizeEnd = () => {
    if (!resizing.value) return;

    const result = commitScheduleResize(resizing.value, { scheduledTasks, currentSessionId, checkOverlap, parseTime: utils.parseTime });
    resizing.value = null;
    getDocumentBody().style.cursor = '';
    if (result === 'overlap') openAlertModal('冲突', bookingConflictMessage);
    if (result === 'saved') pushHistory();
  };

  return {
    initResize,
    handleResizeMove,
    handleResizeEnd,
  };
}
