// 責務: 固定の worktree（使い回す追加の作業フォルダ）の置き場の知識（数・置き場・番号のロックの置き場と名前・
//   ディレクトリがどの番号の中にあるか）のみを担う。
//
// 設計意図（WHY）:
// - どれも git の共通ディレクトリ（元のフォルダの `.git`）を基準にする。作業中の worktree のルートを基準にすると、
//   worktree の中から使ったときに置き場がずれる
// - ロックは git の共通ディレクトリの下に置く。worktree の中に置くと、自分のロックが未追跡のファイルに見え、
//   まだ作っていない番号にも置けない

import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { isWorkingDirectoryInside } from './liveClaudeSessions.mjs'

// 元のフォルダと合わせた5つの作業場で足りる、という人間の判断による数
const WORKTREE_SLOT_COUNT = 4
const LOCK_DIRECTORY_NAME = 'worktree-slot-locks'

/**
 * 固定の worktree を、番号の小さい順に挙げる。まだ作っていない番号も含む。
 *
 * @param {string} gitCommonDirectory git の共通ディレクトリ（元のフォルダの `.git`）の絶対パス
 * @returns {{ slotNumber: number, slotPath: string, lockName: string }[]}
 *   番号と、置き場（元のフォルダと同じ階層の `<元のフォルダ名>-worktree-<番号>`）と、番号のロックの名前
 */
export function listWorktreeSlots(gitCommonDirectory) {
  const mainWorktreePath = dirname(gitCommonDirectory)
  return Array.from({ length: WORKTREE_SLOT_COUNT }, (_, index) => {
    const slotNumber = index + 1
    return {
      slotNumber,
      slotPath: `${mainWorktreePath}-worktree-${slotNumber}`,
      lockName: `slot-${slotNumber}`
    }
  })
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
