// 責務: 固定の worktree（使い回す追加の作業フォルダ）の置き場の知識（番号と置き場の対応・取るときに作る番号の数・いまある番号・
//   番号のロックの置き場と名前・ディレクトリがどの番号の中にあるか・取れる番号が無いときと、作業ブランチをほかの場所が使っている
//   ときの終了コード・依存の導入のロックの置き場と名前・依存の導入の状態）のみを担う。
//
// 設計意図（WHY）:
// - 取るときに作る番号は、1〜4番とする。元のフォルダと合わせて5つの作業場で足りる、という人間の判断による数（9f1a2dd）。
//   5番以降は作らない。どの番号も取れなければ、元のフォルダで進めるので、数を増やして着手の停止を防ぐ必要が無い（Issue #2378）。
//   Issue #2140 が作り足した5番以降のフォルダは残っているので、いまある番号は、置き場にフォルダがある番号とする。
//   数だけで一覧を作ると、残った5番以降が掃除スクリプトに外され、作業場所の判定でも中に居ると見分けられなくなる
// - どれも git の共通ディレクトリ（元のフォルダの `.git`）を基準にする。作業中の worktree のルートを基準にすると、
//   worktree の中から使ったときに置き場がずれる
// - ロックは git の共通ディレクトリの下に置く。worktree の中に置くと、自分のロックが未追跡のファイルに見え、
//   まだ作っていない番号にも置けない
// - 依存の導入のロックだけは、その作業ツリー専用の git ディレクトリ（`.git/worktrees/<名前>`）に置く。導入は作業ツリーごとに
//   走るので、作業ツリーのルートから置き場が1つに決まる。git が管理するディレクトリなので、未追跡のファイルにも見えない
// - 導入の状態と、導入のロックの置き場・名前と、印のファイル名は、ターン末ゲート・Bash 実行前の hook・導入コマンド
//   （install-worktree-dependencies.mjs）が同じものを使うので、書き写さずここに置く（Issue #2453）。
//   導入中を先に見る。導入の間は印がまだ無いので、印を先に見ると導入中が未導入に見える
// - 導入中は、目印のファイルの有無でなく、ロックの持ち主が生きているかで決める。導入の処理が殺されて目印だけが残ると、
//   導入中が続いてしまう
// - 未導入は、ルートの node_modules の印が無いときだけとし、印がロックファイルより古いかは見ない。依存を足すたびに
//   npm ci のやり直し（約20分かかる PC がある）を強いないため。ターン末ゲートが走らせる npm script もルートの依存を使う

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isWorkingDirectoryInside } from './liveClaudeSessions.mjs'
import { isLockDeadOnThisMachine } from './pidLockFile.mjs'

const LOCK_DIRECTORY_NAME = 'worktree-slot-locks'
// 依存の導入のロックの名前（拡張子を除く）。置き場は、その作業ツリー専用の git ディレクトリ
const DEPENDENCY_INSTALL_LOCK_NAME = 'dependency-install'
// 成功した npm ci の後に node_modules の中へ書く印のファイル名。変えると、既存の固定の worktree が次の導入で依存をすべて入れ直す
export const INSTALL_STAMP_FILE_NAME = '.claim-worktree-slot-installed'
// ターン末ゲートなどの hook から同期で呼ばれる。git が応答しないときに、ターンを止め続けないための上限
const GIT_QUERY_TIMEOUT_MS = 5000
// git を起動する作業ディレクトリ。Windows は実行ファイルを PATH より先に作業ディレクトリから探すため、
// 調べる作業ツリー（信頼できない場所でありうる）ではなく、このモジュールの置き場所に固定する
const trustedWorkingDirectory = dirname(fileURLToPath(import.meta.url))

export const DEPENDENCY_INSTALL_STATE = Object.freeze({
  // 固定の worktree でない（元のフォルダなど）
  NOT_SLOT: 'not-slot',
  // 導入のロックの持ち主が生きている
  INSTALLING: 'installing',
  // ルートの node_modules に印が無い
  NOT_INSTALLED: 'not-installed',
  INSTALLED: 'installed'
})

