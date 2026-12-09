import { toRaw } from 'vue';
import { scheduleSessionId } from '../utils/schedule-context.js';
import { isWorkflowWriteBlocked } from '../utils/workflow-migration.js';

const catalogKeys = new Set(['projects', 'instruments', 'musicians', 'sessions']);
const rowKey = key => (row, index) => row[key] == null
  ? JSON.stringify([null, index]) : JSON.stringify([scheduleSessionId(row), String(row[key])]);
const data = value => JSON.stringify(toRaw(value));

function assertUniqueRows(rows, keyFor) {
  if (new Set(rows.map(keyFor)).size !== rows.length) throw new Error('同一工作区中出现重复编号。');
}

function publishRecord(live, draft, keepCatalogRows = false) {
  const raw = toRaw(live);
  let changed = false;
  for (const key of Object.keys(raw)) {
    if (Object.hasOwn(draft, key)) continue;
    delete live[key];
    changed = true;
  }
  for (const [key, value] of Object.entries(draft)) {
    if (keepCatalogRows && catalogKeys.has(key) && Array.isArray(raw[key]) && Array.isArray(value)) {
      if (publishRows(live[key], value, rowKey('id'))) changed = true;
    } else if (raw[key] !== value && data(raw[key]) !== data(value)) {
      live[key] = value;
      changed = true;
    }
  }
  return changed;
}

function publishRows(live, draft, keyFor) {
  const rows = new Map(toRaw(live).map((row, index) => [keyFor(row, index), index]));
  let changed = false;
  const next = draft.map((record, index) => {
    const liveIndex = rows.get(keyFor(record, index));
    if (liveIndex === undefined) return record;
    const current = live[liveIndex];
    if (publishRecord(current, record)) changed = true;
    return current;
  });
  if (next.length !== live.length || next.some((row, index) => row !== live[index])) {
    next.forEach((row, index) => { if (live[index] !== row) live[index] = row; });
    live.length = next.length;
    changed = true;
  }
  return changed;
}

// Prepare against detached data. Publish only after the whole command succeeds.
// Keep existing rows alive so open editors and TrackList still point at the current workspace.
export function commitWorkspaceChange(scope, change, { pushHistory, openAlertModal, validate, refreshTrackList } = {}) {
  if (scope.settings && isWorkflowWriteBlocked(scope.settings)) return { ok: false };
  const live = { settings: scope.settings ?? {}, pool: scope.itemPool?.value ?? [], tasks: scope.scheduledTasks?.value ?? [] };
  let value;
  let draft;
  try {
    const before = data({ settings: toRaw(live.settings), pool: toRaw(live.pool), tasks: toRaw(live.tasks) });
    draft = JSON.parse(before);
    value = change(draft);
    if (value?.then) throw new Error('请先完成异步准备，再提交工作区操作。');
    if (value === false) return { ok: false };
    assertUniqueRows(draft.pool, rowKey('id'));
    assertUniqueRows(draft.tasks, rowKey('scheduleId'));
    for (const key of catalogKeys) {
      if (Array.isArray(draft.settings[key])) assertUniqueRows(draft.settings[key], rowKey('id'));
    }
    validate?.(draft);
    if (data(draft) === before) return { ok: true, changed: false, value };
  } catch (error) {
    openAlertModal?.('操作未保存', `工作区没有变更。${error instanceof Error ? error.message : ''}`);
    return { ok: false };
  }
  const settingsChanged = publishRecord(live.settings, draft.settings, true);
  const poolChanged = publishRows(live.pool, draft.pool, rowKey('id'));
  const tasksChanged = publishRows(live.tasks, draft.tasks, rowKey('scheduleId'));
  const changed = settingsChanged || poolChanged || tasksChanged;
  if (changed) {
    pushHistory?.();
    refreshTrackList?.();
  }
  return { ok: true, changed, value };
}
