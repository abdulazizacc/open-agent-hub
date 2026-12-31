import type { Task } from '../../types'

export function ResultStats({ task }: { task: Task }) {
  const passed = task.tests.filter((test) => test.outcome === 'passed').length
  const failed = task.tests.filter((test) => test.outcome === 'failed').length
  return (
    <div className="result-stats" aria-label="Result summary">
      <span className="stat-chip">
        {task.changedFiles.length}{' '}
        {task.changedFiles.length === 1 ? 'file' : 'files'} changed
      </span>
      <span className="stat-chip">
        {task.tests.length === 0
          ? 'No test results reported'
          : `${passed} of ${task.tests.length} tests passed`}
      </span>
      {failed > 0 ? (
        <span className="stat-chip stat-chip-danger">
          {failed} {failed === 1 ? 'test' : 'tests'} failed
        </span>
      ) : null}
    </div>
  )
}
