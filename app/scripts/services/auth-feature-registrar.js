import { registerAuthFeature } from '../features/auth.js';

export function wireAuthFeature(assembly) {
    const {
        user,
        isDesktopApp,
        showAuthModal,
        authLoading,
        authForm,
        activeDropdown,
        showProfileMenu,
        showMobileMenu,
        tempAvatarUrl,
        tempNickname,
        localDataVersion,
        saveStatus,
        isSyncing,
        itemPool,
        scheduledTasks,
        currentSessionId,
    } = assembly.refs;
    const { settings } = assembly.state;
    const { formatUtils, idUtils } = assembly.utils;
    const { storageService, supabaseService } = assembly.services;
    return registerAuthFeature({
        refs: {
            user,
            isDesktopApp,
            showAuthModal,
            authLoading,
            authForm,
            activeDropdown,
            showProfileMenu,
            showMobileMenu,
            tempAvatarUrl,
            tempNickname,
            localDataVersion,
            saveStatus,
            isSyncing,
            itemPool,
            scheduledTasks,
            currentSessionId,
        },
        state: {
            settings,
        },
        utils: {
            formatDate: formatUtils.formatDate,
            ensureItemRecords: (...args) => assembly.features.ratio.ensureItemRecords(...args),
            calculateEstTime: (...args) => assembly.features.ratio.calculateEstTime(...args),
            generateUniqueId: idUtils.generateUniqueId,
        },
        services: {
            storageService,
            supabaseService,
        },
        actions: {
            pushHistory: (...args) => assembly.helpers.pushHistory(...args),
            openAlertModal: (...args) => assembly.helpers.openAlertModal(...args),
            openConfirmModal: (...args) => assembly.helpers.openConfirmModal(...args),
            // 登录/登出/恢复会整体替换 itemPool 与 currentSessionId：
            // pending 的录音写回 debounce 若不取消，会打在新数据上。
            cancelPendingTrackSave: () => assembly.helpers.cancelPendingTrackSave?.(),
            resetHistory: () => assembly.features.history.resetHistory(),
            canRefreshCloud: () => {
                const refs = assembly.refs;
                const activeElement = globalThis.document?.activeElement;
                const trackListBusy = refs.showTrackList.value && (!refs.trackListPinned?.value ||
                    refs.trackListInteracting?.value || refs.draggingSectionIndex?.value != null ||
                    (activeElement?.matches?.('input, textarea, select, [contenteditable]') &&
                      activeElement.closest('.desktop-track-list-dock')));
                return !refs.showEditor.value && !trackListBusy && !refs.showRecInfoModal?.value &&
                    !refs.showSplitModal?.value && !refs.showDurationPicker?.value && !refs.showSettings.value &&
                    !refs.showConfirmModal.value && !refs.showInputModal.value && !refs.resizing.value &&
                    !refs.isResizingMobile.value && !refs.draggingTaskElement.value && !refs.dragState.dragElClone;
            },

            setSaveStatus: (value) => {
                saveStatus.value = value;
            },
        },
    });
}
