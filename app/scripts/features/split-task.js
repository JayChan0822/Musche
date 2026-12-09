import { assignItemSchedule, clearItemScheduleLinks, hasStableScheduleLinks, resolveItemSchedule } from '../utils/stable-schedule.js';
import { getAssigneeId, getScheduleStage, ownerKeyForStage, stageFromView, updateInstrumentDerivedName, viewFromStage } from '../utils/workflow.js';
import { matchesScheduleReference, scheduleMatches, scheduleStudioAssignment } from '../utils/schedule-context.js';
import { bookingReturnPath } from '../domain/booking-operations.js';
import { detachPreviousWorkAttempt, getPartAllocation } from '../utils/workflow-ledger.js';
import { formatClock } from '../utils/time.js';
import { reactive, toRaw } from 'vue';

export function registerSplitTaskFeature(context) {
  const { refs, split, utils, actions, state = {} } = context;
  const { settings } = state;
  const {
    showSplitModal,
    itemPool,
    scheduledTasks,
    trackListData,
    currentSessionId,
    showTrackList,
  } = refs;
  const {
    createHiddenSplitState,
    deactivateItemInView,
    getConnectedSplitItemIds,
    getSplitViewState,
    hasVisibleSplitStateInAnyView,
    isItemVisibleInView,
    peekSplitViewState = getSplitViewState,
    setItemSplitState,
    syncLegacySplitFields,
  } = split;
  const {
    parseTime,
    timeToMinutes,
    formatSecs,
    generateUniqueId,
    calculateEstTime,
  } = utils;
  const {
    getCurrentSplitView,
    syncItemForView,
    ensureItemRecords,
    openAlertModal,
    openInputModal,
    pushHistory,
    autoUpdateEfficiency,
    autoSortTrackList,
    checkOverlap = () => false,
  } = actions;

  const splitState = reactive({
    task: null,
    viewType: null,
    partNumber: 1,
    totalSec: 0,
    splitPoint: 0,
    part1Str: '00:00',
    part2Str: '00:00',
  });

  const cloneObject = (value) => (value ? JSON.parse(JSON.stringify(value)) : {});
  const getOtherViewType = (viewType) => (viewType === 'project' ? 'musician' : 'project');
  const sessionOf = item => item.sessionId || 'S_DEFAULT';
  const sessionItems = (item, pool = itemPool.value) => pool.filter(member => sessionOf(member) === sessionOf(item));

  const checkCanSplit = (item) => {
    const viewType = getCurrentSplitView();
    const siblings = sessionItems(item);
    const directChild = siblings.find((task) => (
      isItemVisibleInView(task, viewType) &&
      getSplitViewState(task, viewType).splitFromId === item.id
    ));

    if (directChild) {
      let lastNode = directChild;
      let safeGuard = 0;

      while (safeGuard < 100) {
        const nextChild = siblings.find((task) => (
          isItemVisibleInView(task, viewType) &&
          getSplitViewState(task, viewType).splitFromId === lastNode.id
        ));
        if (nextChild) {
          lastNode = nextChild;
        } else {
          break;
        }
        safeGuard++;
      }

      const targetName = getSplitViewState(lastNode, viewType).splitTag || '最后一个部分';

      openAlertModal(
        '禁止拆分',
        `当前任务已进行过拆分（存在后续 Part），\n请寻找【${targetName}】进行拆分。`,
      );
      return false;
    }
    return true;
  };

  const checkCanDeleteSplit = (item, { viewType = getCurrentSplitView(), wholeTask = false } = {}) => {
    const otherView = getOtherViewType(viewType);
    const views = wholeTask && !peekSplitViewState(item, viewType).splitFromId ? [viewType, otherView] : [viewType];
    for (const view of views) {
      const child = sessionItems(item).find(task => isItemVisibleInView(task, view) &&
        peekSplitViewState(task, view).splitFromId === item.id);
      if (child) {
        const name = peekSplitViewState(child, view).splitTag || '后续部分';
        openAlertModal('无法删除', `检测到后续任务 ${name}。请从最后一个 Part 开始逐段合并。`);
        return false;
      }
    }
    if (views.length > 1 && peekSplitViewState(item, otherView).splitFromId) {
      openAlertModal('无法删除', '该任务在另一阶段属于拆分分段，请切到对应阶段合并。');
      return false;
    }
    return true;
  };

  const getFamilyTotalDuration = (targetItem) => {
    const viewType = getCurrentSplitView();
    const items = sessionItems(targetItem);
    const connected = getConnectedSplitItemIds(items, targetItem.id, viewType);

    return items.reduce((sum, item) => {
      const part = peekSplitViewState(item, viewType);
      return connected.has(item.id) && isItemVisibleInView(item, viewType) ? sum + parseTime(part.musicDuration) : sum;
    }, 0);
  };

  const getSplitFamilyMembers = (item, pool = itemPool.value) => {
    const items = sessionItems(item, pool);
    const connectedIds = getConnectedSplitItemIds(items, item.id);
    return items.filter(member => connectedIds.has(member.id));
  };

  const syncFamilyLegacyFields = (item, viewType, workspace) => {
    getSplitFamilyMembers(item, workspace?.pool).forEach((member) => syncLegacySplitFields(member, viewType));
  };

  const syncFamilySharedIdentity = (item, fields, workspace = { settings, pool: itemPool.value, tasks: scheduledTasks.value }) => {
    const { settings, pool, tasks } = workspace;
    const sessionId = sessionOf(item);
    const familyMembers = getSplitFamilyMembers(item, pool);
    const familyIds = new Set(familyMembers.map(member => member.id));
    const schedules = tasks.filter(task => sessionOf(task) === sessionId && !task.isCalendarEvent);
    const directBookings = schedules.filter(task => familyIds.has(task.templateId));
    const stableLinks = hasStableScheduleLinks(settings);
    const otherItems = stableLinks ? sessionItems(item, pool).filter(member => !familyIds.has(member.id)) : [];
    const ownerChanges = new Map();
    for (const stage of ['rec', 'edit']) {
      const ownerKey = ownerKeyForStage(stage);
      const owner = fields[ownerKey];
      if (owner === undefined) continue;
      const view = viewFromStage(stage);
      const bookings = new Set(directBookings.filter(task => getScheduleStage(task) === stage));
      if (stableLinks) {
        for (const member of familyMembers) {
          const booking = resolveItemSchedule(settings, member, view, schedules);
          if (booking) bookings.add(booking);
        }
      }
      for (const booking of bookings) {
        if (getAssigneeId(booking, stage) === owner) continue;
        if ((booking.templateId != null && !familyIds.has(booking.templateId)) || otherItems.some(other =>
          matchesScheduleReference(booking, other, stage, getPartAllocation(settings, other, stage)?.scheduleId))) {
          throw new Error('此任务与其他任务合用一个排期。请先在曲目列表将此任务安排到独立排期，再更换人员。');
        }
        ownerChanges.set(booking, { stage, ownerKey, owner });
      }
    }

    const instrumentName = (id) => settings?.instruments?.find((instrument) => String(instrument.id) === String(id))?.name;
    familyMembers.forEach((member) => {
      if (fields.projectId !== undefined) member.projectId = fields.projectId;
      if (fields.instrumentId !== undefined) {
        const previousId = member === item ? fields.previousInstrumentId ?? member.instrumentId : member.instrumentId;
        updateInstrumentDerivedName(member, instrumentName(previousId), instrumentName(fields.instrumentId));
        member.instrumentId = fields.instrumentId;
      }
      if (fields.musicianId !== undefined && member.musicianId !== fields.musicianId) {
        detachPreviousWorkAttempt(settings, member, 'rec', fields.musicianId);
        member.musicianId = fields.musicianId;
      }
      if (fields.editorId !== undefined && member.editorId !== fields.editorId) {
        detachPreviousWorkAttempt(settings, member, 'edit', fields.editorId);
        member.editorId = fields.editorId;
      }
      if (fields.group !== undefined) member.group = fields.group;
    });

    directBookings.forEach((task) => {
      if (fields.projectId !== undefined) task.projectId = fields.projectId;
      if (fields.instrumentId !== undefined) {
        updateInstrumentDerivedName(task, instrumentName(task.instrumentId), instrumentName(fields.instrumentId));
        task.instrumentId = fields.instrumentId;
      }
    });
    for (const [booking, { stage, ownerKey, owner }] of ownerChanges) {
      booking.stage = stage;
      booking[ownerKey] = owner;
      if (Object.hasOwn(booking, 'assigneeId')) booking.assigneeId = owner;
    }
  };

  const syncFamilyOrchestration = (item, newOrch, workspace) => {
    getSplitFamilyMembers(item, workspace?.pool).forEach((member) => {
      if (member.orchestration !== newOrch) {
        member.orchestration = newOrch;
      }
    });
  };

  const syncScheduledDurationsFromFamily = (item, viewType = null, workspace) => {
    const familyMembers = getSplitFamilyMembers(item, workspace?.pool);
    const familyById = new Map(familyMembers.map((member) => [member.id, member]));

    (workspace?.tasks || scheduledTasks.value).forEach((task) => {
      if (sessionOf(task) !== sessionOf(item)) return;
      if (viewType && getScheduleStage(task) !== stageFromView(viewType)) return;
      const template = familyById.get(task.templateId);
      if (!template) return;

      const taskViewType = viewFromStage(getScheduleStage(task));
      const taskState = peekSplitViewState(template, taskViewType);

      task.musicDuration = taskState.musicDuration || template.musicDuration;
      task.estDuration = taskState.estDuration || template.estDuration;
      task.ratio = template.ratio;
    });
  };

  const updateSplitStrings = () => {
    const part1Seconds = splitState.splitPoint;
    const part2Seconds = splitState.totalSec - splitState.splitPoint;
    splitState.part1Str = formatSecs(part1Seconds);
    splitState.part2Str = formatSecs(part2Seconds);
  };

  const openSplitSlider = (item) => {
    if (!checkCanSplit(item)) return;

    const viewType = getCurrentSplitView();
    const totalSec = parseTime(peekSplitViewState(item, viewType).musicDuration);
    if (!(totalSec >= 2)) {
      openAlertModal('无法拆分', '谱面时长至少需要两秒。');
      return;
    }

    syncItemForView(item, viewType);
    splitState.task = item;
    splitState.viewType = viewType;
    splitState.partNumber = getBaseSplitNumber(item, viewType);
    splitState.totalSec = totalSec;
    splitState.splitPoint = Math.floor(splitState.totalSec / 2);

    updateSplitStrings();
    showSplitModal.value = true;
  };

  const onSplitSliderInput = () => {
    updateSplitStrings();
  };

  const getBaseSplitNumber = (item, viewType) => {
    let baseNum = 1;
    const itemState = getSplitViewState(item, viewType);
    if (itemState.splitTag) {
      const match = String(itemState.splitTag).match(/Part\s*(\d+)/i);
      if (match && match[1]) baseNum = parseInt(match[1], 10);
    }
    return baseNum;
  };

  const createSplitRemainderTask = (item, viewType, remainingStr, baseNum, sectionIndex = 0) => {
    const newRatio = item.ratios?.[viewType] || item.ratio || 20;
    const newEst = calculateEstTime(remainingStr, newRatio);
    const newTask = {
      id: generateUniqueId('T'),
      sessionId: item.sessionId || currentSessionId.value,
      projectId: item.projectId,
      instrumentId: item.instrumentId,
      musicianId: item.musicianId,
      editorId: item.editorId || '',
      name: item.name,
      instrumentNameSuffix: item.instrumentNameSuffix,
      workflowStatus: { rec: 'not-started', edit: 'not-started' },
      ratio: newRatio,
      group: item.group || '',
      recordingInfo: cloneObject(item.recordingInfo),
      editInfo: cloneObject(item.editInfo),
      orchestration: item.orchestration || '',
      roster: cloneObject(item.roster),
      // musicDuration/estDuration/sectionIndex/splitTag/splitFromId 由
      // 下方 syncLegacySplitFields 从视图态回填（顶层赋值会被覆盖，勿在此写）；
      // 如果排到了后续日程，scheduleRemainder 会更新分节索引。
    };

    ensureItemRecords(newTask);
    setItemSplitState(newTask, viewType, {
      active: true,
      splitFromId: item.id,
      splitTag: `Part ${baseNum + 1}`,
      musicDuration: remainingStr,
      estDuration: newEst,
      sectionIndex,
    });
    setItemSplitState(newTask, getOtherViewType(viewType), createHiddenSplitState());
    syncLegacySplitFields(newTask, viewType);

    return newTask;
  };

  const scheduleRemainder = (list, item, newTask, viewType) => {
    const source = resolveItemSchedule(settings, item, viewType, list.schedules);
    if (!source) return;
    const index = list.schedules.indexOf(source) + 1;
    let target = list.schedules[index];
    if (!target) {
      const stage = stageFromView(viewType);
      const start = timeToMinutes(source.startTime) + Math.ceil(parseTime(source.estDuration) / 60);
      const startTime = formatClock(Math.floor(start / 60), start % 60);
      const booking = {
        scheduleId: generateUniqueId('S'),
        splitFromScheduleId: source.scheduleId,
        templateId: newTask.id,
        sessionId: sessionOf(source),
        stage,
        musicianId: source.musicianId || '',
        editorId: source.editorId || '',
        projectId: source.projectId || '',
        instrumentId: source.instrumentId || '',
        date: source.date,
        startTime,
        estDuration: newTask.estDuration,
        trackCount: 1,
        ratio: newTask.ratio,
        musicDuration: newTask.musicDuration,
        ...scheduleStudioAssignment(source, stage),
      };
      const limit = Math.min(settings?.endHour ?? 24, 24) * 60;
      if (!source.startTime || !source.date || !Number.isFinite(start) ||
          start + parseTime(booking.estDuration) / 60 > limit ||
          checkOverlap(booking.date, startTime, booking.estDuration, null, viewType, booking)) {
        return;
      }
      scheduledTasks.value.push(booking);
      target = scheduledTasks.value.at(-1);
      list.schedules.push(target);
      list.totalSections = list.schedules.length;
    }
    if (!scheduleMatches(target, source)) return;
    const sourceAllocation = getPartAllocation(settings || {}, item, stageFromView(viewType));
    assignItemSchedule(settings, newTask, viewType, target, index, bookingReturnPath(source, target, sourceAllocation));
  };

  const applySplit = (item, viewType, totalSec, splitPoint) => {
    const live = item && sessionItems(item).find(member => member.id === item.id);
    const part = live && peekSplitViewState(live, viewType);
    if (toRaw(live) !== toRaw(item) || !part?.active || sessionOf(item) !== (currentSessionId.value || 'S_DEFAULT') ||
        getCurrentSplitView() !== viewType || parseTime(part.musicDuration) !== totalSec) {
      openAlertModal('任务已变化', '请重新打开拆分窗口后再试。');
      return false;
    }
    if (!checkCanSplit(item)) return false;

    const first = formatSecs(splitPoint);
    const remaining = formatSecs(totalSec - splitPoint);
    const baseNum = getBaseSplitNumber(item, viewType);
    setItemSplitState(item, viewType, {
      active: true,
      musicDuration: first,
      estDuration: calculateEstTime(first, item.ratios?.[viewType] || item.ratio || 20),
      splitTag: `Part ${baseNum}`,
    });
    syncLegacySplitFields(item, viewType);
    const newTask = createSplitRemainderTask(item, viewType, remaining, baseNum, -1);
    itemPool.value.push(newTask);
    const list = showTrackList.value && trackListData.value;
    if (list?.items?.some(row => toRaw(row) === toRaw(live))) {
      if (list.schedules) scheduleRemainder(list, item, newTask, viewType);
      list.items.push(itemPool.value.at(-1));
      autoSortTrackList();
    }
    pushHistory();
    const owner = getAssigneeId(item, stageFromView(viewType));
    if (owner) autoUpdateEfficiency(owner, viewType);
    return true;
  };

  const confirmSplitSlider = () => {
    const { task, viewType, totalSec, splitPoint } = splitState;
    if (!task || !showSplitModal.value) return;
    if (!Number.isInteger(splitPoint) || splitPoint <= 0 || splitPoint >= totalSec) {
      openAlertModal('无效拆分', '请拖动滑块选择一个中间的时间点。');
      return;
    }

    applySplit(task, viewType, totalSec, splitPoint);
    splitState.task = null;
    showSplitModal.value = false;
  };

  const splitTrack = (item) => {
    if (!checkCanSplit(item)) return;

    const viewType = getCurrentSplitView();
    const totalMusicStr = getSplitViewState(item, viewType).musicDuration;
    if (!totalMusicStr || totalMusicStr === '00:00') {
      openAlertModal('无法拆分', '该曲目没有设置谱面时长。');
      return;
    }

    openInputModal(
      '拆分任务 (留待下次)',
      '',
      '请输入 剩余 谱面时长 (例如 01:30)',
      (remainingStr) => {
        if (!/^\d{1,2}:\d{2}$/.test(remainingStr)) {
          openAlertModal('格式错误', '请输入正确的时间格式 (MM:SS)');
          return;
        }

        const totalSec = parseTime(totalMusicStr);
        const remainSec = parseTime(remainingStr);

        if (remainSec <= 0 || remainSec >= totalSec) {
          openAlertModal('数值错误', '剩余时长必须小于总时长且大于0。');
          return;
        }

        applySplit(item, viewType, totalSec, totalSec - remainSec);
      },
      `总长 ${totalMusicStr}。`,
    );
  };

  const restoreSplitTime = (taskInput, { viewType = getCurrentSplitView(), notify = true } = {}) => {
    const items = sessionItems(taskInput);
    const taskToDelete = items.find((item) => item.id === taskInput.id);

    if (!taskToDelete || !getSplitViewState(taskToDelete, viewType).splitFromId) return false;

    const parent = items.find(
      (item) => item.id === getSplitViewState(taskToDelete, viewType).splitFromId,
    );
    if (!parent || !peekSplitViewState(parent, viewType).active) return false;

    const parentState = getSplitViewState(parent, viewType);
    const childState = getSplitViewState(taskToDelete, viewType);
    const parentSec = parseTime(parentState.musicDuration);
    const childSec = parseTime(childState.musicDuration);

    if (parentSec > 0 && childSec > 0) {
      const newTotal = formatSecs(parentSec + childSec);
      setItemSplitState(parent, viewType, {
        musicDuration: newTotal,
        estDuration: calculateEstTime(newTotal, parent.ratios?.[viewType] || parent.ratio || 20),
      });
      syncLegacySplitFields(parent, viewType);

      const orphans = items.filter((item) => (
        isItemVisibleInView(item, viewType) &&
        getSplitViewState(item, viewType).splitFromId === taskToDelete.id
      ));
      if (orphans.length > 0) {
        orphans.forEach((orphan) => {
          setItemSplitState(orphan, viewType, { splitFromId: parent.id });
          syncLegacySplitFields(orphan, viewType);
        });
      }

      const isParentAlsoChild = !!getSplitViewState(parent, viewType).splitFromId;

      if (isParentAlsoChild && notify) {
        openAlertModal(
          '时间已归还',
          `当前任务已逐级合并回上一层 (${getSplitViewState(parent, viewType).splitTag})。`,
        );
      } else if (!isParentAlsoChild) {
        const hasChildren = items.some((item) =>
          item.id !== taskToDelete.id &&
          isItemVisibleInView(item, viewType) &&
          getSplitViewState(item, viewType).splitFromId === parent.id,
        );

        if (!hasChildren) {
          setItemSplitState(parent, viewType, { splitTag: '' });
          syncLegacySplitFields(parent, viewType);
          if (notify) openAlertModal(
            '合并完成',
            `拆分任务已全部合并回原任务。\n现有时长: ${newTotal}`,
          );
        } else if (notify) {
          openAlertModal(
            '时间已归还',
            '时间已合并回 Part 1。\n(标签保留，因为仍有后续部分存在)',
          );
        }
      }

      deactivateItemInView(taskToDelete, viewType);
      clearItemScheduleLinks(settings, taskToDelete, [stageFromView(viewType)]);
      if (hasVisibleSplitStateInAnyView(taskToDelete)) {
        syncLegacySplitFields(taskToDelete, getOtherViewType(viewType));
        return false;
      }
      return true;
    }
    return false;
  };

  return {
    splitState,
    checkCanSplit,
    checkCanDeleteSplit,
    getFamilyTotalDuration,
    getSplitFamilyMembers,
    syncFamilyLegacyFields,
    syncFamilySharedIdentity,
    syncFamilyOrchestration,
    syncScheduledDurationsFromFamily,
    openSplitSlider,
    onSplitSliderInput,
    updateSplitStrings,
    confirmSplitSlider,
    splitTrack,
    restoreSplitTime,
  };
}
