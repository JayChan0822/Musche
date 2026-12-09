export function createRootShellState({
    reactive,
    workspaceLocked = () => false,
    showWorkspaceRecovery = () => false,
    appHeader,
    appSidebar,
    appMainContent,
    appMobileControls,
    appResourceLibrary,
    appStandaloneOverlaysShell,
    appTaskActionModalsShell,
    appAccountModalsShell,
    appUtilityModalsShell,
    appUniversalModalsShell,
    appPickerModalsShell,
    appExportCreditModalsShell,
    appMidiModalsShell,
    appMetadataInfoModalsShell,
}) {
    if (typeof reactive !== 'function') {
        throw new TypeError('createRootShellState requires Vue reactive factory');
    }

    const appRootShell = reactive({
        workspaceLocked,
        showWorkspaceRecovery,
        appHeader,
        appSidebar,
        appMainContent,
        appMobileControls,
        appResourceLibrary,
    });

    const appRootOverlaysShell = reactive({
        workspaceLocked,
        appStandaloneOverlaysShell,
        appTaskActionModalsShell,
        appAccountModalsShell,
        appUtilityModalsShell,
        appUniversalModalsShell,
        appPickerModalsShell,
        appExportCreditModalsShell,
        appMidiModalsShell,
        appMetadataInfoModalsShell,
    });

    return {
        appRootShell,
        appRootOverlaysShell,
    };
}
