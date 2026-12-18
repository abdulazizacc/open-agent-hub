import type { Task } from '../types'

export function taskTitle(task: Pick<Task, 'prompt'>): string {
  const firstLine = task.prompt
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!firstLine) return 'Untitled task'

  const cleaned = firstLine.replace(/^#+\s*/, '').replace(/\s+/g, ' ')
  return cleaned.length > 80 ? `${cleaned.slice(0, 77).trimEnd()}…` : cleaned
}

export function slugifyPrompt(prompt: string, maxLength = 32): string {
  const firstLine = prompt.split('\n')[0] ?? ''
  const slug = firstLine
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')

  return slug || 'task'
}

export function makeBranchName(prompt: string, suffix: string): string {
  return `agent/${slugifyPrompt(prompt)}-${suffix}`
}
