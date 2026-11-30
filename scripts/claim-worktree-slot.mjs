#!/usr/bin/env node
// 責務: 固定の worktree（使い回す追加の作業フォルダ）のうち、空いている一番小さい番号を取り、パスを出す。まだ無い番号は作る。
//
// 使い方:
//   npm run -s claim-worktree-slot
//   取れた worktree の絶対パスを、標準出力に1行で返す。1つも取れなければ、番号ごとのブランチと空かない理由を
//   標準エラーに出し、終了コード 1 で終わる。
//   Claude Code の Bash から打つ（環境変数 CLAUDE_PID が要る）。
//   まだ無い番号は origin/<デフォルトブランチ> の detached HEAD で作る（gh が要る。引き方は githubDefaultBranch.mjs）
//
// 設計意図（WHY）:
// - 空きの判定を手順の文章で守らせないよう、取る操作をスクリプトにする
// - 番号のロックを先に排他で取ってから、空きを確かめる。判定してから取ると、その隙間に2つのセッションが同じ番号を取りうる
// - 取れた番号のロックは外さない。持ち主を CLAUDE_PID（Claude Code のプロセス番号）にして、このスクリプトが終わった後も、
//   セッションが生きている間は取られたままにする
// - 自分のロックがある番号も、ほかの番号と同じ条件を確かめて渡す。ロックがあるだけで飛ばすと、取った後の手順が失敗して
//   打ち直すたびに、このセッションが番号を1つずつ抱え込む。条件を満たさなくても、そのロックは外さない
// - CLAUDE_PID が無ければ止める。すぐ終わるプロセスを持ち主にしたロックはすぐ死ぬので、取ってから worktree に入るまでの間に、
//   別のセッションが同じ番号を取りうる。CLAUDE_PID は公開された仕様ではない
// - ロックが取れても、次の2つを満たさない番号は渡さない
//   - 生きたセッションの cwd が中に無い：ロックを持たずに中に居るセッション（resume で CLAUDE_PID が変わったなど）の
//     足元を渡さないため。cwd を確かめられないときは、空いていない扱いにする
//   - 未コミットの変更（未追跡を含む）が無い：落ちたセッションの作業である見込みが高いため。stash で退避して取ると、
//     その作業が人間に気づかれないまま stash に埋もれる
// - 1つの番号を確かめる・作る途中で失敗しても、次の番号へ進む。フォルダを手で消して git に登録が残った番号などが
//   1つあるだけで、ほかの空いた番号まで取れなくならないようにする
// - どの番号も空かなければ、番号を作り足さずに止める。同時に動かす作業は元のフォルダと固定の worktree で足りる前提で、
//   作り足すと、片付いていない worktree が気づかれないまま増える

import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readDefaultBranchName } from './githubDefaultBranch.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'
import {
  readLiveSessionWorkingDirectories,
  resolveClaudeConfigDirectory
} from './liveClaudeSessions.mjs'
import { releaseLockFile, tryAcquireNamedLockFile } from './pidLockFile.mjs'
import { runCommand } from './runCommand.mjs'
import { listWorktreeSlots, resolveWorktreeSlotLockDirectory } from './worktreeSlots.mjs'

/**
 * @typedef {object} ClaimContext どの番号を確かめるときにも使う値
 * @property {number} sessionProcessId ロックの持ち主にする、Claude Code のプロセス番号
 * @property {string} configDirectory Claude Code の設定ディレクトリ
 * @property {string} gitCommonDirectory git の共通ディレクトリの絶対パス
 */

/** @typedef {{ isClaimed: true } | { isClaimed: false, reason: string }} SlotClaimResult 番号を取れたか。取れなければ空かない理由を持つ */

/**
 * CLI として実行したときの本体。取れた worktree のパスを出力する。
 *
 * @returns {void}
 * @throws {BusinessError} CLAUDE_PID が無いとき・どの番号も使用中のとき
 * @throws {TechnicalError} git の共通ディレクトリを引けないとき・どの番号も取れず、確かめるか作るのに失敗した番号があるとき
 */
