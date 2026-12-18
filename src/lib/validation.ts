import type { NewProjectInput, NewTaskInput, Project } from '../types'

const GITHUB_REPOSITORY_PATTERN =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/i

export type ProjectErrors = Partial<Record<keyof NewProjectInput, string>>
export type TaskErrors = Partial<Record<keyof NewTaskInput, string>>

export function normalizeRepositoryUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
}

export function isGitHubRepositoryUrl(value: string): boolean {
  return GITHUB_REPOSITORY_PATTERN.test(normalizeRepositoryUrl(value))
}

export function validateProjectInput(
  input: NewProjectInput,
  existingProjects: readonly Project[],
): ProjectErrors {
  const errors: ProjectErrors = {}
  const name = input.name.trim()
  const repositoryUrl = normalizeRepositoryUrl(input.repositoryUrl)
  const defaultBranch = input.defaultBranch.trim()
  const checksCommand = input.checksCommand.trim()

  if (name.length < 2) {
    errors.name = 'Give the project a name of at least 2 characters.'
  } else if (name.length > 80) {
    errors.name = 'Keep the project name under 80 characters.'
  }

  if (!repositoryUrl) {
    errors.repositoryUrl = 'Add the GitHub repository URL.'
  } else if (!isGitHubRepositoryUrl(repositoryUrl)) {
    errors.repositoryUrl = 'Use a URL like https://github.com/owner/repository.'
  } else if (
    existingProjects.some(
      (project) => project.repositoryUrl.toLowerCase() === repositoryUrl.toLowerCase(),
    )
  ) {
    errors.repositoryUrl = 'This repository is already registered.'
  }

  if (!defaultBranch) {
    errors.defaultBranch = 'Add the default branch name.'
  } else if (
    defaultBranch.length > 100 ||
    /\s/.test(defaultBranch) ||
    defaultBranch.includes('..') ||
    defaultBranch.startsWith('-') ||
    defaultBranch.endsWith('/')
  ) {
    errors.defaultBranch = 'Use a valid git branch name, for example main.'
  }

  if (checksCommand.length > 500) {
    errors.checksCommand = 'Keep the checks command under 500 characters.'
  }

  return errors
}

export function validateTaskInput(
  input: NewTaskInput,
  projects: readonly Project[],
): TaskErrors {
  const errors: TaskErrors = {}
  const prompt = input.prompt.trim()

  if (!input.projectId) {
    errors.projectId = 'Select one of your registered projects.'
  } else if (!projects.some((project) => project.id === input.projectId)) {
    errors.projectId = 'That project is not registered. Register it first.'
  }

  if (prompt.length < 10) {
    errors.prompt = 'Describe the task in at least 10 characters.'
  } else if (prompt.length > 4000) {
    errors.prompt = 'Keep the task under 4,000 characters.'
  }

  return errors
}

export function hasErrors(errors: Record<string, string | undefined>): boolean {
  return Object.values(errors).some(Boolean)
}
