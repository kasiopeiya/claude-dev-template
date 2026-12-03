#!/usr/bin/env node
// 責務: いまの作業ツリーで動いている claude セッションの数を数えて出力することのみを担う。
//   /git-commit の「並行セッションを検出する」と、固定の worktree が取れなかったときの decide-workspace.mjs の手順が打つ。
//
// 設計意図（WHY）:
// - lsof があれば、OS のプロセスを ps と lsof で数える。登録ファイルだけでは、agent teams の teammate などを数え落とす
//   （ADR-015）。lsof が無い環境（Windows の Git Bash など）でだけ、登録ファイルで数える
// - lsof で数えるときは、作業フォルダがルートの下にあるセッションを数えるので、ルートの中に置いた別の作業ツリー
//   （.claude/worktrees/ など）のセッションも数える。数えすぎても呼び出し側の絞り込みが効くだけで、数え落とすより害が小さい
// - 数えられないときは 0 を出す。数えている自分のセッションがあるので正しく数えれば 1 以上になり、
//   呼び出し側は 0 を「判定できない＝別セッションが居る扱い」にできる
//
// 使い方: npm run -s count-claude-sessions-in-worktree
//   件数を1行で標準出力に返す。終了コードは常に 0。関数を呼ぶ側には、数えられないときに例外を投げることもある

import { execFileSync, spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  countRegisteredWorktreeSessions,
  readOwnWorktreeRoot
} from './count-registered-worktree-sessions.mjs'
import { TechnicalError } from './lib/errors.mjs'
import { isExecutedDirectly } from './lib/isExecutedDirectly.mjs'
import { isWorkingDirectoryInside, resolveClaudeConfigDirectory } from './liveClaudeSessions.mjs'

const CLAUDE_PROCESS_NAME = 'claude'
// lsof は応答しないファイルシステムがあると止まるので、検出の手順ごと止めないための上限
const LSOF_TIMEOUT_MS = 60_000
// 上限を超えると数えられず 0（別セッションが居る扱い）になるので、プロセスの多い PC でも収まる大きさにする
const LSOF_MAX_OUTPUT_BYTES = 16 * 1024 * 1024
// Windows は実行ファイルを PATH より先に作業ディレクトリから探すため、lsof と ps はこのスクリプトの置き場所で起動する
const trustedWorkingDirectory = dirname(fileURLToPath(import.meta.url))

/**
 * いまの作業ツリーで動いている claude セッションを数える。
 *
 * @param {{ configDirectory: string }} params configDirectory: Claude Code の設定ディレクトリ（lsof が無いときだけ使う）
 * @returns {number} セッションの数。数えている自分も含むので、0 は数えられなかったことを表す
 * @throws {TechnicalError} lsof を最後まで実行できない・いまの作業ツリーを引けないとき
 * @throws {Error} ps が失敗したとき・登録ディレクトリを読めないとき
 */
function countClaudeSessionsInWorktree({ configDirectory }) {
  const processWorkingDirectories = listProcessWorkingDirectories()
  if (processWorkingDirectories === undefined) {
    return countRegisteredWorktreeSessions({ configDirectory })
  }
  return countClaudeProcessesInDirectory({
    processWorkingDirectories,
    claudeProcessIds: listClaudeProcessIds(),
    directoryPath: readOwnWorktreeRoot()
  })
}

/**
 * 全プロセスの作業ディレクトリを lsof で引く。
 *
 * @returns {{ processId: string, workingDirectory: string }[] | undefined}
 *   プロセスの pid と作業ディレクトリ。lsof が無ければ undefined
 * @throws {TechnicalError} lsof を最後まで実行できなかったとき（タイムアウト・出力が上限を超えたなど）
 */
function listProcessWorkingDirectories() {
  // lsof は権限の無いプロセスがあると、ほかのプロセスを出力したうえで 0 以外で終わるので、終了コードは見ない
  const { error, signal, stdout } = spawnSync('lsof', ['-d', 'cwd', '-Fpn'], {
    cwd: trustedWorkingDirectory,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: LSOF_TIMEOUT_MS,
    maxBuffer: LSOF_MAX_OUTPUT_BYTES
  })
  if (error?.code === 'ENOENT') return undefined
  if (error !== undefined || signal !== null) {
    throw new TechnicalError(`lsof を実行できません: ${error?.message ?? signal}`, { cause: error })
  }
  return parseLsofOutput(stdout)
}

/**
 * `lsof -Fpn` の出力を読む。
 *
 * @param {string} lsofOutput `p<pid>` の行の後に、そのプロセスの `n<作業ディレクトリ>` の行が続く出力
 * @returns {{ processId: string, workingDirectory: string }[]} プロセスの pid と作業ディレクトリ
 */
function parseLsofOutput(lsofOutput) {
  const processWorkingDirectories = []
  let processId
  for (const line of lsofOutput.split('\n')) {
    if (line.startsWith('p')) processId = line.slice(1)
    if (line.startsWith('n')) {
      processWorkingDirectories.push({ processId, workingDirectory: line.slice(1) })
    }
  }
  return processWorkingDirectories
}

/**
 * claude という名前のプロセスの pid を集める。
 *
 * @returns {Set<string>} pid
 * @throws {Error} ps が失敗したとき
 */
function listClaudeProcessIds() {
  const processIds = execFileSync('ps', ['-eo', 'comm=,pid='], {
    cwd: trustedWorkingDirectory,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
    .split('\n')
    .flatMap((line) => {
      // 名前は空白を含みうるので、列は後ろから数える
      const fields = line.trim().split(/\s+/)
      return fields.at(-2) === CLAUDE_PROCESS_NAME ? [fields.at(-1)] : []
    })
  return new Set(processIds)
}

/**
 * claude のプロセスのうち、作業ディレクトリが基準のディレクトリの中にあるものを数える。
 *
 * @param {{
 *   processWorkingDirectories: { processId: string, workingDirectory: string }[],
 *   claudeProcessIds: Set<string>,
 *   directoryPath: string
 * }} params
 *   processWorkingDirectories: 全プロセスの pid と作業ディレクトリ / claudeProcessIds: claude のプロセスの pid /
 *   directoryPath: 基準のディレクトリ
 * @returns {number} プロセスの数
 */
function countClaudeProcessesInDirectory({
  processWorkingDirectories,
  claudeProcessIds,
  directoryPath
}) {
  return processWorkingDirectories.filter(
    ({ processId, workingDirectory }) =>
      claudeProcessIds.has(processId) &&
      isWorkingDirectoryInside({ workingDirectory, directoryPath })
  ).length
}

if (isExecutedDirectly(import.meta.url)) {
  let sessionCount = 0
  try {
    sessionCount = countClaudeSessionsInWorktree({
      configDirectory: resolveClaudeConfigDirectory(process.env)
    })
  } catch (error) {
    // 標準出力は件数の1行だけにして、数えられなかった理由は標準エラーに出す
    console.error(error)
  }
  console.log(sessionCount)
}
