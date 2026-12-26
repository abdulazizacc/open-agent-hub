import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

const workflow = readFileSync(new URL('../.github/workflows/open-agent-hub.yml', import.meta.url), 'utf8')
const commitStep = workflow.slice(workflow.indexOf('      - name: Commit and push changes'), workflow.indexOf('      - name: Create pull request'))
const checkpointStep = workflow.slice(workflow.indexOf('      - name: Checkpoint task branch'), workflow.indexOf('      - name: Run checks'))

test('runner context accepts the repository returned by the hub', () => {
  const contextStep = workflow.slice(workflow.indexOf('      - name: Fetch execution context'), workflow.indexOf('      - name: Checkout target repository'))
  assert.match(contextStep, /if \(!isValidRepository\(context\.targetRepository\)\)/)
  assert.match(contextStep, /writeState\('target-repository\.txt', context\.targetRepository\)/)
  assert.doesNotMatch(contextStep, /const targetRepo = process\.env\.TARGET_REPO/)
})

test('model review reads large diffs from the checkout', () => {
  const reviewStep = workflow.slice(workflow.indexOf('      - name: Review changes with model'), workflow.indexOf('      - name: Commit and push changes'))
  assert.match(reviewStep, /Inspect the full diff against base commit/)
  assert.match(reviewStep, /--name-only/)
  assert.match(reviewStep, /for \(const attempt of attempts\)/)
  assert.match(reviewStep, /plan\.attempts/)
  assert.match(reviewStep, /review-status'\), 'skipped: model unavailable'/)
  assert.match(reviewStep, /if \(firstReview\.verdict === 'FAIL'\)/)
  assert.match(reviewStep, /Review feedback:/)
  assert.match(reviewStep, /Checks failed after agent repair/)
  assert.match(reviewStep, /if \(finalReview\.verdict !== 'PASS'\)/)
  assert.doesNotMatch(reviewStep, /diff\.length > 120_000/)
})

test('model review runner script parses', () => {
  const step = workflow.slice(workflow.indexOf('      - name: Review changes with model'), workflow.indexOf('      - name: Commit and push changes'))
  const start = step.indexOf("cat > /tmp/open-agent-hub-review.mjs <<'NODE'\n")
  assert.ok(start >= 0)
  const body = step.slice(start).split('\n').slice(1).join('\n').split('\n          NODE')[0]
  const dir = mkdtempSync(join(tmpdir(), 'hub-review-'))
  try {
    const file = join(dir, 'review.mjs')
    writeFileSync(file, body.split('\n').map(line => line.replace(/^          /, '')).join('\n'))
    execFileSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('clean task branch with an existing commit continues to push and PR', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-push-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(dir, 'README.md'), 'base\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    writeFileSync(join(dir, 'game.ts'), 'export const win = true\n')
    git('add', '.')
    git('commit', '-qm', 'feat: scaffold tube sort')
    assert.equal(git('status', '--porcelain'), '')
    assert.notEqual(git('rev-parse', 'HEAD'), base)

    assert.match(commitStep, /if \[ "\$\(git rev-parse HEAD\)" = "\$BASE_SHA" \]; then/)
    assert.match(commitStep, /git merge-base --is-ancestor "\$BASE_SHA" HEAD/)
    assert.match(commitStep, /\['rev-list', '--reverse'/)
    assert.match(checkpointStep, /\['rev-list', '--reverse'/)
    assert.match(checkpointStep, /if: always\(\)/)
    assert.match(checkpointStep, /push "\$REPO_URL" "HEAD:refs\/heads\/\$\{TASK_BRANCH\}"/)
    assert.match(commitStep, /git -c http\.extraHeader="AUTHORIZATION: basic \$\{AUTH_B64\}" \\\s*push "\$REPO_URL" "HEAD:refs\/heads\/\$\{TASK_BRANCH\}"/)
    assert.match(workflow, /if: success\(\) && steps\.commit\.outputs\.pushed == 'true'/)
    assert.match(commitStep, /echo "pushed=true" >> "\$GITHUB_OUTPUT"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function guardScript(step) {
  const startMarker = "          node <<'NODE'\n"
  let index = 0
  while ((index = step.indexOf(startMarker, index)) !== -1) {
    const start = index + startMarker.length
    const end = step.indexOf("\n          NODE", start)
    const body = step.slice(start, end)
    if (body.includes('const isMainActivityRelocation')) {
      return body
        .split('\n')
        .map((line) => line.replace(/^          /, ''))
        .join('\n')
    }
    index = end + 1
  }
  throw new Error('Runner guard script was not found.')
}

function runGuardScenario(block, prepare) {
  const root = mkdtempSync(join(tmpdir(), 'hub-guard-'))
  try {
    const repo = join(root, 'repo')
    const state = join(root, 'state')
    const script = join(root, 'guard.cjs')
    const oldPath = 'android/app/src/main/kotlin/com/example/ball_sort/MainActivity.kt'
    const newPath = 'android/app/src/main/kotlin/com/tubesort/app/MainActivity.kt'
    mkdirSync(state)
    mkdirSync(join(repo, dirname(oldPath)), { recursive: true })
    writeFileSync(
      join(repo, oldPath),
      'package com.example.ball_sort\n\nimport io.flutter.embedding.android.FlutterActivity\n\nclass MainActivity : FlutterActivity()\n',
    )
    const git = (...args) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    git('add', '.')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    const writeMainActivity = (relativePath, content) => {
      mkdirSync(join(repo, dirname(relativePath)), { recursive: true })
      writeFileSync(
        join(repo, relativePath),
        content ??
          'package com.tubesort.app\n\nimport io.flutter.embedding.android.FlutterActivity\n\nclass MainActivity : FlutterActivity()\n',
      )
    }
    prepare({
      repo,
      oldPath,
      newPath,
      git,
      writeMainActivity,
      remove: (relativePath) => rmSync(join(repo, relativePath)),
    })
    writeFileSync(script, block)
    return spawnSync(process.execPath, [script], {
      cwd: repo,
      env: { ...process.env, BASE_SHA: base, STATE_DIR: state },
      encoding: 'utf8',
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('runner guard allows relocating MainActivity for Android package renames', () => {
  for (const [label, step] of [
    ['checkpoint', checkpointStep],
    ['commit', commitStep],
  ]) {
    const block = guardScript(step)

    const unstagedMove = runGuardScenario(block, ({ oldPath, newPath, remove, writeMainActivity }) => {
      remove(oldPath)
      writeMainActivity(newPath)
    })
    assert.equal(unstagedMove.status, 0, `${label} rejected an unstaged MainActivity move: ${unstagedMove.stderr}`)

    const stagedMove = runGuardScenario(block, ({ oldPath, newPath, repo, git, writeMainActivity }) => {
      mkdirSync(join(repo, dirname(newPath)), { recursive: true })
      git('mv', oldPath, newPath)
      writeMainActivity(newPath)
      git('add', '.')
    })
    assert.equal(stagedMove.status, 0, `${label} rejected a staged MainActivity move: ${stagedMove.stderr}`)

    const stagedRewrite = runGuardScenario(block, ({ oldPath, newPath, git, remove, writeMainActivity }) => {
      remove(oldPath)
      writeMainActivity(
        newPath,
        Array.from({ length: 20 }, (_, line) => `// replacement line ${line}`).join('\n') + '\n',
      )
      git('add', '-A')
    })
    assert.equal(stagedRewrite.status, 0, `${label} rejected a staged MainActivity rewrite: ${stagedRewrite.stderr}`)

    const committedMove = runGuardScenario(block, ({ oldPath, newPath, repo, git, writeMainActivity }) => {
      mkdirSync(join(repo, dirname(newPath)), { recursive: true })
      git('mv', oldPath, newPath)
      writeMainActivity(newPath)
      git('add', '.')
      git('commit', '-qm', 'feat: rename Android package')
    })
    assert.equal(committedMove.status, 0, `${label} rejected a committed MainActivity move: ${committedMove.stderr}`)

    const deleted = runGuardScenario(block, ({ oldPath, remove }) => {
      remove(oldPath)
    })
    assert.notEqual(deleted.status, 0, `${label} allowed deleting MainActivity without a replacement`)
    assert.match(deleted.stderr, /Essential project file deleted: .*MainActivity\.kt/i)

    const committedDelete = runGuardScenario(block, ({ oldPath, git, remove }) => {
      remove(oldPath)
      git('add', '-A')
      git('commit', '-qm', 'chore: remove MainActivity')
    })
    assert.notEqual(committedDelete.status, 0, `${label} allowed committing a MainActivity deletion`)
    assert.match(committedDelete.stderr, /Essential project file deleted: .*MainActivity\.kt/i)
  }
})
