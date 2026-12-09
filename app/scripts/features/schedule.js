import { getWorkPartId } from '../utils/workflow-ledger.js';
import { getTrackListSectionIndex, hasStableScheduleLinks, resolveItemSchedule, assignItemSchedule, removeScheduledBlock } from '../utils/stable-schedule.js';
import { getScheduleStage, viewFromStage, stageFromView } from '../utils/workflow.js';
import { getTaskStatusColor } from '../utils/task-status-color.js';
import { findScheduledBlock, isSameScheduledBlock, scheduleContext, scheduleMatches, itemMatchesSchedule } from '../utils/schedule-context.js';
import { peekItemSplitState, setItemSplitState as writeSplitState } from '../utils/split-state.js';
import { planWorkPartMove } from '../domain/booking-operations.js';
import { hasBookingConflict } from '../domain/booking-conflicts.js';
import { layoutBookingLanes } from '../domain/booking-lanes.js';
import { computed } from 'vue';



export function registerScheduleFeature(context) {
  const { refs, state, utils, actions } = context;
  const {
    itemPool,
    scheduledTasks,
    currentSessionId,
    trackListData,
    showTrackList,
    pxPerMin,
    sidebarTab,
    currentView,
    viewDate,
  } = refs;
  const { settings } = state;
  const {
    parseTime,
    timeToMinutes,
    getNameById,
    addDaysToDate,
    addMinutesToTimeValue,
    addMinutesToTime: rawAddMinutesToTime,
    setItemSplitState,
  } = utils;
  const {
    pushHistory,
    getCurrentWeekDays = () => refs.currentWeekDays?.value || [],
    getVisibleBookings = () => scheduledTasks.value,
    getScheduleStatus = () => undefined,
    openTrackListForTask = () => {},
  } = actions;

  const scheduledTemplateIds = computed(() => {
    return new Set(scheduledTasks.value.map((task) => task.templateId).filter((id) => id !== undefined));
  });

  const isSplitSource = (block) => scheduledTasks.value.some(child =>
    child.splitFromScheduleId != null && String(child.splitFromScheduleId) === String(block.scheduleId) &&
    (child.sessionId || 'S_DEFAULT') === (block.sessionId || 'S_DEFAULT') && scheduleMatches(child, block));
  const isManualSplit = block => block.splitFromScheduleId != null && !block.templateId;

  const refreshTrackListAfterCleanup = () => {
    const active = showTrackList?.value && trackListData?.value?.taskRef;
    if (!active) return;
    const sameOwner = scheduledTasks.value.filter(block =>
      (block.sessionId || 'S_DEFAULT') === (active.sessionId || 'S_DEFAULT') && scheduleMatches(block, active));
    const booking = sameOwner.find(block => block.scheduleId === active.scheduleId) || sameOwner[0];
    if (booking) openTrackListForTask(booking, { scroll: false });
    else showTrackList.value = false;
  };

  const isScheduled = (templateId) => scheduledTemplateIds.value.has(templateId);

  const scheduleKey = (sessionId, stage, id) => JSON.stringify([sessionId || 'S_DEFAULT', stage, String(id)]);
  const splitSchedules = computed(() => {
    const allocations = hasStableScheduleLinks(settings)
      ? new Map(settings.workflow.allocations.map(link => [link.partId, link.scheduleId]))
      : null;
    const keys = new Set();
    for (const item of itemPool.value) {
      const sessionId = item.sessionId || 'S_DEFAULT';
      for (const stage of ['rec', 'edit']) {
        const split = peekItemSplitState(item, viewFromStage(stage));
        if (!split.active || !split.splitTag) continue;
        let id = allocations?.get(getWorkPartId(item, stage));
        if (!allocations) {
          const related = scheduledTasks.value.filter(task => !task.isCalendarEvent &&
            (task.sessionId || 'S_DEFAULT') === sessionId && getScheduleStage(task) === stage &&
            (task.templateId ? task.templateId === item.id : itemMatchesSchedule(item, task)))
            .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
          id = (related.find(task => task.templateId === item.id) || related[split.sectionIndex])?.scheduleId;
        }
        if (id != null) keys.add(scheduleKey(sessionId, stage, id));
      }
    }
    return keys;
  });

  const hasScheduleSplit = (task) => !task.isCalendarEvent && splitSchedules.value.has(
    scheduleKey(task.sessionId, getScheduleStage(task), task.scheduleId),
  );

  const addMinutesToTime = (timeStr, minutes) => (typeof addMinutesToTimeValue === 'function'
    ? addMinutesToTimeValue(timeStr, minutes, {
      minMinutes: settings.startHour * 60,
      maxMinutes: settings.endHour * 60 - 30,
      stepMinutes: 30,
    })
    : rawAddMinutesToTime(timeStr, minutes));

  function autoResizeSchedules(taskIds) {
    void taskIds;
  }

  function getMins(timeStr) {
    if (!timeStr) return 0;
    const [hours, minutes] = timeStr.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function checkOverlap(date, startTime, durationStr, excludeId, _checkType, resource, bookings = scheduledTasks.value) {
    const sessionId = currentSessionId.value || 'S_DEFAULT';
    const candidate = resource || findScheduledBlock(bookings, excludeId, sessionId);
    return hasBookingConflict(bookings, { ...candidate, sessionId: candidate?.sessionId || sessionId, date, startTime, estDuration: durationStr }, excludeId,
      { studios: settings.studios, timeToMinutes, parseTime });
  }

  const hasHistoricalWork = (block) => hasStableScheduleLinks(settings) && settings.workflow.workLogs.some(log =>
    String(log.scheduleId) === String(block.scheduleId) &&
    (log.sessionId || 'S_DEFAULT') === (block.sessionId || 'S_DEFAULT') && log.stage === getScheduleStage(block));

  function cleanupEmptySchedules() {
    if (hasStableScheduleLinks(settings)) {
      const links = new Map(settings.workflow.allocations.map(link => [link.partId, link.scheduleId]));
      const occupied = new Set();
      const key = (session, stage, id) => JSON.stringify([session || 'S_DEFAULT', stage, id]);
      for (const item of itemPool.value) {
        for (const stage of ['rec', 'edit']) {
          if (!peekItemSplitState(item, viewFromStage(stage)).active) continue;
          const id = links.get(getWorkPartId(item, stage));
          if (id != null) occupied.add(key(item.sessionId, stage, id));
        }
      }
      const historical = new Set(settings.workflow.workLogs.map(log => key(log.sessionId, log.stage, String(log.scheduleId))));
      scheduledTasks.value = scheduledTasks.value.filter(block =>
        block.isCalendarEvent === true ||
        (block.sessionId || 'S_DEFAULT') !== currentSessionId.value ||
        isManualSplit(block) ||
        isSplitSource(block) ||
        occupied.has(key(block.sessionId, getScheduleStage(block), block.scheduleId)) ||
        historical.has(key(block.sessionId, getScheduleStage(block), String(block.scheduleId))));
      refreshTrackListAfterCleanup();
      return;
    }
    const activePoolIds = new Set(itemPool.value.map((item) => item.id));
    const groups = {};

    const getGroupKey = (task) => {
      const ctx = scheduleContext(task);
      return JSON.stringify([task.sessionId || 'S_DEFAULT', ctx.stage, ctx.field, ctx.id]);
    };

    scheduledTasks.value.forEach((task) => {
      if (task.templateId || task.isCalendarEvent) return;
      const key = getGroupKey(task);
      if (!key) return;
      if (!groups[key]) groups[key] = [];
      groups[key].push(task);
    });

    const schedulesKeepSet = new Set();

    Object.entries(groups).forEach(([key, scheduleBlocks]) => {
      scheduleBlocks.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));

      const [sessionId] = JSON.parse(key);
      const view = scheduleContext(scheduleBlocks[0]).view;
      const poolItems = itemPool.value.filter((item) => {
        if ((item.sessionId || 'S_DEFAULT') !== sessionId) return false;
        return (hasStableScheduleLinks(settings) ? !!resolveItemSchedule(settings, item, view, scheduleBlocks) : itemMatchesSchedule(item, scheduleBlocks[0])) && peekItemSplitState(item, view).active !== false;
      });

      const taskMap = new Map();
      poolItems.forEach((item) => {
        let index = hasStableScheduleLinks(settings)
          ? scheduleBlocks.indexOf(resolveItemSchedule(settings, item, view, scheduleBlocks))
          : parseInt(peekItemSplitState(item, view).sectionIndex, 10);
        if (Number.isNaN(index)) index = 0;
        if (!taskMap.has(index)) taskMap.set(index, []);
        taskMap.get(index).push(item);
      });

      let newBlockIndex = 0;
      scheduleBlocks.forEach((block, oldIndex) => {
        const relatedTasks = taskMap.get(oldIndex);
        if (!relatedTasks || relatedTasks.length === 0) return;

        schedulesKeepSet.add(block.scheduleId);
        if (oldIndex !== newBlockIndex) {
          relatedTasks.forEach((item) => {
            if (!hasStableScheduleLinks(settings)) writeSplitState(item, view, { sectionIndex: newBlockIndex });
          });
        }
        newBlockIndex++;
      });
    });

    scheduledTasks.value = scheduledTasks.value.filter((task) => {
      if (task.isCalendarEvent) return true;
      if ((task.sessionId || 'S_DEFAULT') !== currentSessionId.value) return true;
      if (hasHistoricalWork(task)) return true;
      if (isManualSplit(task)) return true;
      if (isSplitSource(task)) return true;
      if (hasStableScheduleLinks(settings)) return itemPool.value.some(item =>
        (item.sessionId || 'S_DEFAULT') === (task.sessionId || 'S_DEFAULT') &&
        peekItemSplitState(item, scheduleContext(task).view).active !== false &&
        !!resolveItemSchedule(settings, item, scheduleContext(task).view, [task]));
      if (task.templateId) return activePoolIds.has(task.templateId);
      return schedulesKeepSet.has(task.scheduleId);
    });

  }

  function pruneEmptySchedules() {
    const listData = trackListData.value;
    if (!listData.schedules || listData.schedules.length === 0) return;

    const stable = hasStableScheduleLinks(settings);
    const view = listData.viewType || sidebarTab.value;
    for (let index = listData.schedules.length - 1; index >= 0; index--) {
      if (listData.items.some(item => getTrackListSectionIndex(settings, item, view, listData.schedules) === index)) continue;

      const scheduleToRemove = listData.schedules[index];
      if (scheduleToRemove.isCalendarEvent || hasHistoricalWork(scheduleToRemove) ||
          isManualSplit(scheduleToRemove) || isSplitSource(scheduleToRemove)) continue;
      scheduledTasks.value = removeScheduledBlock(settings, itemPool.value, scheduledTasks.value, scheduleToRemove);
      listData.schedules.splice(index, 1);

      if (!stable) listData.items.forEach((item) => {
        if (item.sectionIndex > index) {
          item.sectionIndex--;
          writeSplitState(item, listData.viewType || sidebarTab.value, { sectionIndex: item.sectionIndex });
        }
      });
    }

    listData.totalSections = listData.schedules.length;
    if (listData.totalSections === 0) {
      showTrackList.value = false;
    } else if (listData.currentSectionIndex >= listData.totalSections) {
      listData.currentSectionIndex = listData.totalSections - 1;
    }
  }

  function moveDivider(dividerIndex, direction, shouldSaveHistory = true) {
    const upperSection = dividerIndex - 1;
    const lowerSection = dividerIndex;
    const { items, schedules, viewType } = trackListData.value;
    const view = viewType || sidebarTab.value;
    const inSection = section => item => getTrackListSectionIndex(settings, item, view, schedules) === section;
    const movedItem = direction === 'up' ? items.findLast(inSection(upperSection))
      : direction === 'down' ? items.find(inSection(lowerSection)) : null;
    if (!movedItem) return false;

    const destination = direction === 'up' ? lowerSection : upperSection;
    const target = schedules?.[destination];
    if (!target) return false;
    if (hasStableScheduleLinks(settings)) {
      const move = planWorkPartMove(settings, itemPool.value, scheduledTasks.value, movedItem, view, target);
      if (!move) return false;
      assignItemSchedule(settings, movedItem, view, move.target, destination, move.returnScheduleIds);
    } else {
      assignItemSchedule(settings, movedItem, view, target, destination);
    }
    if (typeof setItemSplitState === 'function') setItemSplitState(movedItem, view, { sectionIndex: destination });
    if (shouldSaveHistory) pushHistory();
    return true;
  }

  function moveTask(task, direction) {
    let updated = false;
    const isMonth = currentView?.value === 'month';

    const checkMonthViewSwitch = (dateStr) => {
      if (!isMonth || !viewDate) return;
      const newDate = new Date(dateStr);
      const currentDate = new Date(viewDate.value);
      if (newDate.getMonth() !== currentDate.getMonth() || newDate.getFullYear() !== currentDate.getFullYear()) {
        viewDate.value = newDate;
      }
    };

    const type = viewFromStage(getScheduleStage(task));

    if (direction === 'up') {
      if (isMonth) {
        const newDate = addDaysToDate(task.date, -7);
        if (checkOverlap(newDate, task.startTime, task.estDuration, task.scheduleId, type, task)) {
          return;
        }
        if (newDate !== task.date) {
          pushHistory();
          task.date = newDate;
          updated = true;
          checkMonthViewSwitch(newDate);
        }
      } else {
        const newTime = addMinutesToTime(task.startTime, -30);
        if (checkOverlap(task.date, newTime, task.estDuration, task.scheduleId, type, task)) {
          return;
        }
        if (newTime !== task.startTime) {
          pushHistory();
          task.startTime = newTime;
          updated = true;
        }
      }
    } else if (direction === 'down') {
      if (isMonth) {
        const newDate = addDaysToDate(task.date, 7);
        if (checkOverlap(newDate, task.startTime, task.estDuration, task.scheduleId, type, task)) {
          return;
        }
        if (newDate !== task.date) {
          pushHistory();
          task.date = newDate;
          updated = true;
          checkMonthViewSwitch(newDate);
        }
      } else {
        const newTime = addMinutesToTime(task.startTime, 30);
        if (checkOverlap(task.date, newTime, task.estDuration, task.scheduleId, type, task)) {
          return;
        }
        if (newTime !== task.startTime) {
          pushHistory();
          task.startTime = newTime;
          updated = true;
        }
      }
    } else if (direction === 'left') {
      const newDate = addDaysToDate(task.date, -1);
      if (checkOverlap(newDate, task.startTime, task.estDuration, task.scheduleId, type, task)) {
        return;
      }
      if (newDate !== task.date) {
        pushHistory();
        task.date = newDate;
        updated = true;
        if (isMonth) {
          checkMonthViewSwitch(newDate);
        } else if (currentView?.value === 'week') {
          const weekDays = getCurrentWeekDays();
          if (weekDays[0] && newDate < weekDays[0].dateStr && viewDate) viewDate.value = new Date(newDate);
        }
      }
    } else if (direction === 'right') {
      const newDate = addDaysToDate(task.date, 1);
      if (checkOverlap(newDate, task.startTime, task.estDuration, task.scheduleId, type, task)) {
        return;
      }
      if (newDate !== task.date) {
        pushHistory();
        task.date = newDate;
        updated = true;
        if (isMonth) {
          checkMonthViewSwitch(newDate);
        } else if (currentView?.value === 'week') {
          const weekDays = getCurrentWeekDays();
          if (weekDays[6] && newDate > weekDays[6].dateStr && viewDate) viewDate.value = new Date(newDate);
        }
      }
    }

    void updated;
  }

  function getOverlapCount(targetTask) {
    const dayTasks = scheduledTasks.value.filter((task) => task.date === targetTask.date);
    const targetStart = timeToMinutes(targetTask.startTime);
    const targetEnd = targetStart + parseTime(targetTask.estDuration) / 60;

    let overlapCount = 0;
    for (const task of dayTasks) {
      if (task.scheduleId === targetTask.scheduleId) continue;

      const taskStart = timeToMinutes(task.startTime);
      const taskEnd = taskStart + parseTime(task.estDuration) / 60;

      if (targetStart < taskEnd && targetEnd > taskStart) {
        overlapCount++;
      }
    }

    return overlapCount;
  }

  function isTaskGhost(task) {
    const taskSession = task.sessionId || 'S_DEFAULT';
    if (taskSession !== currentSessionId.value) return true;
    if (task.isCalendarEvent) return false;

    if (!task.stage && !task.musicianId && !task.editorId && !task.projectId) return false;
    return getScheduleStage(task) !== stageFromView(sidebarTab.value);
  }

  function getScheduleColor(task) {
    return task.isCalendarEvent ? '#007aff' : getTaskStatusColor(getScheduleStatus(task), getScheduleStage(task));
  }

  function getDisplayedScheduleDuration(task) {
    const draft = refs.resizing?.value || refs.mobileResizeState;
    return draft?.task && isSameScheduledBlock(task, draft.task) ? draft.draftDuration : task.estDuration;
  }

  const bookingLanes = computed(() => layoutBookingLanes(
    getVisibleBookings(), timeToMinutes, task => parseTime(getDisplayedScheduleDuration(task)) / 60,
  ));

  function getTaskStyle(task) {
    const [hours, minutes] = task.startTime.split(':').map(Number);
    const top = ((hours - settings.startHour) * 60 + minutes) * pxPerMin.value;
    const height = (parseTime(getDisplayedScheduleDuration(task)) / 60) * pxPerMin.value;
    const slot = bookingLanes.value.get(task);

    return {
      top: `${top}px`,
      height: `${height}px`,
      '--task-border': getScheduleColor(task),
      zIndex: isTaskGhost(task) ? 1 : 20,
      ...(slot && {
        left: `calc(${slot.lane / slot.count * 100}% + 4px)`,
        right: `calc(${(slot.count - slot.lane - 1) / slot.count * 100}% + 2px)`,
      }),
    };
  }

  function getBlockTitle(task) {
    if (task.isCalendarEvent) return task.calendarTitle || '未命名日程';
    const ctx = scheduleContext(task);
    if (ctx.stage === 'edit' && task.editorId) return getNameById(task.editorId, 'musician');
    if (ctx.stage === 'rec' && task.musicianId) return getNameById(task.musicianId, 'musician');
    if (ctx.legacyProject) return getNameById(task.projectId, 'project');
    if (task.stage) return '未分配';
    if (task.instrumentId) return getNameById(task.instrumentId, 'instrument');
    return '未命名日程';
  }

  function hasRecordingInfo(task) {
    const hasPopulatedField = (info) => {
      if (!info) return false;
      return !!(
        (info.studio && info.studio.trim()) ||
        (info.engineer && info.engineer.trim()) ||
        (info.operator && info.operator.trim()) ||
        (info.assistant && info.assistant.trim()) ||
        (info.notes && info.notes.trim())
      );
    };

    return hasPopulatedField(task.recordingInfo) || hasPopulatedField(task.editInfo);
  }

  return {
    autoResizeSchedules,
    scheduledTemplateIds,
    isScheduled,
    checkOverlap,
    addMinutesToTime,
    getMins,
    cleanupEmptySchedules,
    pruneEmptySchedules,
    moveDivider,
    moveTask,
    getOverlapCount,
    isTaskGhost,
    getTaskStyle,
    getDisplayedScheduleDuration,
    getScheduleColor,
    getBlockTitle,
    hasRecordingInfo,
    hasScheduleSplit,
  };
}
