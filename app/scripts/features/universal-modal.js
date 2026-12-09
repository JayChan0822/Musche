import { nextTick } from 'vue';

export function registerUniversalModalFeature(context) {
  const { refs, actions } = context;
  const {
    showConfirmModal,
    confirmModalConfig,
    showInputModal,
    inputModalConfig,
    universalInputRef,
  } = refs;

  const openAlertModal = (title, content, callback) => {
    confirmModalConfig.title = title;
    confirmModalConfig.content = content;
    confirmModalConfig.isAlert = true;
    confirmModalConfig.isDestructive = false;
    confirmModalConfig.confirmText = '我知道了';
    confirmModalConfig.onConfirm = callback;
    showConfirmModal.value = true;
  };

  const openConfirmModal = (
    title,
    content,
    onConfirm,
    isDestructive = false,
    confirmText = '确定',
    cancelText = '取消',
  ) => {
    confirmModalConfig.title = title;
    confirmModalConfig.content = content;
    confirmModalConfig.isAlert = false;
    confirmModalConfig.isDestructive = isDestructive;
    confirmModalConfig.confirmText = confirmText;
    confirmModalConfig.cancelText = cancelText;
    confirmModalConfig.onConfirm = onConfirm;
    showConfirmModal.value = true;
  };

  const dismissConfirmation = () => {
    showConfirmModal.value = false;
    confirmModalConfig.onConfirm = null;
    confirmModalConfig.onCancel = null;
  };

  const closeConfirmModal = () => {
    const cancel = confirmModalConfig.onCancel;
    dismissConfirmation();
    cancel?.();
  };

  const handleConfirmAction = () => {
    const confirm = confirmModalConfig.onConfirm;
    dismissConfirmation();
    confirm?.();
  };

  const openInputModal = (title, initialValue, placeholder, callback, hint = '') => {
    inputModalConfig.title = title;
    inputModalConfig.value = initialValue;
    inputModalConfig.placeholder = placeholder;
    inputModalConfig.callback = callback;
    inputModalConfig.hint = hint;
    showInputModal.value = true;

    nextTick(() => {
      if (universalInputRef.value) universalInputRef.value.focus();
      if (universalInputRef.value) universalInputRef.value.select();
    });
  };

  const closeInputModal = () => {
    showInputModal.value = false;
    inputModalConfig.callback = null;
  };

  const confirmInputModal = () => {
    if (!inputModalConfig.value.trim()) {
      // Preserve the previous permissive empty-input behavior.
    }

    if (inputModalConfig.callback) {
      inputModalConfig.callback(inputModalConfig.value.trim());
    }
    closeInputModal();
  };

  return {
    openAlertModal,
    openConfirmModal,
    closeConfirmModal,
    handleConfirmAction,
    openInputModal,
    closeInputModal,
    confirmInputModal,
  };
}