function runCli() {
  const sessionProcessId = parseSessionProcessId(process.env.CLAUDE_PID)
  const configDirectory = resolveClaudeConfigDirectory(process.env)
  const gitCommonDirectory = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const { slotPath, failureReports } = claimWorktreeSlot({
    sessionProcessId,
    configDirectory,
    gitCommonDirectory
  })
  failureReports.forEach((failureReport) => console.error(failureReport))
  console.log(slotPath)
}

/**
 * 環境変数 CLAUDE_PID の値を、プロセス番号として読む。
 *
 * @param {string | undefined} rawSessionProcessId 環境変数の値
 * @returns {number} プロセス番号
 * @throws {BusinessError} 値が無い・正の整数でないとき
 */
function parseSessionProcessId(rawSessionProcessId) {
  const sessionProcessId = Number(rawSessionProcessId)
  if (!Number.isInteger(sessionProcessId) || sessionProcessId <= 0) {
    throw new BusinessError(
      '環境変数 CLAUDE_PID にプロセス番号がありません。Claude Code の Bash から打ってください'
    )
  }
  return sessionProcessId
}

/**
 * 番号の小さい順に確かめ、最初に取れた固定の worktree を返す。
 *
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {{ slotPath: string, failureReports: string[] }}
 *   取れた worktree の絶対パスと、それより前の番号のうち、確かめるか作るのに失敗したものの報告
 * @throws {BusinessError} どの番号も使用中のとき。メッセージは番号ごとのブランチと理由を含む
 * @throws {TechnicalError} どの番号も取れず、確かめるか作るのに失敗した番号があるとき。メッセージは同上
 */
function claimWorktreeSlot(context) {
  const unavailableReports = []
  const failureReports = []
  for (const slot of listWorktreeSlots(context.gitCommonDirectory)) {
    const claimResult = tryClaimSlotCatchingFailure(slot, context)
    if (claimResult.isClaimed) return { slotPath: slot.slotPath, failureReports }
    const slotReport = formatUnavailableSlotReport(slot, {
      reason: claimResult.reason,
      gitCommonDirectory: context.gitCommonDirectory
    })
    unavailableReports.push(slotReport)
    if (claimResult.isFailure) failureReports.push(slotReport)
  }
  // 失敗が混じるときは、利用者が worktree を片付けるだけで直るとは限らないので、技術的な失敗にする
  const UnavailableError = failureReports.length > 0 ? TechnicalError : BusinessError
  throw new UnavailableError(
    `空いている固定の worktree がありません\n${unavailableReports.join('\n')}`
  )
}

/**
 * 番号を1つ取りにいく。途中の失敗は投げずに、取れない理由として返す。
 *
 * @param {{ slotPath: string, lockName: string }} slot 取ろうとする固定の worktree
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {{ isClaimed: true } | { isClaimed: false, reason: string, isFailure: boolean }}
 *   取れたか。取れなければ理由と、使用中でなく失敗が原因なら true の isFailure
 */
function tryClaimSlotCatchingFailure(slot, context) {
  try {
    const claimResult = tryClaimSlot(slot, context)
    return claimResult.isClaimed ? claimResult : { ...claimResult, isFailure: false }
  } catch (error) {
    return {
      isClaimed: false,
      reason: `確かめるか作るのに失敗した: ${error.message}`,
      isFailure: true
    }
  }
}

/**
 * 番号のロックを持ったうえで空きを確かめる。取れた番号はロックを持ったままにする。
 * 取れなかった番号には、この実行で取ったロックを残さない。同じセッションが前に取ったロックは残す。
 *
 * @param {{ slotPath: string, lockName: string }} slot 取ろうとする固定の worktree
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {SlotClaimResult} 取れたかと、取れなければその理由
 * @throws {TechnicalError} まだ無い番号を作れなかった・空きを確かめられなかったとき
 * @throws {Error} ロック・置き場・会話ログのファイルを読めなかった・作れなかった・消せなかったとき
 */
