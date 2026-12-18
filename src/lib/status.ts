import type { Project, TaskStatus } from '../types'

export type StatusTone = 'neutral' | 'active' | 'attention' | 'success' | 'danger'

export interface StatusMeta {
  label: string
  description: string
  tone: StatusTone
}

export const STATUS_META: Record<TaskStatus, StatusMeta> = {
  queued: {
    label: 'Queued',
    description: 'Waiting for an execution provider to pick up the task.',
    tone: 'neutral',
  },
  running: {
    label: 'Running',
    description: 'The agent is working on a new branch.',
    tone: 'active',
  },
  needs_approval: {
    label: 'Needs approval',
    description: 'Checks passed. Review the changes before a pull request is opened.',
    tone: 'attention',
  },
  pr_ready: {
    label: 'Pull request ready',
    description: 'A pull request is waiting for your review.',
    tone: 'success',
  },
  failed: {
    label: 'Failed',
    description: 'The run stopped before producing a pull request.',
    tone: 'danger',
  },
  completed: {
    label: 'Completed',
    description: 'The pull request was merged or the work was finished.',
    tone: 'success',
  },
  cancelled: {
    label: 'Cancelled',
    description: 'You cancelled this task.',
    tone: 'neutral',
  },
}

export const PROGRESS_STEPS: readonly TaskStatus[] = [
  'queued',
  'running',
  'needs_approval',
  'pr_ready',
  'completed',
]

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === 'failed' || status === 'completed' || status === 'cancelled'
}

export function isCancellable(status: TaskStatus): boolean {
  return status === 'queued' || status === 'running' || status === 'needs_approval'
}

export function projectName(project: Project | undefined): string {
  return project?.name ?? 'Unknown project'
}
