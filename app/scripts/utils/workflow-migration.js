import { shallowReactive, toRaw } from 'vue';
import { getScheduleStage, getAssigneeId, taskPartName } from './workflow.js';
import { ensureWorkflowLedger, hydrateWorkflowRecords } from './workflow-ledger.js';

export const WORKFLOW_SCHEMA_VERSION = 11;
const clone = (value) => JSON.parse(JSON.stringify(value));

export function migrateWorkflowContent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid workflow content');
  if (Number(input.schemaVersion || 0) > WORKFLOW_SCHEMA_VERSION) throw new Error('This data uses a newer schema; update Musche before opening it.');
  if (Number(input.schemaVersion || 0) === WORKFLOW_SCHEMA_VERSION && !input.settings?.workflow) throw new Error('Invalid v11 data: missing independent workflow records');
  for (const key of ['pool', 'tasks']) {
    if (input[key] !== undefined && !Array.isArray(input[key])) throw new Error(`Invalid ${key}`);
  }
  if (input.settings !== undefined && (!input.settings || typeof input.settings !== 'object' || Array.isArray(input.settings))) throw new Error('Invalid settings');
  return normalizeWorkflowContent(clone(input), Number(input.schemaVersion || 0) < 11 && !input.settings?.workflow);
}

function normalizeWorkflowContent(data, bootstrap) {
  data.schemaVersion = WORKFLOW_SCHEMA_VERSION;
  if (data.pool) {
    const instrumentNames = new Map((data.settings?.instruments || []).map(({ id, name }) => [id, name]));
    data.pool = data.pool.map(item => ({
      ...item, editorId: item.editorId || '', partName: taskPartName(item, instrumentNames.get(item.instrumentId)),
    }));
  }
  if (data.tasks) data.tasks = data.tasks.map((task) => ({ ...task, stage: getScheduleStage(task), editorId: task.editorId || '' }));
  // Historical execution belongs to its original owner, not a later task assignment.
  for (const item of [...(data.pool || []), ...(data.tasks || [])]) {
    for (const [view, stage] of [['musician', 'rec'], ['project', 'edit']]) {
      const record = item.records?.[view];
      if (!record || !(record.actualDuration || record.recStart || record.recEnd)) continue;
      if (!Object.hasOwn(record, 'assigneeId')) record.assigneeId = getAssigneeId(item, stage);
      if (!Object.hasOwn(record, 'musicDuration')) record.musicDuration = item.splitViews?.[view]?.musicDuration || item.musicDuration || '';
    }
  }
  if (data.settings?.musicians) data.settings.musicians = data.settings.musicians.map((person) => ({
    ...person, roles: Array.isArray(person.roles) ? person.roles : ['musician'],
  }));
  data.settings ||= {};
  ensureWorkflowLedger(data.settings, data.pool || [], data.tasks || [], { bootstrap });
  hydrateWorkflowRecords(data.settings, data.pool || []);
  return data;
}

export function preserveWorkflowBackup(storage, content, source = 'guest') {
  const key = `musche_pre_workflow_v11:${encodeURIComponent(source)}`;
  const read = typeof storage?.getItem === 'function' ? (key) => storage.getItem(key) : typeof storage?.loadData === 'function' ? (key) => storage.loadData(key) : null;
  const write = typeof storage?.setItem === 'function' ? (key, value) => storage.setItem(key, value) : typeof storage?.saveData === 'function' ? (key, value) => storage.saveData(key, JSON.parse(value)) : null;
  if (!read || !write) {
    throw new Error('Cannot preserve original data: backup storage is unavailable.');
  }
  if (!read(key)) write(key, JSON.stringify(content));
  return key;
}

export function createWorkflowContent(base = {}, current = {}) {
  return { ...base, ...current, schemaVersion: WORKFLOW_SCHEMA_VERSION };
}

// Keep envelope extensions outside reactive settings while preserving them through saves.
const envelopes = new WeakMap();
export function rememberWorkflowContent(settings, { pool, tasks, settings: savedSettings, ...extensions }) {
  envelopes.set(settings, clone(extensions));
}
export function serializeWorkflowContent(settings, pool, tasks, extraSettings = {}) {
  // Serialization must never write to reactive state watched by autosave.
  const snapshot = clone(createWorkflowContent(envelopes.get(settings), {
    pool: toRaw(pool), tasks: toRaw(tasks), settings: { ...toRaw(settings), ...extraSettings },
  }));
  return normalizeWorkflowContent(snapshot, !snapshot.settings.workflow);
}

const protectedSettings = shallowReactive(new WeakSet());
export function setWorkflowWriteBlocked(settings, blocked) {
  if (blocked) protectedSettings.add(settings); else protectedSettings.delete(settings);
}
export function isWorkflowWriteBlocked(settings) { return protectedSettings.has(settings); }
