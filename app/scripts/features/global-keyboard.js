import { nextSidebarTab } from '../utils/sidebar-tabs.js';
import { peekItemSplitState } from '../utils/split-state.js';
import { clearItemScheduleLinks, hasStableScheduleLinks } from '../utils/stable-schedule.js';
import { findScheduledBlock } from '../utils/schedule-context.js';

export function registerGlobalKeyboardFeature(context) {
  const { refs, state = {}, actions = {} } = context;
  const falseRef = () => ({ value: false });
  const nullRef = () => ({ value: null });
  const setRef = () => ({ value: new Set() });
  const listRef = () => ({ value: [] });

  const {
    showSettings = falseRef(),
    showEditor = falseRef(),
    showTrackList = falseRef(),
    trackListPinned = falseRef(),
    showAuthModal = falseRef(),
    showCropModal = falseRef(),
    showMobileMenu = falseRef(),
    showColorPickerModal = falseRef(),
    showMobileTaskInput = falseRef(),
    showQuickAddModal = falseRef(),
    showRecInfoModal = falseRef(),
    showConfirmModal = falseRef(),
    showInputModal = falseRef(),
    showSplitModal = falseRef(),
    showCreditModal = falseRef(),
    showMidiManager = falseRef(),
    showMidiImportModal = falseRef(),
    showProjectInfoModal = falseRef(),
    showDurationPicker = falseRef(),
    showImportModal = falseRef(),
    showProfileMenu = falseRef(),
    showGroupSuggestions = falseRef(),
    activeRecDropdown = nullRef(),
    activeMidiGroupRow = nullRef(),
    activeDropdown = nullRef(),
    settingsGroupFocus = nullRef(),
    selectedTaskId = nullRef(),
    selectedPoolIds = setRef(),
    selectedSource = nullRef(),
    isMobile = falseRef(),
    currentSessionId = nullRef(),
    currentView = nullRef(),
    sidebarTab = nullRef(),
    scheduledTasks = listRef(),
    itemPool = listRef(),
    lastPoolFocusId = nullRef(),
    lastPoolClickId = nullRef(),
  } = refs;

  const activeImportMenu = state.activeImportMenu || { rowId: null };
  const expandedStatsIds = state.expandedStatsIds || new Set();

  const {
    closePicker = () => {},
    closeConfirmModal = () => {},
    closeInputModal = () => {},
    closeImportMenu = () => {},
    undo = () => {},
    redo = () => {},
    switchView = () => {},
    getSwitchViewTarget = () => undefined,
    selectTask = () => {},
    moveTask = () => {},
    checkCanDeleteSplit = () => true,
    restoreSplitTime = () => true,
    cleanupEmptySchedules = () => {},
    clearSelection = () => {},
    pushHistory = () => {},
    cancelPendingTrackSave = () => {},
    removeBooking = () => false,
    getActiveElement = () => document.activeElement,
    queryActiveSidebarSelection = () => (
      document.querySelector('#sidebar .border-blue-600') ||
      document.querySelector('#sidebar .ring-2')
    ),
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    getSettings = () => ({ sessions: [] }),
    getSettingsNameFocus = () => nullRef(),
    getFilteredSidebarList = () => [],
    getProjectMidiGroups = () => [],
    getMidiManagerExpandedGroups = () => new Set(),
    getMusicianStats = () => [],
  } = actions;

  const isTypingInFormControl = () => {
    const activeElement = getActiveElement();
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement?.tagName);
  };

  const hasAnyModalOpen = () => (
    showSettings.value || showEditor.value || (showTrackList.value && !trackListPinned.value) ||
    showAuthModal.value || showCropModal.value || showMobileMenu.value ||
    showColorPickerModal.value || showMobileTaskInput.value ||
    showQuickAddModal.value || showRecInfoModal.value ||
    showConfirmModal.value || showInputModal.value ||
    showSplitModal.value || showCreditModal.value ||
    showMidiManager.value || showMidiImportModal.value ||
    showProjectInfoModal.value
  );

  const handleEscape = (event) => {
    if (showConfirmModal.value) { closeConfirmModal(); event.preventDefault(); return true; }
    if (showInputModal.value) { closeInputModal(); event.preventDefault(); return true; }
    if (showDurationPicker.value) { closePicker(); event.preventDefault(); return true; }
    if (showColorPickerModal.value) { showColorPickerModal.value = false; event.preventDefault(); return true; }

    if (showProjectInfoModal.value) {
      showProjectInfoModal.value = false;
      return true;
    }

    if (showQuickAddModal.value) {
      if (showGroupSuggestions.value) showGroupSuggestions.value = false;
      else showQuickAddModal.value = false;
      event.preventDefault();
      return true;
    }

    if (showRecInfoModal.value) {
      if (activeRecDropdown.value) activeRecDropdown.value = null;
      else showRecInfoModal.value = false;
      event.preventDefault();
      return true;
    }

    if (showSplitModal.value) { showSplitModal.value = false; event.preventDefault(); return true; }
    if (showCreditModal.value) { showCreditModal.value = false; event.preventDefault(); return true; }
    if (showCropModal.value) { showCropModal.value = false; event.preventDefault(); return true; }
    if (showImportModal.value) { showImportModal.value = false; event.preventDefault(); return true; }

    if (showMidiImportModal.value) {
      if (activeImportMenu.rowId) closeImportMenu();
      else showMidiImportModal.value = false;
      event.preventDefault();
      return true;
    }

    if (showMidiManager.value) {
      if (activeMidiGroupRow.value) activeMidiGroupRow.value = null;
      else showMidiManager.value = false;
      event.preventDefault();
      return true;
    }

    if (showTrackList.value && !trackListPinned.value) { showTrackList.value = false; event.preventDefault(); return true; }

    if (showMobileTaskInput.value) {
      if (activeDropdown.value) activeDropdown.value = null;
      else showMobileTaskInput.value = false;
      event.preventDefault();
      return true;
    }

    if (showEditor.value) {
      if (activeDropdown.value && activeDropdown.value.startsWith('edit_')) activeDropdown.value = null;
      else showEditor.value = false;
      event.preventDefault();
      return true;
    }

    if (showSettings.value) {
      const settingsNameFocus = getSettingsNameFocus();
      if (settingsNameFocus.value || settingsGroupFocus.value) {
        settingsNameFocus.value = null;
        settingsGroupFocus.value = null;
      } else {
        showSettings.value = false;
      }
      event.preventDefault();
      return true;
    }

    if (showMobileMenu.value) { showMobileMenu.value = false; event.preventDefault(); return true; }
    if (showProfileMenu.value) { showProfileMenu.value = false; event.preventDefault(); return true; }
    if (showAuthModal.value) { showAuthModal.value = false; event.preventDefault(); return true; }

    if (activeDropdown.value) { activeDropdown.value = null; event.preventDefault(); return true; }

    if (showTrackList.value && trackListPinned.value && getActiveElement()?.closest?.('.desktop-track-list-dock')) {
      showTrackList.value = false;
      event.preventDefault();
      return true;
    }

    if (selectedTaskId.value || selectedPoolIds.value.size > 0) {
      clearSelection();
      event.preventDefault();
      return true;
    }

    return false;
  };

  const handleShiftF = (event) => {
    if (!event.shiftKey || event.key.toLowerCase() !== 'f') return false;
    if (isTypingInFormControl()) return true;

    event.preventDefault();

    if (showMidiManager.value) {
      const midiGroups = getMidiManagerExpandedGroups();
      const allGroups = getProjectMidiGroups().map((group) => group.name);
      const isAllExpanded = allGroups.every((name) => midiGroups.has(name));

      if (isAllExpanded) {
        midiGroups.clear();
      } else {
        midiGroups.clear();
        allGroups.forEach((name) => midiGroups.add(name));
      }
      return true;
    }

    const allItems = getFilteredSidebarList();
    if (allItems.length > 0) {
      const isAllExpanded = allItems.every((item) => expandedStatsIds.has(item.id));
      if (isAllExpanded) {
        expandedStatsIds.clear();
      } else {
        allItems.forEach((item) => expandedStatsIds.add(item.id));
      }
    }
    return true;
  };

  const handleUndoRedo = (event) => {
    if (!(event.metaKey || event.ctrlKey)) return false;

    if (event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return true;
    }
    if (event.key.toLowerCase() === 'y') {
      event.preventDefault();
      redo();
      return true;
    }
    return false;
  };

  const handleTab = (event) => {
    if (event.key !== 'Tab') return false;

    event.preventDefault();
    if (event.altKey) {
      const sessions = getSettings().sessions;
      const currentIndex = sessions.findIndex((session) => session.id === currentSessionId.value);
      const nextIndex = event.shiftKey
        ? (currentIndex - 1 + sessions.length) % sessions.length
        : (currentIndex + 1) % sessions.length;
      // 只有 session 确实切换时才取消 pending 写回——单/零 session 时
      // 赋的是同一个 id（Vue 同值不触发），此时取消会白丢派生 ratio 重算。
      if (sessions.length > 0 && sessions[nextIndex].id !== currentSessionId.value) {
        cancelPendingTrackSave();
        currentSessionId.value = sessions[nextIndex].id;
      }
    } else if (event.shiftKey) {
      // 手机端没有周视图，Shift+Tab 不切视图
      if (isMobile.value) return true;
      currentView.value = currentView.value === 'week' ? 'month' : 'week';
      switchView(getSwitchViewTarget());
    } else {
      // 分类顺序取自 utils/sidebar-tabs.js，与手机端滑动、侧栏按钮同一份真源
      sidebarTab.value = nextSidebarTab(sidebarTab.value);
    }
    return true;
  };

  const getVisibleSidebarItemsForKeyboard = () => {
    const visibleItems = [];
    getMusicianStats().forEach((stat) => {
      if (expandedStatsIds.has(stat.id)) visibleItems.push(...stat.items);
    });
    return visibleItems;
  };

  const handleSidebarNavigation = (event) => {
    const isArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown' ||
      event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (selectedSource.value === 'schedule' || !isArrow) return false;

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const visibleItems = getVisibleSidebarItemsForKeyboard();
      if (visibleItems.length === 0) return true;

      let currentIdx = -1;
      const focusId = lastPoolFocusId.value || lastPoolClickId.value;
      if (focusId) currentIdx = visibleItems.findIndex((item) => item.id === focusId);

      const newIdx = currentIdx === -1
        ? (event.key === 'ArrowDown' ? 0 : visibleItems.length - 1)
        : (event.key === 'ArrowDown'
          ? Math.min(currentIdx + 1, visibleItems.length - 1)
          : Math.max(currentIdx - 1, 0));

      const targetItem = visibleItems[newIdx];
      if (targetItem) {
        selectTask(targetItem.id, 'pool', event);
        setTimeoutFn(() => {
          const activeEl = queryActiveSidebarSelection();
          if (activeEl) activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 0);
      }
      return true;
    }

    return false;
  };

  const handleScheduleMove = (event) => {
    if (!selectedTaskId.value || selectedSource.value !== 'schedule') return false;

    const task = findScheduledBlock(scheduledTasks.value, selectedTaskId.value, currentSessionId.value || 'S_DEFAULT');
    if (!task) return false;

    const keyMap = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    const direction = keyMap[event.key];
    if (direction) {
      event.preventDefault();
      moveTask(task, direction);
      return true;
    }
    return false;
  };

  const deleteSelectedPoolItems = () => {
    const viewType = sidebarTab.value === 'project' ? 'project' : 'musician';
    const inSession = item => (item.sessionId || 'S_DEFAULT') === (currentSessionId.value || 'S_DEFAULT');
    const selected = itemPool.value.filter(task => inSession(task) && selectedPoolIds.value.has(task.id));
    if (!selected.every(task => checkCanDeleteSplit(task, { viewType, wholeTask: true }))) return;

    const settings = getSettings();
    const removed = new Set();
    for (const task of selected) {
      const isPart = peekItemSplitState(task, viewType).splitFromId;
      if (!isPart || restoreSplitTime(task, { viewType })) {
        clearItemScheduleLinks(settings, task);
        removed.add(task.id);
      }
    }
    if (!hasStableScheduleLinks(settings)) {
      scheduledTasks.value = scheduledTasks.value.filter(task => !inSession(task) || !removed.has(task.templateId));
    }
    itemPool.value = itemPool.value.filter(item => !inSession(item) || !removed.has(item.id));
    cleanupEmptySchedules();
    clearSelection();
    pushHistory();
  };

  const deleteSelectedScheduleTask = async () => {
    const sessionId = currentSessionId.value || 'S_DEFAULT';
    const taskToDelete = findScheduledBlock(scheduledTasks.value, selectedTaskId.value, sessionId);

    if (taskToDelete && await removeBooking(taskToDelete, { expectedBlock: taskToDelete }) &&
        (currentSessionId.value || 'S_DEFAULT') === sessionId && selectedSource.value === 'schedule' &&
        String(selectedTaskId.value) === String(taskToDelete.scheduleId)) clearSelection();
  };

  const handleDelete = (event) => {
    if (event.key !== 'Backspace' && event.key !== 'Delete') return false;

    if (selectedSource.value === 'pool' && selectedPoolIds.value.size > 0) {
      deleteSelectedPoolItems();
      return true;
    }

    if (selectedTaskId.value && selectedSource.value === 'schedule') {
      void deleteSelectedScheduleTask();
      return true;
    }

    return false;
  };

  const handleGlobalKey = (event) => {
    const isAnyModalOpen = hasAnyModalOpen();

    if (event.key === 'Escape' && handleEscape(event)) return;
    if (handleShiftF(event)) return;
    if (handleUndoRedo(event)) return;

    if (isAnyModalOpen) return;
    if (isTypingInFormControl()) return;
    if (handleTab(event)) return;
    if (handleSidebarNavigation(event)) return;
    if (handleScheduleMove(event)) return;
    handleDelete(event);
  };

  return {
    handleGlobalKey,
  };
}
