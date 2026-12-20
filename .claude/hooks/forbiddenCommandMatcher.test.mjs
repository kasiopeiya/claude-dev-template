// 責務: forbiddenCommandMatcher の「導入中の固定の worktree での npm ci・npm install」のルールを検証する。
//
// 導入の状態は関数で注入する。実際の worktree とロックに依存すると、テストを回す場所で結果が変わるため。
// 固定の worktree でない・未導入・導入済みは、どれも hook が「導入中でない」（false）に読み替えて渡す。

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { detectForbiddenCommand } from './forbiddenCommandMatcher.mjs'

const installing = () => true
const notInstalling = () => false

describe('導入中の固定の worktree での npm ci・npm install', () => {
  const sut = detectForbiddenCommand

  for (const command of [
    'npm ci',
    'npm install',
    'npm i',
    'npm clean-install',
    'npm add',
    'npm --silent ci',
    'npm install --no-audit',
    'cd app && npm ci'
  ]) {
    test(`導入中なら「${command}」を拒み、導入の終了通知を待つよう返す`, () => {
      const violation = sut(command, { isDependencyInstalling: installing })

      assert.match(violation ?? '', /導入の終了通知を待つ/)
    })
  }

  test('導入中でない（固定の worktree でない・未導入・導入済み）なら npm ci・npm install を通す', () => {
    const commands = ['npm ci', 'npm install', 'npm i']

    const violations = commands.map((command) =>
      sut(command, { isDependencyInstalling: notInstalling })
    )

    assert.deepEqual(violations, [null, null, null])
  })

  test('導入の状態を渡さなければ通す', () => {
    const violation = sut('npm ci')

    assert.equal(violation, null)
  })

  test('導入中でも npm run・npm test などの導入でないコマンドは通す', () => {
    const commands = ['npm run lint', 'npm run -s decide-issue-start -- 1', 'npm test']

    const violations = commands.map((command) =>
      sut(command, { isDependencyInstalling: installing })
    )

    assert.deepEqual(violations, [null, null, null])
  })

  test('導入のコマンドでなければ、導入の状態を引かない', () => {
    let calls = 0
    const countingProbe = () => {
      calls++
      return true
    }

    sut('npm run lint && git status', { isDependencyInstalling: countingProbe })

    assert.equal(calls, 0)
  })

  test('引用符の中の npm ci は実行されないので通す', () => {
    const violation = sut('echo "npm ci"', { isDependencyInstalling: installing })

    assert.equal(violation, null)
  })
})
