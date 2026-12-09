import { rememberWorkflowContent } from './workflow-migration.js';
import { createDefaultSettings } from '../state/defaults.js';

export function replaceWorkspaceContent({ settings, itemPool, scheduledTasks, currentSessionId }, content, {
  defaults = false,
  preferredSession = content.settings?.lastSessionId ?? currentSessionId?.value,
  prepareItem = item => item,
} = {}) {
  const replacement = defaults ? { ...createDefaultSettings(), ...content.settings } : content.settings;
  rememberWorkflowContent(settings, content);
  itemPool.value = (content.pool || []).map(prepareItem);
  scheduledTasks.value = content.tasks || [];

  if (replacement) {
    for (const key of Object.keys(settings)) {
      if (!Object.hasOwn(replacement, key)) delete settings[key];
    }
    Object.assign(settings, replacement);
  }

  if (!currentSessionId) return;
  if (defaults && (!Array.isArray(settings.sessions) || settings.sessions.length === 0)) {
    settings.sessions = createDefaultSettings().sessions;
  }
  if (Array.isArray(settings.sessions) && settings.sessions.length) {
    currentSessionId.value = settings.sessions.find(session => session.id === preferredSession)?.id ?? settings.sessions[0].id;
  }
}

const sessionPreferenceKey = accountId => `musche_viewed_session:${accountId || 'guest'}`;

export function readViewedSession(storage, accountId) {
  try { return storage?.getItem?.(sessionPreferenceKey(accountId)) || null; }
  catch { return null; }
}

export function saveViewedSession(storage, accountId, sessionId) {
  if (!sessionId) return;
  try { storage?.setItem?.(sessionPreferenceKey(accountId), sessionId); }
  catch { /* Keep the live view if local preferences are unavailable. */ }
}
