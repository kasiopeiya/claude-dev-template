#!/usr/bin/env node
// 責務: いまの固定の worktree（使い回す追加の作業フォルダ）に、npm の依存を入れることのみを担う。
//   導入の間は導入のロックを持ち、ほかのプロセスが導入中なら npm ci を走らせずに止まる。
//
// 使い方:
//   npm run -s install-worktree-dependencies
//   固定の worktree の中で打つ。経過と npm の出力は標準エラーに出す。
//   終了コード 0 で終わるのは、依存がすべて入ったとき（入っていて最新のディレクトリは飛ばす）。
//   終了コード 1 で終わるのは、固定の worktree の外で打ったとき・ほかのプロセスが導入中のとき・npm ci などが失敗したとき。
//
// 設計意図（WHY）:
// - 取るコマンド（claim-worktree-slot.mjs）から分ける。npm ci に約20分かかる PC があり、取るコマンドが導入まで終えてから
//   パスを出すと、その間 AI は worktree に入れず何もできない（Issue #2457）。このコマンドを Bash ツールのバックグラウンドで
//   打てば、AI は待たずに作業でき、終了・失敗の通知で起き直せる
// - Node 標準と scripts/ 内のモジュールだけを使う。依存がまだ無い作業ツリーで動かすため
// - 固定の worktree かの判定・導入のロックの置き場と名前・成功の印のファイル名は worktreeSlots.mjs から引く。ターン末ゲートと Bash 実行前の hook が、
//   同じものを見て導入中・未導入を判定する（Issue #2453）。書き写すと、片方だけ変えたときに判定が食い違う
// - ロックの持ち主は、このプロセスにする。導入が殺されたら、ロックはすぐ死んだとみなされ、導入中が続かない。
//   セッション（CLAUDE_PID）を持ち主にすると、殺された導入がセッションの間ずっと導入中に見える
// - ロックを取れなければ、npm ci を走らせずに終了コード 1 で止める。2本の npm ci が同じ node_modules を消し合うのを防ぐ。
//   終了コード 0 にすると、バックグラウンドの終了通知が「入った」と読まれる
// - ロックは印を書いた後に外す。先に外すと、ロックも印も無い間に、ターン末ゲートが未導入として差し戻す
// - 固定の worktree の外では止める。元のフォルダは依存を入れる経路を持たない（Issue #2457 の「今回作らないこと」）。
//   ロックの判定も固定の worktree だけが対象なので、外で入れると導入中を見分けられない
// - npm ci は、`npm run` が渡す npm_execpath（npm 本体のパス）を node で起動する。Windows の `npm` は `.cmd` でシェルなしに
//   起動できないので、`npm` の名前で起動すると scripts/auto-programmer/windowsShimFallback.mjs に頼ることになる

import { spawnSync } from 'node:child_process'

import { BusinessError, TechnicalError } from './lib/errors.mjs'
import { isExecutedDirectly } from './lib/isExecutedDirectly.mjs'
import { installOutdatedDependencies } from './npmDependencyInstall.mjs'
import { releaseLockFile, tryAcquireNamedLockFile } from './pidLockFile.mjs'
import { runCommand } from './runCommand.mjs'
import { INSTALL_STAMP_FILE_NAME, resolveSlotDependencyInstallLock } from './worktreeSlots.mjs'

const MILLISECONDS_PER_SECOND = 1000

/**
 * CLI として実行したときの本体。いまの固定の worktree に、導入のロックを持って依存を入れる。
 *
 * @returns {void}
 * @throws {BusinessError} npm_execpath が無いとき・固定の worktree の外で打ったとき・ほかのプロセスが導入中のとき
 * @throws {TechnicalError} git が失敗したとき・npm ci が失敗したとき・npm ci を起動できないとき
 * @throws {Error} ロックファイルを読めなかった・作れなかった・消せなかったとき
 */
function runCli() {
  const npmCliPath = parseNpmCliPath(process.env.npm_execpath)
  const worktreeRoot = runCommand('git', ['rev-parse', '--path-format=absolute', '--show-toplevel'])
  const dependencyInstallLock = resolveSlotDependencyInstallLock(worktreeRoot)
  if (dependencyInstallLock === undefined) {
    throw new BusinessError(
      `固定の worktree の中で打ってください（いまの作業ツリー: ${worktreeRoot}）`
    )
  }
  const { lock, holderPid } = tryAcquireNamedLockFile(dependencyInstallLock)
  if (lock === null) {
    throw new BusinessError(
      `ほかのプロセス（PID: ${holderPid ?? '不明'}）が、この worktree に依存を入れている途中です。npm ci を走らせずに止まります`
    )
  }
  try {
    installWorktreeDependencies({ worktreeRoot, npmCliPath })
  } finally {
    releaseLockFile(lock)
  }
  console.error(`依存が揃いました: ${worktreeRoot}`)
}

/**
 * 環境変数 npm_execpath の値を、npm 本体のパスとして読む。
 *
 * @param {string | undefined} rawNpmCliPath 環境変数の値
 * @returns {string} npm 本体のパス
 * @throws {BusinessError} 値が無いとき
 */
function parseNpmCliPath(rawNpmCliPath) {
  if (!rawNpmCliPath) {
    throw new BusinessError(
      '環境変数 npm_execpath がありません。`npm run -s install-worktree-dependencies` で打ってください'
    )
  }
  return rawNpmCliPath
}

/**
 * 作業ツリーの依存のうち、入っていないか古いものを入れる。
 *
 * @param {{ worktreeRoot: string, npmCliPath: string }} params
 *   worktreeRoot: 依存を入れる作業ツリーのルート / npmCliPath: npm 本体のパス
 * @returns {void}
 * @throws {TechnicalError} git ls-files か npm ci が失敗したとき・npm ci を起動できないとき
 */
function installWorktreeDependencies({ worktreeRoot, npmCliPath }) {
  installOutdatedDependencies(worktreeRoot, {
    installStampFileName: INSTALL_STAMP_FILE_NAME,
    runNpmCi: (packageDirectory) => runNpmCi({ packageDirectory, npmCliPath }),
    onInstallStart: (relativePackageDirectory) =>
      console.error(`依存を入れます: ${relativePackageDirectory}`),
    onInstalled: (relativePackageDirectory, elapsedMs) =>
      console.error(
        `依存を入れました: ${relativePackageDirectory}（${Math.round(elapsedMs / MILLISECONDS_PER_SECOND)}秒）`
      )
  })
}

/**
 * 1つのディレクトリで `npm ci` を実行し、その出力を標準エラーへ流す。
 *
 * @param {{ packageDirectory: string, npmCliPath: string }} params
 *   packageDirectory: ロックファイルを持つディレクトリ（絶対パス） / npmCliPath: npm 本体のパス
 * @returns {{ exitCode: number | null }} `npm ci` の終了コード。シグナルで終わったときは null
 * @throws {TechnicalError} `npm ci` を起動できないとき
 */
function runNpmCi({ packageDirectory, npmCliPath }) {
  // `npm run -s` の loglevel=silent は子の npm に引き継がれ、失敗の原因まで消えるので、上書きする。
  // 出力は取り込まない。spawnSync は maxBuffer を超えると子を止め、長い npm ci の経過も見えなくなる
  const { status, error } = spawnSync(process.execPath, [npmCliPath, 'ci', '--loglevel=notice'], {
    cwd: packageDirectory,
    stdio: ['ignore', 2, 2]
  })
  if (error) throw new TechnicalError('npm ci を起動できません', { cause: error })
  return { exitCode: status }
}

if (isExecutedDirectly(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
