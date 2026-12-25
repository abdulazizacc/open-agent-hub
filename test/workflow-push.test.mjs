import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
