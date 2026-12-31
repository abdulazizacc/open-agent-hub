import type { Task, TaskStatus } from '../../types'

const ACTIVE_TASK_STATUSES: readonly TaskStatus[] = [
  'queued',
  'running',
  'needs_approval',
]

export function isActiveTask(task: Task): boolean {
  return ACTIVE_TASK_STATUSES.includes(task.status)
}

export function externalLabel(url: string): string {
  return url.replace(/^https:\/\/github\.com\//, '')
}