function tryClaimSlot({ slotPath, lockName }, context) {
  const { lock, holderPid } = tryAcquireNamedLockFile({
    lockDirectory: resolveWorktreeSlotLockDirectory(context.gitCommonDirectory),
    lockName,
    ownerPid: context.sessionProcessId
  })
  if (lock === null && holderPid !== context.sessionProcessId) {
    return { isClaimed: false, reason: `ロックを取れない（持ち主の PID: ${holderPid ?? '不明'}）` }
  }
  let isClaimed = false
  try {
    const unavailableReason = prepareSlot(slotPath, context)
    isClaimed = unavailableReason === undefined
    return isClaimed ? { isClaimed: true } : { isClaimed: false, reason: unavailableReason }
  } finally {
    // lock が null なのは、このセッションが前に取ったロックがあるとき
    if (!isClaimed && lock !== null) releaseLockFile(lock)
  }
}

/**
 * ロックを取った番号を使える状態にする。まだ無ければ作り、あれば空いているかを確かめる。
 *
 * @param {string} slotPath 固定の worktree の置き場
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {string | undefined} 空かない理由。使える状態なら undefined
 * @throws {TechnicalError} まだ無い番号を作れなかった・空きを確かめられなかったとき
 * @throws {Error} 置き場や会話ログのファイルを読めなかったとき
 */
function prepareSlot(slotPath, context) {
  if (!existsSync(slotPath)) {
    createSlotWorktree(slotPath)
    return undefined
  }
  if (!isOwnWorktree({ slotPath, gitCommonDirectory: context.gitCommonDirectory })) {
    return 'このリポジトリの worktree でないものがある'
  }
  return (
    findReasonFromSessions({ slotPath, configDirectory: context.configDirectory }) ??
    findReasonFromUncommittedChanges(slotPath)
  )
}

/**
 * origin/<デフォルトブランチ> の最新を、detached HEAD の worktree にする。
 *
 * @param {string} slotPath 作る場所
 * @returns {void}
 * @throws {TechnicalError} デフォルトブランチを引けない・fetch か worktree の作成が失敗したとき
 */
function createSlotWorktree(slotPath) {
  const defaultBranchName = readDefaultBranchName(runGit(['remote', 'get-url', 'origin']))
  runGit(['fetch', 'origin', '--end-of-options', defaultBranchName])
  runGit(['worktree', 'add', '--detach', slotPath, `refs/remotes/origin/${defaultBranchName}`])
}

/**
 * 置き場にあるものが、このリポジトリの worktree のルートかを返す。
 *
 * @param {{ slotPath: string, gitCommonDirectory: string }} params
 *   slotPath: 固定の worktree の置き場 / gitCommonDirectory: このリポジトリの git の共通ディレクトリの絶対パス
 * @returns {boolean} このリポジトリの worktree のルートなら true。別のリポジトリ・ほかの作業ツリーの中のフォルダなら false
 * @throws {TechnicalError} git が確かめられないとき（git の管理下に無いフォルダを含む）
 */
function isOwnWorktree({ slotPath, gitCommonDirectory }) {
  const [slotCommonDirectory, slotTopLevel] = runGit([
    '-C',
    slotPath,
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
    '--show-toplevel'
  ]).split('\n')
  return (
    isSameDirectory(slotCommonDirectory, gitCommonDirectory) &&
    isSameDirectory(slotTopLevel, slotPath)
  )
}

/**
 * 生きたセッションが理由で、worktree が空かないかを調べる。
 *
 * @param {{ slotPath: string, configDirectory: string }} params
 *   slotPath: 調べる worktree / configDirectory: Claude Code の設定ディレクトリ
 * @returns {string | undefined} 空かない理由（中に居るセッションがある）。無ければ undefined
 * @throws {TechnicalError} セッションの登録ファイルや会話ログから、作業中のフォルダを引けないとき
 * @throws {Error} 置き場や会話ログのファイルを読めなかったとき
 */
function findReasonFromSessions({ slotPath, configDirectory }) {
  const slotRealPath = realpathSync(slotPath)
  const isUsed = readLiveSessionWorkingDirectories(configDirectory).some((workingDirectory) =>
    isSameOrInsideDirectory({
      targetPath: resolveRealPathIfPossible(workingDirectory),
      directoryPath: slotRealPath
    })
  )
  return isUsed ? '中で作業中のセッションがある' : undefined
}

