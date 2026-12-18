import { useMemo, useState } from 'react'
import { ApiError, api, type MigrationResult } from '../api/client'
import { useTaskStore } from '../store/TaskStore'
import {
  clearLegacyHubData,
  loadLegacyHubData,
  summarizeLegacyImport,
} from '../store/storage'
import { Notice } from './StateViews'

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm
}

export function LegacyMigrationPanel() {
  const { projects, tasks, refresh } = useTaskStore()
  const [loadResult] = useState(loadLegacyHubData)
  const [visible, setVisible] = useState(() => loadResult.hadData)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<MigrationResult | null>(null)
  const [clearWarning, setClearWarning] = useState<string | null>(null)

  const summary = useMemo(
    () =>
      loadResult.data
        ? summarizeLegacyImport(loadResult.data, projects, tasks)
        : null,
    [loadResult.data, projects, tasks],
  )

  if (!visible) return null

  if (loadResult.error) {
    return (
      <Notice tone="warning" title="Saved browser data could not be imported">
        <p>{loadResult.error}</p>
        <div className="button-row">
          <button
            type="button"
            className="button secondary small"
            onClick={() => setVisible(false)}
          >
            Dismiss
          </button>
        </div>
      </Notice>
    )
  }

  if (!loadResult.data || !summary) return null

  if (result) {
    const alreadyPresentProjects = result.projects.alreadyPresent
    const alreadyPresentTasks = result.tasks.alreadyPresent
    const invalidProjects = result.projects.invalid
    const invalidTasks = result.tasks.invalid
    return (
      <Notice tone="success" title="Saved browser data import finished">
        <p>
          Imported <strong>{result.projects.imported}</strong>{' '}
          {plural(result.projects.imported, 'project')} and{' '}
          <strong>{result.tasks.imported}</strong> {plural(result.tasks.imported, 'task')}.
        </p>
        {alreadyPresentProjects + alreadyPresentTasks > 0 ? (
          <p>
            {alreadyPresentProjects} {plural(alreadyPresentProjects, 'project')} and{' '}
            {alreadyPresentTasks} {plural(alreadyPresentTasks, 'task')} were already on the
            server and were not duplicated.
          </p>
        ) : null}
        {invalidProjects + invalidTasks > 0 ? (
          <p>
            {invalidProjects} {plural(invalidProjects, 'project')} and {invalidTasks}{' '}
            {plural(invalidTasks, 'task')} were rejected by server validation and skipped.
          </p>
        ) : null}
        {clearWarning ? <p>{clearWarning}</p> : null}
        <div className="button-row">
          <button
            type="button"
            className="button secondary small"
            onClick={() => setVisible(false)}
          >
            Dismiss
          </button>
        </div>
      </Notice>
    )
  }

  const readyTotal = summary.readyProjects + summary.readyTasks
  if (readyTotal === 0) {
    const hasAlreadyPresent =
      summary.alreadyPresentProjects + summary.alreadyPresentTasks > 0
    return (
      <Notice
        tone="info"
        title={hasAlreadyPresent ? 'Saved browser data is already on the server' : 'No valid saved browser data found'}
      >
        <p>
          {hasAlreadyPresent
            ? 'Every valid project and task from this browser is already present, so nothing needs to be imported. The original browser copy was left unchanged.'
            : 'The saved browser data contains no valid non-demo projects or tasks that can be imported. Demo and invalid entries are skipped, and the original browser copy was left unchanged.'}
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button secondary small"
            onClick={() => setVisible(false)}
          >
            Dismiss
          </button>
        </div>
      </Notice>
    )
  }

  async function handleImport() {
    if (!loadResult.data) return
    setImporting(true)
    setError(null)
    try {
      const importResult = await api.importLegacyData(loadResult.data)
      setClearWarning(clearLegacyHubData())
      setResult(importResult)
      await refresh().catch(() => {})
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : 'Saved browser data could not be imported. The original browser copy was kept.',
      )
    } finally {
      setImporting(false)
    }
  }

  return (
    <Notice tone="info" title="Saved browser data found">
      <p>
        <strong>
          {summary.readyProjects} valid {plural(summary.readyProjects, 'project')} and{' '}
          {summary.readyTasks} valid {plural(summary.readyTasks, 'task')}
        </strong>{' '}
        are ready to import into your private server workspace.
      </p>
      <p className="hint">
        Only valid, non-demo records are imported. Existing records are skipped, and the original
        browser copy stays in this browser until the server confirms success. Retrying will not
        create duplicates.
      </p>
      {summary.alreadyPresentProjects + summary.alreadyPresentTasks > 0 ||
      summary.skippedTasks > 0 ? (
        <p className="hint">
          {summary.alreadyPresentProjects + summary.alreadyPresentTasks > 0
            ? `${summary.alreadyPresentProjects} ${plural(summary.alreadyPresentProjects, 'project')} and ${summary.alreadyPresentTasks} ${plural(summary.alreadyPresentTasks, 'task')} are already on the server. `
            : ''}
          {summary.skippedTasks > 0
            ? `${summary.skippedTasks} ${plural(summary.skippedTasks, 'task')} reference a missing project and will be skipped.`
            : ''}
        </p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="button-row">
        <button
          type="button"
          className="button primary"
          onClick={() => void handleImport()}
          disabled={importing}
        >
          {importing ? 'Importing…' : 'Confirm import'}
        </button>
        <button
          type="button"
          className="button secondary"
          onClick={() => setVisible(false)}
          disabled={importing}
        >
          Not now
        </button>
      </div>
    </Notice>
  )
}
