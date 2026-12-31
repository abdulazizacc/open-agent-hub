import { PROGRESS_STEPS, STATUS_META } from '../../lib/status'
import type { Task, TaskStatus } from '../../types'

export function TaskProgress({
  task,
  ariaLabel,
}: {
  task: Task
  ariaLabel?: string
}) {
  const steps: readonly TaskStatus[] =
    task.status === 'failed'
      ? ['queued', 'running', 'failed']
      : task.status === 'cancelled'
        ? ['queued', 'cancelled']
        : PROGRESS_STEPS
  const currentIndex = steps.indexOf(task.status)

  return (
    <ol className="timeline" aria-label={ariaLabel}>
      {steps.map((status, index) => {
        const meta = STATUS_META[status]
        const state =
          index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'upcoming'

        return (
          <li
            key={status}
            className={`timeline-step timeline-${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="timeline-marker" aria-hidden="true">
              {state === 'done' ? '✓' : index + 1}
            </span>
            <span className="timeline-copy">
              <span className="timeline-label">{meta.label}</span>
              <span className="timeline-description">{meta.description}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}
