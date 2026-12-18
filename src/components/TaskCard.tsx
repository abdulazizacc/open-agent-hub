import { Link } from 'react-router-dom'
import { formatRelativeTime } from '../lib/format'
import { STATUS_META } from '../lib/status'
import { taskTitle } from '../lib/task'
import type { Task } from '../types'
import { StatusBadge } from './StatusBadge'

export function TaskCard({
  task,
  projectName,
}: {
  task: Task
  projectName: string
}) {
  return (
    <Link className="task-card" to={`/tasks/${task.id}`}>
      <span className="task-card-body">
        <span className="task-card-heading">
          <span className="task-card-title">{taskTitle(task)}</span>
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
  )
}
