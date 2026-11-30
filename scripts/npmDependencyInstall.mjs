// 責務: 作業ツリーの npm 依存を、入れ直しが要るディレクトリにだけ入れることのみを担う。
//
// 設計意図（WHY）:
// - auto-programmer の外の、作業ツリーを使い回す呼び出し側からも同じ判定を使えるよう、ここに置く。
//   複製すると、片方だけ直したときに判定が食い違う。
// - `npm ci` の起動・表示・印のファイル名は引数で受け取り、scripts/auto-programmer/ の中は import しない。
//   そこの preflight.mjs は読み込み時に throw しうる config.mjs を読み、npm ci を windowsShimFallback.mjs
//   経由で起動する。どちらも、このモジュールを使うだけの呼び出し側に持ち込まない。

import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { TechnicalError } from './lib/errors.mjs'
import { runCommand } from './runCommand.mjs'

// npm のロックファイル名。これを持つディレクトリごとに依存を入れる
const LOCK_FILE_NAME = 'package-lock.json'

/**
 * 作業ツリーの依存を、ロックファイルを持つディレクトリごとに入れる。入っていて最新のディレクトリは飛ばす。
 *
 * 入れ直すのは、印（成功した後にだけ node_modules の中へ置くファイル）が無いか、ロックファイルより古いディレクトリである。
 *
 * npm ci が失敗するか、runNpmCi・onInstallStart・onInstalled が例外を投げたら、残りのディレクトリは処理しない。
 * 投げられた例外は、そのまま呼び出し側へ伝わる。relativePackageDirectory は workspaceDir 直下からの相対パス（直下は `.`）である。
 *
 * @param {string} workspaceDir 依存を入れる作業ツリー（git の管理下）
 * @param {object} options 呼び出し側ごとに違うもの
 * @param {string} options.installStampFileName 印のファイル名
 * @param {(packageDirectory: string) => { exitCode: number | null }} options.runNpmCi 絶対パスのディレクトリで npm ci を実行し、終了コードを返す（0 だけを成功とみなす）。失敗したときの出力の表示は呼び出し側で行う
 * @param {(relativePackageDirectory: string) => void} options.onInstallStart npm ci を始める前の表示
 * @param {(relativePackageDirectory: string, elapsedMs: number) => void} options.onInstalled 印を書いた後の表示。所要時間（ミリ秒）も受け取る
 * @returns {void}
 * @throws {TechnicalError} workspaceDir の `git ls-files` が失敗したとき・npm ci の終了コードが 0 以外のとき
 */
export function installOutdatedDependencies(
  workspaceDir,
  { installStampFileName, runNpmCi, onInstallStart, onInstalled }
) {
  for (const relativePackageDirectory of listPackageLockDirectories(workspaceDir)) {
    const packageDirectory = join(workspaceDir, relativePackageDirectory)
    const installStampPath = join(packageDirectory, 'node_modules', installStampFileName)
    if (!needsDependencyInstall(packageDirectory, installStampPath)) continue

    onInstallStart(relativePackageDirectory)
    const startedAt = Date.now()
    const { exitCode } = runNpmCi(packageDirectory)
    if (exitCode !== 0) {
      throw new TechnicalError(`npm ci に失敗しました: ${relativePackageDirectory}`)
    }
    // 依存が0件のロックファイルでは npm ci が成功しても node_modules ができず、印の書き込みが ENOENT で落ちる
    mkdirSync(dirname(installStampPath), { recursive: true })
    writeFileSync(installStampPath, '')
    onInstalled(relativePackageDirectory, Date.now() - startedAt)
  }
}

/**
 * 作業ツリー内でロックファイルを持つディレクトリを列挙する。
 *
 * 固定リストにしないのは、ロックファイルが増えたときの直し忘れを防ぐためである。
 *
 * @param {string} workspaceDir 列挙する作業ツリー
 * @returns {string[]} 作業ツリー直下からの相対パス（直下は `.`）
 * @throws {TechnicalError} `git ls-files` に失敗したとき
 */
function listPackageLockDirectories(workspaceDir) {
  // pathspec の `*` は `/` もまたぐので、入れ子のロックファイルも拾える。
  // -z を付けないと、日本語などを含むパスがクォート付きで出力されて使えない
  const trackedPaths = runCommand('git', [
    '-C',
    workspaceDir,
    'ls-files',
    '-z',
    '--',
    `*${LOCK_FILE_NAME}`
  ])
    .split('\0')
    .filter(Boolean)
  return trackedPaths.filter((path) => basename(path) === LOCK_FILE_NAME).map(dirname)
}

/**
 * 依存を入れ直す必要があるかを判定する。
 *
 * @param {string} packageDirectory 判定するディレクトリ（絶対パス）。ロックファイルを持つこと
 * @param {string} installStampPath 成功した npm ci の印のパス
 * @returns {boolean} 印が無いか、印がロックファイルより古ければ true
 */
function needsDependencyInstall(packageDirectory, installStampPath) {
  // npm ci は既存 node_modules の中身を消してから入れるので、途中で落ちると node_modules だけが新しい mtime で残る。
  // そのため、ディレクトリではなく、成功した後にだけ書く印の mtime と比べる
  if (!existsSync(installStampPath)) return true
  return (
    statSync(join(packageDirectory, LOCK_FILE_NAME)).mtimeMs > statSync(installStampPath).mtimeMs
  )
}