// 取るときに作る固定の worktree の番号の数（1〜この数）。元のフォルダと合わせて5つの作業場で足りる、という人間の判断による
export const FIXED_SLOT_COUNT = 4
// 作業ブランチをほかの場所が使っていて、元のフォルダへ移っても作業できないときの、終了コード。
// 出力する claim-worktree-slot.mjs が、ほかの失敗（終了コード 1）と見分けられるよう、この値で終わる
export const WORK_BRANCH_HELD_EXIT_CODE = 2
// 固定の worktree の外から打って、どの番号も取れなかったときの、終了コード。decide-workspace.mjs の案内が、
// この値のときだけ、元のフォルダで進む手順へ移る。出力する claim-worktree-slot.mjs が、ほかの失敗と見分けられるよう、この値で終わる
export const NO_FREE_SLOT_EXIT_CODE = 3
// 先頭が 0 の番号（`-worktree-01`）は、番号から置き場を組み直すと別のフォルダを指すので、番号として読まない
const SLOT_NUMBER_PATTERN = /^[1-9]\d*$/

/**
 * 番号から、固定の worktree の置き場とロックの名前を組む。その番号のフォルダが、あるかは問わない。
 *
 * @param {string} gitCommonDirectory git の共通ディレクトリ（元のフォルダの `.git`）の絶対パス
 * @param {number} slotNumber 固定の worktree の番号
 * @returns {{ slotNumber: number, slotPath: string, lockName: string }}
 *   番号と、置き場（元のフォルダと同じ階層の `<元のフォルダ名>-worktree-<番号>`）と、番号のロックの名前
 */
export function buildWorktreeSlot(gitCommonDirectory, slotNumber) {
  return {
    slotNumber,
    slotPath: `${dirname(gitCommonDirectory)}-worktree-${slotNumber}`,
    lockName: `slot-${slotNumber}`
  }
}

/**
 * 置き場にフォルダがある固定の worktree を、番号の小さい順に挙げる。
 *
 * @param {string} gitCommonDirectory git の共通ディレクトリ（元のフォルダの `.git`）の絶対パス
 * @returns {ReturnType<typeof buildWorktreeSlot>[]} 置き場にフォルダがある番号。まだ作っていない番号は含まない
 * @throws {Error} 元のフォルダと同じ階層を読めなかったとき
 */
export function listWorktreeSlots(gitCommonDirectory) {
  const mainWorktreePath = dirname(gitCommonDirectory)
  const slotNamePrefix = `${basename(mainWorktreePath)}-worktree-`
  return readdirSync(dirname(mainWorktreePath))
    .filter(
      (entryName) =>
        entryName.startsWith(slotNamePrefix) &&
        SLOT_NUMBER_PATTERN.test(entryName.slice(slotNamePrefix.length))
    )
    .map((entryName) => Number(entryName.slice(slotNamePrefix.length)))
    .filter(Number.isSafeInteger)
    .sort((leftNumber, rightNumber) => leftNumber - rightNumber)
    .map((slotNumber) => buildWorktreeSlot(gitCommonDirectory, slotNumber))
}

/**
 * 番号のロックを置くディレクトリを返す。
 *
 * @param {string} gitCommonDirectory git の共通ディレクトリ（元のフォルダの `.git`）の絶対パス
 * @returns {string} ロックの置き場（まだ無いこともある）
 */
export function resolveWorktreeSlotLockDirectory(gitCommonDirectory) {
  return join(gitCommonDirectory, LOCK_DIRECTORY_NAME)
}

/**
 * 作業ディレクトリが中にある固定の worktree を引く。
 *
 * @param {{ slots: ReturnType<typeof listWorktreeSlots>, workingDirectory: string }} params
 *   slots: すべての固定の worktree / workingDirectory: 調べる作業ディレクトリ
 * @returns {ReturnType<typeof listWorktreeSlots>[number] | undefined} 中に居る固定の worktree。どれの外でもあれば undefined
 */