/**
 * 未コミットの変更が理由で、worktree が空かないかを調べる。
 *
 * @param {string} slotPath 調べる worktree
 * @returns {string | undefined} 空かない理由（未追跡を含む変更がある）。無ければ undefined
 * @throws {TechnicalError} git が失敗して確かめられないとき
 */
function findReasonFromUncommittedChanges(slotPath) {
  // 利用者の設定（status.showUntrackedFiles=no）で、未追跡のファイルが隠れないようにする
  const changes = runGit(['-C', slotPath, 'status', '--porcelain', '--untracked-files=normal'])
  return changes === '' ? undefined : '未コミットの変更がある'
}

/**
 * 空かない番号1つ分の報告を組み立てる。
 *
 * @param {{ slotNumber: number, slotPath: string }} slot 空かなかった固定の worktree
 * @param {{ reason: string, gitCommonDirectory: string }} params
 *   reason: 空かない理由 / gitCommonDirectory: このリポジトリの git の共通ディレクトリの絶対パス
 * @returns {string} 番号・ブランチ・理由・置き場を載せた2行
 */
function formatUnavailableSlotReport({ slotNumber, slotPath }, { reason, gitCommonDirectory }) {
  const branchDescription = describeSlotBranch({ slotPath, gitCommonDirectory })
  return `  ${slotNumber}番（ブランチ: ${branchDescription}）: ${reason}\n    ${slotPath}`
}

/**
 * 空かない番号の報告に載せる、中のブランチを返す。
 *
 * @param {{ slotPath: string, gitCommonDirectory: string }} params
 *   slotPath: 固定の worktree の置き場 / gitCommonDirectory: このリポジトリの git の共通ディレクトリの絶対パス
 * @returns {string} ブランチ名。ブランチに乗っていなければ `detached HEAD`、置き場に何も無ければ `未作成`、
 *   このリポジトリの worktree でない・引けないときは `不明`
 */
function describeSlotBranch({ slotPath, gitCommonDirectory }) {
  if (!existsSync(slotPath)) return '未作成'
  try {
    if (!isOwnWorktree({ slotPath, gitCommonDirectory })) return '不明'
    return runGit(['-C', slotPath, 'branch', '--show-current']) || 'detached HEAD'
  } catch {
    return '不明'
  }
}

/**
 * 2つのパスが、同じディレクトリを指すかを返す。
 *
 * @param {string} leftPath 実在するパス
 * @param {string} rightPath 実在するパス
 * @returns {boolean} 同じなら true
 * @throws {Error} どちらかのパスが無いとき
 */
function isSameDirectory(leftPath, rightPath) {
  // relative は、Windows では大文字・小文字と区切り文字の違いを同じとみなす
  return relative(realpathSync(leftPath), realpathSync(rightPath)) === ''
}

/**
 * シンボリックリンクを解いたパスを返す。解けないパスは、そのまま返す。
 *
 * @param {string} path 解くパス
 * @returns {string} 解いたパス。パスが無いなどで解けなければ path
 */
function resolveRealPathIfPossible(path) {
  try {
    return realpathSync(path)
  } catch {
    // 消えたフォルダを作業中のフォルダに持つセッションもあるので、記録されたままのパスで比べる
    return path
  }
}

/**
 * パスが、ディレクトリそのものか、その中にあるかを返す。
 *
 * @param {{ targetPath: string, directoryPath: string }} params
 *   targetPath: 調べるパス（無くてもよい） / directoryPath: 基準のディレクトリ
 * @returns {boolean} 同じか中にあれば true
 */
function isSameOrInsideDirectory({ targetPath, directoryPath }) {
  const relativePath = relative(directoryPath, targetPath)
  return relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
}

/**
 * git を1回実行し、標準出力の末尾の改行を落として返す。
 *
 * @param {string[]} args git に渡す引数
 * @returns {string} 標準出力
 * @throws {TechnicalError} git が失敗したとき（`runCommand` と同じ）
 */
function runGit(args) {
  return runCommand('git', args)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
