import { hasConflictingTaskAssignment, reassignPoolTask, reassignmentSchedules } from '../utils/pool-reassignment.js';
import { commitWorkspaceChange } from '../domain/workspace-command.js';
import { bookingConflictMessage } from '../domain/booking-conflicts.js';
import { allocateNewSchedule } from '../utils/stable-schedule.js';
import { isSameScheduledBlock, scheduleIdentity, scheduleSessionId } from '../utils/schedule-context.js';
import { getAssigneeId, getScheduleStage, ownerKeyForStage, stageFromView, UNASSIGNED_ID, viewFromStage } from '../utils/workflow.js';
import { formatClock } from '../utils/time.js';
import { createDragEdgePaging, dragEdgePressure, dragScrollDistance } from '../utils/calendar-drag-edges.js';

export function registerScheduleDragDropFeature(context) {
  const { refs, state, utils, actions = {} } = context;
  const { itemPool, scheduledTasks, pxPerMin, sidebarTab, currentSessionId, isMobile } = refs;
  const { settings } = state;
  const { formatSecs } = utils;
  const {
    getDocument = () => document,
    getDocumentBody = () => document.body,
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    getNow = () => Date.now(),
    checkOverlap = () => false,
    openAlertModal = () => {},
    pushHistory = () => {},
    removeBooking = () => false,
    refreshTrackList,
    chooseSchedule = async schedules => (await import('../components/choose-assignment-schedule.js')).chooseAssignmentSchedule(schedules),
    changeDate = () => {},
  } = actions;

  let draggedData = null;
  let stopMonthEdges = () => {};
  const currentScheduleIndex = (reference) => scheduleSessionId(reference) === (currentSessionId.value || 'S_DEFAULT')
    ? scheduledTasks.value.findIndex(task => isSameScheduledBlock(task, reference))
    : -1;

  const startMonthEdges = (scroller) => {
    const doc = scroller.ownerDocument;
    const win = doc.defaultView;
    const pageAtEdge = createDragEdgePaging();
    const header = scroller.querySelector('[data-calendar-weekdays]');
    let pointer = null, frame = 0, frameTime = null;
    const tick = (time) => {
      if (!scroller.isConnected) { stopMonthEdges(); return; }
      const elapsed = time - (frameTime ?? time);
      frameTime = time;
      const bounds = scroller.getBoundingClientRect();
      const top = header?.getBoundingClientRect().bottom ?? bounds.top;
      let direction = 0;
      if (pointer && pointer.clientX >= bounds.left && pointer.clientX < bounds.left + scroller.clientWidth
        && pointer.clientY >= bounds.top && pointer.clientY < bounds.top + scroller.clientHeight) {
        const x = dragEdgePressure(pointer.clientX, bounds.left, bounds.left + scroller.clientWidth, 48);
        const y = dragEdgePressure(pointer.clientY, top, bounds.top + scroller.clientHeight, 56);
        if (Math.abs(x) >= 0.35 && Math.abs(x) >= Math.abs(y)) direction = Math.sign(x);
        else if (y) scroller.scrollTop += dragScrollDistance(y, elapsed);
      }
      if (pageAtEdge(direction, time)) changeDate(direction);
      frame = win.requestAnimationFrame(tick);
    };
    const dragOver = (event) => { pointer = event; };
    const dragLeave = (event) => { if (!event.relatedTarget) pointer = null; };
    const stop = () => {
      win.cancelAnimationFrame(frame);
      doc.removeEventListener('dragenter', dragOver, true);
      doc.removeEventListener('dragover', dragOver, true);
      doc.removeEventListener('dragleave', dragLeave, true);
      doc.removeEventListener('drop', stop, true);
      doc.removeEventListener('dragend', stop, true);
      stopMonthEdges = () => {};
    };
    stopMonthEdges = stop;
    doc.addEventListener('dragenter', dragOver, true);
    doc.addEventListener('dragover', dragOver, true);
    doc.addEventListener('dragleave', dragLeave, true);
    doc.addEventListener('drop', stop, true);
    doc.addEventListener('dragend', stop, true);
    frame = win.requestAnimationFrame(tick);
  };

  const clearDragOver = (selector) => {
    getDocument().querySelectorAll(selector).forEach((element) => element.classList.remove(selector === '.assignment-drop-target' ? 'assignment-drop-target' : 'drag-over'));
  };

  const getTaskType = (task) => {
    return viewFromStage(getScheduleStage(task));
  };

  const buildAggregateDuration = (item) => {
    const remainingSecs = item.totalSeconds - item.scheduledSeconds;
    if (remainingSecs <= 0) return null;
    let remainingMins = Math.ceil(remainingSecs / 1800) * 30;
    if (remainingMins === 0) remainingMins = 30;
    return formatSecs(remainingMins * 60);
  };

  const dragStart = (event, item, source, sourceElement = event.currentTarget || event.target) => {
    stopMonthEdges();
    let offsetMinutes = 0;

    if (source === 'schedule' && sourceElement) {
      const rect = sourceElement.getBoundingClientRect();
      const offsetY = event.clientY - rect.top;
      offsetMinutes = offsetY / pxPerMin.value;
    }

    draggedData = { item, source, view: sidebarTab.value, isCopy: event.altKey, offsetMinutes, precise: !!event.metaKey };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData?.('text/plain', String(item.id || 'task'));

    if (source === 'schedule' && sourceElement) {
      const monthScroller = sourceElement.closest?.('[data-calendar-scroller]');
      if (monthScroller) startMonthEdges(monthScroller);
      const clone = sourceElement.cloneNode(true);
      clone.classList.remove('is-selected');
      clone.style.setProperty('opacity', '0.4', 'important');
      clone.style.position = 'absolute';
      clone.style.top = '-9999px';
      clone.style.zIndex = '9999';
      clone.style.width = `${sourceElement.offsetWidth}px`;
      getDocumentBody().appendChild(clone);

      const rect = sourceElement.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      event.dataTransfer.setDragImage(clone, offsetX, offsetY);

      setTimeoutFn(() => {
        getDocumentBody().removeChild(clone);
        sourceElement.classList.add('pointer-events-none');
        sourceElement.style.transition = 'none';
        sourceElement.style.opacity = '0';
      }, 0);
    }
  };

  const handleDragEnd = (event, sourceElement = event.currentTarget || event.target) => {
    stopMonthEdges();
    if (sourceElement) {
      sourceElement.classList.remove('pointer-events-none');
      sourceElement.style.opacity = '';
      sourceElement.style.transition = '';
    }
    if (draggedData?.source === 'pool') clearDragOver('.assignment-drop-target');
    draggedData = null;
  };

  const dragEnterPool = (event) => {
    if (draggedData?.source === 'pool') {
      clearDragOver('.assignment-drop-target');
      if (['musician', 'project'].includes(sidebarTab.value)) event.target.closest?.('[data-stat-id]')?.classList.add('assignment-drop-target');
      return;
    }
    event.currentTarget.classList.add('drag-over');
  };
  const dragLeavePool = (event) => {
    event.currentTarget.classList.remove('drag-over');
    const card = event.target.closest?.('[data-stat-id]');
    if (card && !card.contains(event.relatedTarget)) card.classList.remove('assignment-drop-target');
  };

  const dropToPool = async (event) => {
    event.currentTarget.classList.remove('drag-over');
    if (!draggedData) return;
    if (draggedData.source === 'pool') {
      clearDragOver('.assignment-drop-target');
      const target = event.target.closest?.('[data-stat-id]');
      const drag = draggedData;
      draggedData = null;
      if (target && drag.view === sidebarTab.value) {
        const targetId = target.dataset.statId;
        const session = currentSessionId.value || 'S_DEFAULT';
        if ((drag.item.sessionId || 'S_DEFAULT') !== session) return;
        const item = itemPool.value.find(item => item.id === drag.item.id && (item.sessionId || 'S_DEFAULT') === session);
        if (!item) return;
        const stage = stageFromView(drag.view);
        const originalOwner = getAssigneeId(item, stage);
        if ((originalOwner || UNASSIGNED_ID) === targetId) return;
        const assignmentConflicts = () => hasConflictingTaskAssignment(
          itemPool.value, item, { ...item, [ownerKeyForStage(stage)]: targetId }, settings,
        );
        const showDuplicateAssignment = () => openAlertModal('已创建任务', '当前日程中，该项目、乐器和演奏员的组合已有任务。');
        if (assignmentConflicts()) return showDuplicateAssignment();
        const candidates = reassignmentSchedules(scheduledTasks.value, item, drag.view, targetId);
        let scheduleId;
        if (candidates.length > 1) {
          scheduleId = await chooseSchedule(candidates);
          if (scheduleId == null) return;
        }
        // The selection can outlive a view/session change; never commit across it.
        if (sidebarTab.value !== drag.view || session !== (currentSessionId.value || 'S_DEFAULT') ||
            !itemPool.value.includes(item) || getAssigneeId(item, stage) !== originalOwner) return;
        if (scheduleId !== undefined && assignmentConflicts()) return showDuplicateAssignment();
        commitWorkspaceChange({ settings, itemPool, scheduledTasks }, draft =>
          reassignPoolTask(draft.settings, draft.pool, draft.tasks, item.id, drag.view, targetId, scheduleId, session),
        { pushHistory, openAlertModal, refreshTrackList });
      }
      return;
    }

    if (draggedData.source === 'schedule') {
      const taskToDelete = scheduledTasks.value[currentScheduleIndex(draggedData.item)];
      const expectedBlock = draggedData.item;
      draggedData = null;
      if (taskToDelete === expectedBlock) await removeBooking(taskToDelete, { toPool: true, expectedBlock });
      return;
    }

    draggedData = null;
  };

  const dragEnterSlot = (event) => {
    const slot = event.target.closest('.droppable-slot');
    if (slot) slot.classList.add('drag-over');
  };

  const dragLeaveSlot = (event) => {
    const slot = event.target.closest('.droppable-slot');
    if (slot) slot.classList.remove('drag-over');
  };

  const dropToSchedule = (event, dateStr) => {
    clearDragOver('.grid-slot.drag-over');

    if (!draggedData) return;

    const colEl = event.target.closest('[data-date-str]');
    if (!colEl) return;

    const container = colEl.querySelector('[data-week-grid]');
    if (!container) return;

    const { item, source, offsetMinutes } = draggedData;
    const rect = container.getBoundingClientRect();
    const relativeY = event.clientY - rect.top;

    let adjustY = relativeY;
    if (source === 'schedule' && offsetMinutes) {
      adjustY -= offsetMinutes * pxPerMin.value;
    }

    const rawMins = adjustY / pxPerMin.value;
    const totalMins = settings.startHour * 60 + rawMins;
    // Preserve precision for this gesture if the native drop loses modifier state.
    const snapMinutes = draggedData.precise || event.metaKey ? 1 : 15;
    let snappedMins = Math.round(totalMins / snapMinutes) * snapMinutes;

    const minStart = settings.startHour * 60;
    const maxStart = settings.endHour * 60 - snapMinutes;
    snappedMins = Math.max(minStart, Math.min(maxStart, snappedMins));

    const newStartTime = formatClock(Math.floor(snappedMins / 60), snappedMins % 60);

    let checkType = 'musician';
    let newDuration = '';
    let excludeId = null;

    if (source === 'aggregate') {
      checkType = sidebarTab.value;
      newDuration = buildAggregateDuration(item);
      if (!newDuration) {
        pushHistory();
        draggedData = null;
        return;
      }
    } else if (source === 'schedule') {
      checkType = getTaskType(scheduleIdentity(item, source, sidebarTab.value));
      newDuration = item.estDuration;
      excludeId = item.scheduleId;
    } else if (source === 'pool') {
      checkType = getTaskType(scheduleIdentity(item, source, sidebarTab.value));
      newDuration = item.estDuration;
    }

    if (checkOverlap(dateStr, newStartTime, newDuration, excludeId, checkType, scheduleIdentity(item, source, sidebarTab.value))) {
      openAlertModal('时间冲突', bookingConflictMessage);
      draggedData = null;
      return;
    }

    if (source === 'aggregate') {
      const newTask = {
        scheduleId: getNow(),
        sessionId: currentSessionId.value,
        musicianId: sidebarTab.value === 'musician' ? item.id : '',
        projectId: sidebarTab.value === 'project' ? item.id : '',
        instrumentId: sidebarTab.value === 'instrument' ? item.id : '',
        date: dateStr,
        startTime: newStartTime,
        estDuration: newDuration,
        trackCount: item.trackCount,
        ratio: item.defaultRatio || 20,
      };
      Object.assign(newTask, scheduleIdentity(item, source, sidebarTab.value));
      scheduledTasks.value.push(newTask);
      allocateNewSchedule(settings, itemPool?.value || (source === 'pool' ? [item] : []), newTask);
    } else if (source === 'schedule') {
      const index = currentScheduleIndex(item);
      if (index === -1) { draggedData = null; return; }
      scheduledTasks.value[index] = { ...scheduledTasks.value[index], date: dateStr, startTime: newStartTime };
    } else if (source === 'pool') {
      const newTask = {
        scheduleId: getNow(),
        templateId: item.id,
        sessionId: currentSessionId.value,
        projectId: item.projectId,
        instrumentId: item.instrumentId,
        musicianId: item.musicianId,
        musicDuration: item.musicDuration,
        ratio: item.ratio,
        estDuration: item.estDuration,
        date: dateStr,
        startTime: newStartTime,
      };
      Object.assign(newTask, scheduleIdentity(item, source, sidebarTab.value));
      scheduledTasks.value.push(newTask);
      allocateNewSchedule(settings, itemPool?.value || (source === 'pool' ? [item] : []), newTask);
    }

    pushHistory();
    draggedData = null;
  };

  const dropToMonth = (event, dateStr) => {
    clearDragOver('.droppable-slot.drag-over');
    if (!draggedData) return;

    const { item, source } = draggedData;

    let targetStartTime = formatClock(settings.startHour);
    let targetDuration = '';
    let excludeId = null;
    let checkType = 'musician';

    if (source === 'aggregate') {
      checkType = sidebarTab.value;
    } else {
      checkType = getTaskType(scheduleIdentity(item, source, sidebarTab.value));
    }

    if (source === 'schedule') {
      targetStartTime = item.startTime;
      targetDuration = item.estDuration;
      excludeId = item.scheduleId;
    } else {
      targetDuration = item.estDuration || '00:30';
    }

    if (checkOverlap(dateStr, targetStartTime, targetDuration, excludeId, checkType, scheduleIdentity(item, source, sidebarTab.value))) {
      openAlertModal('时间冲突', bookingConflictMessage);
      draggedData = null;
      return;
    }

    if (source === 'schedule') {
      const index = currentScheduleIndex(item);
      if (index !== -1) {
        scheduledTasks.value[index] = { ...scheduledTasks.value[index], date: dateStr };
        pushHistory();
      }
    } else if (source === 'aggregate' || source === 'pool') {
      let musicianId = '';
      let projectId = '';
      let instrumentId = '';
      let ratio = 20;
      let estDuration = '00:30';
      let trackCount = 0;
      let musicDuration = '';

      if (source === 'pool') {
        musicianId = item.musicianId;
        projectId = item.projectId;
        instrumentId = item.instrumentId;
        ratio = item.ratio;
        estDuration = item.estDuration;
        musicDuration = item.musicDuration;
      } else {
        if (sidebarTab.value === 'musician') musicianId = item.id;
        else if (sidebarTab.value === 'project') projectId = item.id;
        else if (sidebarTab.value === 'instrument') instrumentId = item.id;
        ratio = item.defaultRatio || 20;
        estDuration = item.estDuration || '00:30';
        trackCount = item.trackCount || 0;
      }

      const templateId = source === 'pool' ? item.id : undefined;
      const newTask = {
        scheduleId: getNow(),
        templateId,
        sessionId: currentSessionId.value,
        musicianId,
        projectId,
        instrumentId,
        date: dateStr,
        startTime: targetStartTime,
        estDuration,
        trackCount,
        ratio,
        musicDuration,
      };
      Object.assign(newTask, scheduleIdentity(item, source, sidebarTab.value));
      scheduledTasks.value.push(newTask);
      allocateNewSchedule(settings, itemPool?.value || (source === 'pool' ? [item] : []), newTask);
      pushHistory();
    }

    draggedData = null;
  };

  return {
    dragStart,
    handleDragEnd,
    dragEnterPool,
    dragLeavePool,
    dropToPool,
    dragEnterSlot,
    dragLeaveSlot,
    dropToSchedule,
    dropToMonth,
  };
}