export function findSlotContainingDirectory({ slots, workingDirectory }) {
  return slots.find((slot) =>
    isWorkingDirectoryInside({
      workingDirectory,
      directoryPath: resolveRealPathIfPossible(slot.slotPath)
    })
  )
}

/**
 * シンボリックリンクを解いたパスを返す。解けないパスは、そのまま返す。
 *
 * @param {string} path 解くパス
 * @returns {string} 解いたパス。パスが無いなどで解けなければ path
 */
export function resolveRealPathIfPossible(path) {
  try {
    return realpathSync(path)
  } catch {
    // まだ作っていない番号や、フォルダを消した worktree のパスは解けないので、そのままのパスで比べる
    return path
  }
}

/**
 * 作業ツリーの、依存の導入の状態を返す。
 *
 * @param {string} worktreeRoot 調べる作業ツリーのルート（絶対パス）
 * @returns {typeof DEPENDENCY_INSTALL_STATE[keyof typeof DEPENDENCY_INSTALL_STATE]} 導入の状態
 * @throws {Error} git の問い合わせ・元のフォルダと同じ階層の読み出し・ロックファイルの読み出しに失敗したとき
 */
export function readDependencyInstallState(worktreeRoot) {
  const dependencyInstallLock = resolveSlotDependencyInstallLock(worktreeRoot)
  if (dependencyInstallLock === undefined) return DEPENDENCY_INSTALL_STATE.NOT_SLOT
  if (isDependencyInstallLockHeld(dependencyInstallLock)) {
    return DEPENDENCY_INSTALL_STATE.INSTALLING
  }
  return existsSync(join(worktreeRoot, 'node_modules', INSTALL_STAMP_FILE_NAME))
    ? DEPENDENCY_INSTALL_STATE.INSTALLED
    : DEPENDENCY_INSTALL_STATE.NOT_INSTALLED
}

/**
 * 固定の worktree の、依存の導入のロックの置き場と名前を返す。固定の worktree でなければ undefined を返す。
 *
 * @param {string} worktreeRoot 調べる作業ツリーのルート（絶対パス）
 * @returns {{ lockDirectory: string, lockName: string } | undefined}
 *   ロックの置き場（その作業ツリー専用の git ディレクトリ）と、拡張子を除いた名前。pidLockFile.mjs の名前付きのロックに渡せる
 * @throws {Error} git の問い合わせ・元のフォルダと同じ階層の読み出しに失敗したとき
 */
export function resolveSlotDependencyInstallLock(worktreeRoot) {
  const [gitCommonDirectory, gitDirectory] = execFileSync(
    'git',
    [
      '-C',
      worktreeRoot,
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--absolute-git-dir'
    ],
    {
      cwd: trustedWorkingDirectory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_QUERY_TIMEOUT_MS
    }
  )
    .trim()
    .split('\n')
  const slot = findSlotContainingDirectory({
    slots: listWorktreeSlots(gitCommonDirectory),
    workingDirectory: worktreeRoot
  })
  if (slot === undefined) return undefined
  return { lockDirectory: gitDirectory, lockName: DEPENDENCY_INSTALL_LOCK_NAME }
}

/**
 * 依存の導入のロックを、生きている持ち主が持っているかを返す。
 *
 * @param {{ lockDirectory: string, lockName: string }} dependencyInstallLock ロックの置き場と、拡張子を除いた名前
 * @returns {boolean} ロックがあり、持ち主が生きていれば true
 * @throws {Error} 無い以外の理由でロックファイルを読めなかったとき
 */
function isDependencyInstallLockHeld({ lockDirectory, lockName }) {
  let lockFileContent
  try {
    lockFileContent = readFileSync(join(lockDirectory, `${lockName}.lock`), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  return !isLockDeadOnThisMachine(lockFileContent)
}
