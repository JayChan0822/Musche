import { computed } from 'vue';
import { withLoadingDialog } from '../services/loading-dialog.js';
import { describeSyncError, withCloudDeadline } from '../services/cloud-request.js';
import { registerWorkspaceSyncFeature } from './workspace-sync.js';

export function registerAuthFeature(context) {
  const { refs, services, actions } = context;
  const { user, showAuthModal, authLoading, authForm, activeDropdown,
    showProfileMenu, showMobileMenu, tempAvatarUrl, tempNickname } = refs;
  const { supabaseService } = services;
  const {
    openAlertModal,
    reloadPage = () => window.location.reload(),
    getLocationOrigin = () => window.location.origin,
    getUploadTextElement = () => document.getElementById('upload-text'),
    startupTimeoutMs,
  } = actions;
  const { loadSignedInWorkspace, prepareLogout, updateCachedProfile, ...sync } = registerWorkspaceSyncFeature(context);

  const userAvatar = computed(() => {
    if (user.value && user.value.user_metadata && user.value.user_metadata.avatar_url) {
      return user.value.user_metadata.avatar_url;
    }
    return null;
  });

  const userDisplayName = computed(() => {
    if (user.value && user.value.user_metadata && user.value.user_metadata.full_name) {
      return user.value.user_metadata.full_name;
    }
    return user.value ? user.value.email.split('@')[0] : 'Guest';
  });

  async function handleLogin() {
    if (authLoading.value) return;
    if (!authForm.email || !authForm.password) return openAlertModal('请输入邮箱和密码');
    try {
      return await withLoadingDialog('正在登录', '正在验证账号并加载日程…', performLogin);
    } catch (error) {
      openAlertModal('登录未完成', describeSyncError(error));
    } finally { authLoading.value = false; }
  }

  async function performLogin() {
    if (!authForm.email || !authForm.password) return openAlertModal('请输入邮箱和密码');
    authLoading.value = true;

    const { data, error } = await withCloudDeadline(supabaseService.signInWithPassword({
      email: authForm.email,
      password: authForm.password,
    }), 'Login', startupTimeoutMs);

    if (error) {
      if (error.message.includes('Invalid login credentials')) {
        openAlertModal('登录失败：账号或密码错误');
      } else {
        openAlertModal(`登录失败: ${error.message}`);
      }
    } else {
      user.value = data.user;
      showAuthModal.value = false;
      await loadSignedInWorkspace();
    }

    authLoading.value = false;
  }

  async function handleRegister() {
    if (!authForm.email || !authForm.password) return openAlertModal('请输入邮箱和密码');
    authLoading.value = true;

    const { data, error } = await supabaseService.signUp({
      email: authForm.email,
      password: authForm.password,
    });

    if (error) {
      openAlertModal(`注册失败: ${error.message}`);
    } else if (data.user && data.user.identities && data.user.identities.length === 0) {
      openAlertModal('该邮箱已被注册，请直接登录 (若忘记密码请点击找回)。');
    } else {
      openAlertModal('注册成功！\n请检查您的邮箱进行验证，验证后即可登录。');
    }

    authLoading.value = false;
  }

  async function handleResetPwd() {
    if (!authForm.email) return openAlertModal('请先在上方输入您的邮箱地址');

    authLoading.value = true;
    const { error } = await supabaseService.resetPasswordForEmail(authForm.email, {
      redirectTo: getLocationOrigin(),
    });

    if (error) {
      openAlertModal(`发送失败: ${error.message}`);
    } else {
      openAlertModal(`重置邮件已发送至 ${authForm.email}\n请查收邮件并点击链接重设密码。`);
    }
    authLoading.value = false;
  }

  async function updateNickname() {
    if (!user.value) return;
    if (!tempNickname.value.trim()) return openAlertModal('昵称不能为空');

    authLoading.value = true;
    try {
      const { data, error } = await supabaseService.updateUser({
        data: { full_name: tempNickname.value.trim() },
      });
      if (error) throw error;
      user.value = data.user;
      updateCachedProfile();
    } catch (error) {
      openAlertModal(`更新失败: ${error.message}`);
    } finally {
      authLoading.value = false;
    }
  }

  function handleUserBtnClick() {
    if (user.value) {
      const wasOpen = showProfileMenu.value;
      if (activeDropdown) activeDropdown.value = null;
      showMobileMenu.value = false;
      showProfileMenu.value = !wasOpen;

      if (showProfileMenu.value) {
        tempAvatarUrl.value = userAvatar.value || '';
        tempNickname.value = userDisplayName.value;
      }
    } else {
      showAuthModal.value = true;
    }
  }

  async function updateAvatar() {
    if (!user.value) return;

    const url = tempAvatarUrl.value.trim();
    const { data, error } = await supabaseService.updateUser({
      data: { avatar_url: url },
    });

    if (error) {
      openAlertModal(`更新失败: ${error.message}`);
    } else {
      user.value = data.user;
      updateCachedProfile();
      openAlertModal('头像已更新！');
    }
  }

  async function handleAvatarUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      return openAlertModal('图片太大了，请选择 2MB 以下的图片');
    }

    const btnText = getUploadTextElement();
    if (btnText) btnText.innerText = '上传中...';

    try {
      const fileExt = file.name.split('.').pop();
      const fileName = `${user.value.id}-${Date.now()}.${fileExt}`;
      const filePath = `${fileName}`;

      const { error: uploadError } = await supabaseService.uploadAvatar(filePath, file);
      if (uploadError) throw uploadError;

      const { data } = supabaseService.getAvatarPublicUrl(filePath);
      const publicUrl = data.publicUrl;
      const { data: userData, error: updateError } = await supabaseService.updateUser({
        data: { avatar_url: publicUrl },
      });
      if (updateError) throw updateError;

      user.value = userData.user;
      updateCachedProfile();
      openAlertModal('头像上传成功！');
    } catch (error) {
      openAlertModal(`上传失败: ${error.message}`);
      console.error(error);
    } finally {
      if (btnText) btnText.innerText = '选择图片...';
      event.target.value = '';
    }
  }

  async function handleLogout() {
    if (!prepareLogout()) return;
    try {
      await supabaseService.signOut();
    } catch (error) {
      console.error('Cloud signout failed:', error);
    }

    openAlertModal('已退出账号连接。');
    reloadPage();
  }

  return {
    ...sync,
    userAvatar,
    userDisplayName,
    handleLogin,
    handleRegister,
    handleResetPwd,
    updateNickname,
    handleUserBtnClick,
    updateAvatar,
    handleAvatarUpload,
    handleLogout,
  };
}
