import { stageFromView } from './workflow.js';

const statusColors = new Map([
  ['completed', '#34c759'],
  ['scheduled', '#3b82f6'],
  ['full', '#3b82f6'],
  ['in-progress', '#f59e0b'],
  ['insufficient', '#ff3b30'],
]);

export function getTaskStatusColor(status, view) {
  const color = statusColors.get(status);
  if (color) return color;
  if (view === 'instrument') return '#3b82f6';
  return stageFromView(view) === 'edit' ? '#eab308' : '#a855f7';
}
