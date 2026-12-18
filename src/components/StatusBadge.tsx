import { STATUS_META } from '../lib/status'
import type { TaskStatus } from '../types'

export function StatusBadge({ status }: { status: TaskStatus }) {
  const meta = STATUS_META[status]
  return <span className={`status-badge status-${meta.tone}`}>{meta.label}</span>
}
