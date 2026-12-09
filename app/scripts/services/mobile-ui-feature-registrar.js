import { registerMobileUiFeature } from '../features/mobile-ui.js';

export function wireMobileUiFeature(assembly) {
    const {
        isMobile,
        isDesktopApp,
        showMobileMenu,
        showProfileMenu,
        activeDropdown,
        themeMode,
        isDark,
    } = assembly.refs;
    const { storageService } = assembly.services;
    return registerMobileUiFeature({
        refs: {
            isMobile,
            isDesktopApp,
            showMobileMenu,
            showProfileMenu,
            activeDropdown,
            themeMode,
            isDark,
        },
        services: {
            storageService,
        },
        actions: {
            setSidebarCompact: assembly.features.sidebar.setSidebarCompact,
            handlePageUnload: (...args) => assembly.features.auth.handlePageUnload(...args),
        },
    });
}
