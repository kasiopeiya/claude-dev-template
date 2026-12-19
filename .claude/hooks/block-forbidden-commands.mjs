#!/usr/bin/env node
// PreToolUse hook: Bashツール実行前に、禁止した危険コマンドの実行を拒否する。
//
// 設計意図（WHY）:
// - bypass permissions mode では Bash を止められるのは hook だけであり、取り返しのつかない操作は
//   実行前に止めるしかない。Bash の実行前に掛ける hook はこの1本に統合してある——hook は1本ごとに
//   node の起動コストが全 Bash 実行に乗るため、禁止を増やすときは hook ではなくルール表を増やす。
// - 判定ロジックは forbiddenCommandMatcher.mjs に委ね、ここは stdin/stdout の配線、判定が要る
//   読み取り（git・ファイル）の注入、permissionDecision の返却だけを担う。
// - 「プロジェクト内」の基準（projectDir）は、環境変数 CLAUDE_PROJECT_DIR ではなく stdin の cwd の
//   作業ツリーで決める。CLAUDE_PROJECT_DIR は EnterWorktree の後も元のフォルダのままで、これで決めると
//   worktree 内の絶対パスが「外」、元のフォルダ内の絶対パスが「内」と判定されるため。
//   決められないとき（cwd が無い・git の外・別のリポジトリ）だけ CLAUDE_PROJECT_DIR に戻す。
// - 依存の導入の状態は、#2453 の判定（scripts/worktreeSlots.mjs）を projectDir に掛けて引く。判定できなければ
//   導入中とみなさない（fail-open）。判定の失敗で、元のフォルダの `npm install` まで止めないため。

import { readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEPENDENCY_INSTALL_STATE,
  readDependencyInstallState
} from '../../scripts/worktreeSlots.mjs'
import { detectForbiddenCommand } from './forbiddenCommandMatcher.mjs'
import { readOriginDefaultBranchName } from './originDefaultBranch.mjs'
import { findSessionWorktreeRoot } from './sessionWorktreeRoot.mjs'

// .claude/hooks/ からプロジェクトルートへ。cwd の作業ツリーが同じリポジトリかの比較に使う
const hookProjectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

// 通常のファイルではないが、読むと必ず空なので、本文として渡すと本文が消える
const ALWAYS_EMPTY_DEVICE = '/dev/null'

/**
 * `--body-file` が指すファイルの中身を返す。通常のファイルと `/dev/null` 以外・読めないファイル・
 * 場所が決まらないパス（cwd が無いときの相対パス）は undefined。
 */
function readBodyFile(path, sessionWorkingDirectory) {
  // Windows の resolve は `/dev/null` をドライブ上のパスへ書き換えるので、解決する前に比べる
  if (path === ALWAYS_EMPTY_DEVICE) return ''

  const hasWorkingDirectory =
    typeof sessionWorkingDirectory === 'string' && isAbsolute(sessionWorkingDirectory)
  if (!isAbsolute(path) && !hasWorkingDirectory) return undefined

  // 例外はここで止める。外へ漏れると hook 全体が fail-open になり、同じコマンドの他の禁止操作まで通る
  try {
    const bodyFilePath = hasWorkingDirectory ? resolve(sessionWorkingDirectory, path) : path
    // 名前付きパイプは読むと hook が止まり、`/dev/stdin` は hook が読み切った自身の標準入力を指す
    return statSync(bodyFilePath).isFile() ? readFileSync(bodyFilePath, 'utf8') : undefined
  } catch {
    return undefined
  }
}

/** 作業ツリーが、固定の worktree で依存を導入中かを返す。判定できなければ false。 */
function isDependencyInstalling(worktreeRoot) {
  try {
    return readDependencyInstallState(worktreeRoot) === DEPENDENCY_INSTALL_STATE.INSTALLING
  } catch {
    return false
  }
}

function main() {
  // Claude Code の hook 契約（外部仕様）：type: "command" の PreToolUse フックは、
  // イベント情報（tool_input 等）を JSON として子プロセスの標準入力（fd 0）経由で渡す。
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const command = input?.tool_input?.command
  if (!command) return

  const projectDir =
    findSessionWorktreeRoot(input?.cwd, hookProjectRoot) ??
    process.env.CLAUDE_PROJECT_DIR ??
    input?.cwd ??
    process.cwd()
  const violation = detectForbiddenCommand(command, {
    projectDir,
    tempDir: tmpdir(),
    readDefaultBranchName: () => readOriginDefaultBranchName(projectDir),
    readBodyFile: (path) => readBodyFile(path, input?.cwd),
    isDependencyInstalling: () => isDependencyInstalling(projectDir)
  })
  if (!violation) return

  const reason = `禁止コマンドのため拒否しました（${violation}）。実行が必要な場合は人間に依頼してください。`

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason
      }
    })
  )
}

try {
  main()
} catch {
  // 判定できないときはブロックしない（fail-open）。
  process.exit(0)
}
