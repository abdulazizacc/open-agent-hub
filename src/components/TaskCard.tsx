import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatRelativeTime } from '../lib/format'
import { STATUS_META } from '../lib/status'
import { taskTitle } from '../lib/task'
import type { Task } from '../types'
import { TrashIcon } from './Icons'
import { StatusBadge } from './StatusBadge'

interface TaskCardProps {
  task: Task
  projectName: string
  onDelete(taskId: string): Promise<unknown>
}

export function TaskCard({ task, projectName, onDelete }: TaskCardProps) {
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const title = taskTitle(task)

  async function handleDelete() {
    setDeleting(true)
    setDeleteError(null)
    try {
      await onDelete(task.id)
      setConfirming(false)
    } catch (caught) {
      setDeleteError(
        caught instanceof Error ? caught.message : 'The task could not be deleted.',
      )
    } finally {
      setDeleting(false)
    }
  }

  if (confirming) {
    return (
      <div
        className="task-card task-card-confirm"
        role="alertdialog"
        aria-label={`Delete task: ${title}`}
      >
        <div className="task-card-confirm-copy">
          <p className="task-card-confirm-title">Delete this task?</p>
          <p className="task-card-confirm-name">{title}</p>
          {deleteError ? (
            <p className="task-card-confirm-error" role="alert">
              {deleteError}
            </p>
          ) : null}
        </div>
        <div className="task-card-confirm-actions">
          <button
            type="button"
            className="button danger small"
            onClick={() => void handleDelete()}
            disabled={deleting}
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </button>
          <button
            type="button"
            className="button secondary small"
            onClick={() => {
              setDeleteError(null)
              setConfirming(false)
            }}
            disabled={deleting}
          >
            Keep
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="task-card-row">
      <Link className="task-card" to={`/tasks/${task.id}`}>
        <span className="task-card-body">
          <span className="task-card-heading">
            <span className="task-card-title">{title}</span>
            <span className="task-card-badges">
              <StatusBadge status={task.status} />
            </span>
          </span>
          <span className="task-card-meta">
            <span>{projectName}</span>
            <span aria-hidden="true">·</span>
            <span>Updated {formatRelativeTime(task.updatedAt)}</span>
          </span>
          <span className="task-card-description">{STATUS_META[task.status].description}</span>
        </span>
        <span className="task-card-chevron" aria-hidden="true">
          →
        </span>
      </Link>
      <button
        type="button"
        className="task-card-delete"
        aria-label={`Delete task: ${title}`}
        title="Delete task"
        onClick={() => {
          setDeleteError(null)
          setConfirming(true)
        }}
      >
        <TrashIcon width={18} height={18} />
      </button>
    </div>
  )
}
