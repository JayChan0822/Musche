import { scheduleSessionId } from './schedule-context.js';
import { getScheduleStage } from './workflow.js';
import { getWorkPartId } from './workflow-ledger.js';
import { migrateWorkflowContent, WORKFLOW_SCHEMA_VERSION } from './workflow-migration.js';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasId = value => (typeof value === 'string' && value.trim().length > 0) || Number.isSafeInteger(value);
const scopedKey = (entry, id) => JSON.stringify([String(scheduleSessionId(entry)), String(id)]);
const ledgerId = row => typeof row.id === 'string' && row.id.trim() ? row.id : null;

function keyRows(rows, label, getKey) {
  const result = new Map();
  for (const row of rows) {
    if (!isObject(row)) throw new Error(`${label}包含无效的条目。`);
    const id = getKey(row);
    if (id == null) throw new Error(`${label}缺少有效编号。`);
    if (result.has(id)) throw new Error(`${label}包含重复编号。`);
    result.set(id, row);
  }
  return result;
}

function validateWorkflowReferences(ledger, schedules, pool) {
  if (!isObject(ledger)) throw new Error('工作台账不完整。');
  for (const label of ['baseTasks', 'stageWorks', 'workParts', 'allocations', 'workLogs']) {
    if (!Array.isArray(ledger[label])) throw new Error('工作台账不完整。');
  }
  const baseTasks = keyRows(ledger.baseTasks, '基础任务台账', ledgerId);
  const stages = keyRows(ledger.stageWorks, '阶段台账', ledgerId);
  const parts = keyRows(ledger.workParts, '分段台账', ledgerId);
  const logs = keyRows(ledger.workLogs, '工作记录', ledgerId);
  const allocations = keyRows(ledger.allocations, '排期关联', row => hasId(row.partId) ? row.partId : null);
  keyRows(ledger.allocations, '排期关联', ledgerId);

  for (const item of pool) {
    for (const stage of ['rec', 'edit']) {
      const part = parts.get(getWorkPartId(item, stage));
      if (!part || part.archived || part.stage !== stage ||
          part.sessionId !== scheduleSessionId(item) || part.poolItemId !== item.id) {
        throw new Error('任务缺少对应的工作分段。');
      }
    }
  }
  const sameStage = (first, second) => first && first.sessionId === second.sessionId && first.stage === second.stage;
  for (const stage of stages.values()) {
    const baseTask = baseTasks.get(stage.taskId);
    if (!baseTask || !hasId(stage.sessionId) || baseTask.sessionId !== stage.sessionId || !['rec', 'edit'].includes(stage.stage)) {
      throw new Error('阶段台账中的任务关联失效。');
    }
  }
  for (const part of parts.values()) {
    const stage = stages.get(part.stageWorkId);
    if (!sameStage(stage, part) || stage.taskId !== part.taskId) throw new Error('分段台账中的阶段关联失效。');
    if (part.activeWorkLogId != null && logs.get(part.activeWorkLogId)?.partId !== part.id) {
      throw new Error('分段所选的工作记录关联失效。');
    }
  }
  for (const entry of allocations.values()) {
    const part = parts.get(entry.partId);
    if (!sameStage(part, entry)) throw new Error('排期与分段属于不同日程或阶段，或分段已不存在。');
    if (entry.returnScheduleIds !== undefined &&
        (!Array.isArray(entry.returnScheduleIds) || !entry.returnScheduleIds.every(hasId))) {
      throw new Error('排期的回退路径无效。');
    }
    if (entry.scheduleId != null && !part.archived && part.active !== false) {
      const schedule = schedules.get(scopedKey(entry, entry.scheduleId));
      if (!schedule || schedule.isCalendarEvent || getScheduleStage(schedule) !== entry.stage) {
        throw new Error('任务关联的排期已不存在，或属于不同日程或阶段。');
      }
    }
  }
  for (const log of logs.values()) {
    if (!sameStage(parts.get(log.partId), log)) throw new Error('工作记录的分段关联失效。');
  }
}

function indexSchedules(rows) {
  return keyRows(rows, '同一日程中的排期', row => hasId(row.scheduleId) ? scopedKey(row, row.scheduleId) : null);
}

function validateTaskIds(rows) {
  keyRows(rows, '同一日程中的任务', row => hasId(row.id) ? scopedKey(row, row.id) : null);
}

// Restoring a workspace is destructive to its current contents. Partial objects used
// by migration helpers and unit callers must never reach this boundary.
export function readWorkspaceSnapshot(input) {
  if (!isObject(input)) throw new Error('无效的工作区数据。');
  const version = Number(input.schemaVersion ?? 0);
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('工作区数据版本无效。');
  if (version > WORKFLOW_SCHEMA_VERSION) throw new Error('This data uses a newer schema; update Musche before opening it.');
  if (!Array.isArray(input.pool) || !Array.isArray(input.tasks)) {
    throw new Error('工作区不完整，备份必须同时包含任务池和排期。');
  }

  // Historical snapshots can omit row IDs. Check for collisions again after
  // migration assigns those IDs, before publishing any of the resulting data.
  for (const rows of [input.pool, input.tasks]) {
    if (rows.some(row => !isObject(row))) throw new Error('任务或排期包含无效的条目。');
  }
  if (version === WORKFLOW_SCHEMA_VERSION) {
    validateTaskIds(input.pool);
    validateWorkflowReferences(input.settings?.workflow, indexSchedules(input.tasks), input.pool);
  }
  const data = migrateWorkflowContent(input);
  validateTaskIds(data.pool);
  if (data.settings.sessions !== undefined) {
    if (!Array.isArray(data.settings.sessions)) throw new Error('日程列表无效。');
    keyRows(data.settings.sessions, '日程列表', row => hasId(row.id) ? String(row.id) : null);
  }
  validateWorkflowReferences(data.settings.workflow, indexSchedules(data.tasks), data.pool);
  return data;
}
