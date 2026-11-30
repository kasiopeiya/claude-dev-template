#!/usr/bin/env node
// 責務: 固定の worktree（使い回す追加の作業フォルダ）のうち、空いている一番小さい番号を取り、作業ブランチと依存を揃えて、
//   パスを出す。まだ無い番号は作る。
//
// 使い方:
//   npm run -s claim-worktree-slot -- <ブランチ名>
//   取れた worktree の絶対パスを、標準出力に1行で返す（経過と npm の出力は標準エラーに出す）。1つも取れなければ、
//   番号ごとのブランチと空かない理由を標準エラーに出し、終了コード 1 で終わる。
//   Claude Code の Bash から打つ（環境変数 CLAUDE_PID が要る）。gh も要る（引き方は githubDefaultBranch.mjs）。
//   まだ無い番号は origin/<デフォルトブランチ> の detached HEAD で作る。
//   ブランチは origin/<デフォルトブランチ> の最新から作る。同名のローカルブランチがあれば、そのまま切り替える。
//   origin にだけあれば、それを追跡するブランチを作る。デフォルトブランチの名前は指定できない。
//   指定のブランチを持つ固定の worktree があれば、番号の大小によらず、その番号だけを確かめて取る。
//   固定の worktree の外（元のフォルダなど）が持っていれば、番号を取らずに止める。
//   固定の worktree の中（セッションの作業ディレクトリが中にある）から打つと、その番号だけを確かめ、そこで作業ブランチへ
//   切り替える。指定のブランチを別の番号が持っていれば止める。
//
// 設計意図（WHY）:
// - 空きの判定・ブランチの切り替え・依存の導入を手順の文章で守らせないよう、スクリプトにする
// - 番号のロックを先に排他で取ってから、空きを確かめる。判定してから取ると、その隙間に2つのセッションが同じ番号を取りうる
// - 取れた番号のロックは外さない。持ち主を CLAUDE_PID（Claude Code のプロセス番号）にして、このスクリプトが終わった後も、
//   セッションが生きている間は取られたままにする
// - 自分のロックがある番号も飛ばさず、空きを確かめて渡す。ロックがあるだけで飛ばすと、取った後の手順が失敗して
//   打ち直すたびに、このセッションが番号を1つずつ抱え込む。条件を満たさなくても、前に取ったロックは外さない
// - CLAUDE_PID が無ければ止める。すぐ終わるプロセスを持ち主にしたロックはすぐ死ぬので、取ってから worktree に入るまでの間に、
//   別のセッションが同じ番号を取りうる。CLAUDE_PID は公開された仕様ではない
// - ロックが取れても、次の3つを満たさない番号は渡さない
//   - ほかの生きたセッションの cwd が中に無い：ロックを持たずに中に居るセッション（resume で CLAUDE_PID が変わったなど）の
//     足元を渡さないため。cwd を確かめられないときは、空いていない扱いにする
//   - 未コミットの変更（未追跡を含む）が無い：落ちたセッションの作業である見込みが高いため。stash で退避して取ると、
//     その作業が人間に気づかれないまま stash に埋もれる
//   - 中の作業が終わっている（HEAD に origin/<デフォルトブランチ> に無いコミットが無いか、ブランチがマージ済み PR の作業）：
//     EnterWorktree で入ったセッションは、resume すると同じ worktree へ戻る（https://code.claude.com/docs/en/worktrees）。
//     別のブランチに切り替えて渡すと、前の持ち主が CI の失敗などを直すコミットが、他人のブランチに乗る。
//     判定できなければ、空いていない扱いにする。マージされずに閉じた PR のブランチは空かないので、人間が片付ける。
//     コミットが無ければ終わったとみなす（Claude Code が --worktree の worktree を使い直す条件と同じ向き）。引き換えに、
//     コミットする前に終わったセッションを resume すると、別のブランチに居ることがある
// - 次の番号には、「中の作業が終わっている」の条件を当てない
//   - このセッションの番号（自分のロックがある番号と、ロックを取れて自分の cwd が中にある番号）：防ぎたいのは前の持ち主の
//     resume で、前の持ち主は自分である
//   - 指定のブランチに乗っている番号：ブランチが切り替わらないので、前の持ち主が resume しても同じブランチに居る。
//     当てると、マージ前の作業を新しいセッションが再開できない
// - 固定の worktree の中から打ったら、別の番号へ移らない。.claude/worktrees/ の外への EnterWorktree は人間の承認が要り、
//   移った後も元の番号のロックが残る
// - 自分の作業ディレクトリを確かめられなければ止める。中に居る番号を見落とすと、別の番号を取りうる
// - 1つの番号を確かめる・作る途中で失敗しても、次の番号へ進む。フォルダを手で消して git に登録が残った番号などが
//   1つあるだけで、ほかの空いた番号まで取れなくならないようにする
// - どの番号も空かなければ、番号を作り足さずに止める。同時に動かす作業は元のフォルダと固定の worktree で足りる前提で、
//   作り足すと、片付いていない worktree が気づかれないまま増える
// - デフォルトブランチは checkout しない。git は1つのブランチを2つの worktree で checkout させない（#1088 の決定記録
//   2811631）。元のフォルダが持っていれば切り替えが失敗し、持っていない間に固定の worktree が持つと、元のフォルダが戻れなくなる
// - 同じ理由で、ブランチを持つ固定の worktree があれば、その番号だけを確かめる。小さい番号を取ると切り替えが失敗し、
//   ロックが残るので、打ち直しても同じ番号で失敗し続ける
// - ブランチと依存は、番号を取り切った後に揃える。ブランチや npm ci の失敗を番号の失敗として次へ進むと、同じ失敗を
//   番号の数だけ繰り返し、まだ無い番号を次々に作る。失敗してもロックは残り、打ち直すと条件を満たす限り同じ番号を使う
// - npm ci は、`npm run` が渡す npm_execpath（npm 本体のパス）を node で起動する。Windows の `npm` は `.cmd` でシェルなしに
//   起動できないので、`npm` の名前で起動すると scripts/auto-programmer/windowsShimFallback.mjs に頼ることになる

import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readDefaultBranchName } from './githubDefaultBranch.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'
import { readLiveSessions, resolveClaudeConfigDirectory } from './liveClaudeSessions.mjs'
import { isCoveredByMergedPullRequest } from './mergedPullRequestCoverage.mjs'
import { installOutdatedDependencies } from './npmDependencyInstall.mjs'
import { releaseLockFile, tryAcquireNamedLockFile } from './pidLockFile.mjs'
import { runCommand } from './runCommand.mjs'
import { listWorktreeSlots, resolveWorktreeSlotLockDirectory } from './worktreeSlots.mjs'

// `git check-ref-format --branch` が、ブランチ名に使えない文字列を拒むときの終了コード
const INVALID_BRANCH_NAME_EXIT_CODE = 128
// 成功した npm ci の印のファイル名。変えると、既存の固定の worktree が次の実行で依存をすべて入れ直す
const INSTALL_STAMP_FILE_NAME = '.claim-worktree-slot-installed'

/**
 * @typedef {object} ClaimContext どの番号を確かめるときにも使う値
 * @property {number} sessionProcessId ロックの持ち主にする、Claude Code のプロセス番号
 * @property {string} configDirectory Claude Code の設定ディレクトリ
 * @property {string} gitCommonDirectory git の共通ディレクトリの絶対パス
 * @property {string} originUrl origin の URL
 * @property {string} defaultBranchName GitHub に設定されたデフォルトブランチ名
 * @property {string} branchName 作業ブランチ名
 * @property {string | undefined} ownOccupiedSlotPath このセッションの cwd が中にある固定の worktree。外なら undefined
 */

/** @typedef {{ isClaimed: true } | { isClaimed: false, reason: string }} SlotClaimResult 番号を取れたか。取れなければ空かない理由を持つ */

/**
 * CLI として実行したときの本体。固定の worktree を取り、作業ブランチと依存を揃えて、パスを出力する。
 *
 * @returns {void}
 * @throws {BusinessError} CLAUDE_PID か npm_execpath が無いとき・ブランチ名の指定が不正なとき・指定のブランチを持つ場所が
 *   使えないとき・確かめた番号がどれも使用中のとき
 * @throws {TechnicalError} git や gh が失敗したとき・自分の作業ディレクトリを確かめられないとき・どの番号も取れず、
 *   確かめるか作るのに失敗した番号があるとき・npm ci が失敗したとき
 * @throws {Error} セッションの置き場や会話ログのファイルを読めなかったとき
 */
function runCli() {
  // 引数と環境変数の誤りは、番号のロックを取る前に止める
  const sessionProcessId = parseSessionProcessId(process.env.CLAUDE_PID)
  const npmCliPath = parseNpmCliPath(process.env.npm_execpath)
  const branchName = parseBranchName(process.argv.slice(2))
  const originUrl = runGit(['remote', 'get-url', 'origin'])
  const defaultBranchName = readDefaultBranchName(originUrl)
  rejectDefaultBranch({ branchName, defaultBranchName })
  const gitCommonDirectory = runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const configDirectory = resolveClaudeConfigDirectory(process.env)
  const slots = listWorktreeSlots(gitCommonDirectory)
  const ownOccupiedSlot = findOwnOccupiedSlot(slots, { sessionProcessId, configDirectory })
  const candidateSlots = listCandidateSlots({ branchName, slots, ownOccupiedSlot })
  // 中の作業が終わったかの判定と、まだ無い番号の作成は、origin/<デフォルトブランチ> の最新を基準にする
  fetchOriginBranch(defaultBranchName)
  const { slotPath, failureReports } = claimWorktreeSlot(candidateSlots, {
    sessionProcessId,
    configDirectory,
    gitCommonDirectory,
    originUrl,
    defaultBranchName,
    branchName,
    ownOccupiedSlotPath: ownOccupiedSlot?.slotPath
  })
  failureReports.forEach((failureReport) => console.error(failureReport))
  switchToWorkBranch({ slotPath, branchName, defaultBranchName })
  installSlotDependencies({ slotPath, npmCliPath })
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
 * 環境変数 npm_execpath の値を、npm 本体のパスとして読む。
 *
 * @param {string | undefined} rawNpmCliPath 環境変数の値
 * @returns {string} npm 本体のパス
 * @throws {BusinessError} 値が無いとき
 */
function parseNpmCliPath(rawNpmCliPath) {
  if (!rawNpmCliPath) {
    throw new BusinessError(
      '環境変数 npm_execpath がありません。`npm run -s claim-worktree-slot -- <ブランチ名>` で打ってください'
    )
  }
  return rawNpmCliPath
}

/**
 * コマンドライン引数を、作業ブランチ名として読む。
 *
 * @param {string[]} commandLineArguments コマンドライン引数
 * @returns {string} ブランチ名
 * @throws {BusinessError} 引数が1つでない・ブランチ名として使えないとき
 * @throws {TechnicalError} git で名前を確かめられないとき
 */
function parseBranchName(commandLineArguments) {
  const [branchName] = commandLineArguments
  if (commandLineArguments.length !== 1 || !isUsableBranchName(branchName)) {
    throw new BusinessError(
      'ブランチ名を1つ指定してください: npm run -s claim-worktree-slot -- <ブランチ名>'
    )
  }
  return branchName
}

/**
 * 文字列が、そのままブランチ名に使えるかを返す。
 *
 * @param {string} branchName 調べる文字列
 * @returns {boolean} 使えれば true
 * @throws {TechnicalError} git を起動できないなど、名前の良し悪しでない失敗のとき
 */
function isUsableBranchName(branchName) {
  try {
    // `@{-1}`（直前のブランチ）のような省略記法は別の名前に展開されるので、入力と同じ名前が返るかも見る
    return runGit(['check-ref-format', '--branch', branchName]) === branchName
  } catch (error) {
    // git は、使えない名前を終了コード 128 で拒む。起動できないときは終了コードが無い
    if (error.cause?.status === INVALID_BRANCH_NAME_EXIT_CODE) return false
    throw error
  }
}

/**
 * 作業ブランチにデフォルトブランチが指定されていたら止める。
 *
 * @param {{ branchName: string, defaultBranchName: string }} params
 *   branchName: 指定された作業ブランチ名 / defaultBranchName: デフォルトブランチ名
 * @returns {void}
 * @throws {BusinessError} 2つが同じとき
 */
function rejectDefaultBranch({ branchName, defaultBranchName }) {
  if (branchName === defaultBranchName) {
    throw new BusinessError(
      `デフォルトブランチ（${defaultBranchName}）は作業ブランチにできません。別のブランチ名を指定してください`
    )
  }
}

/**
 * このセッションの作業ディレクトリが中にある固定の worktree を引く。
 *
 * @param {ReturnType<typeof listWorktreeSlots>} slots すべての固定の worktree
 * @param {{ sessionProcessId: number, configDirectory: string }} params
 *   sessionProcessId: このセッションのプロセス番号 / configDirectory: Claude Code の設定ディレクトリ
 * @returns {ReturnType<typeof listWorktreeSlots>[number] | undefined} 中に居る固定の worktree。どれの外でもあれば undefined
 * @throws {TechnicalError} このセッションの登録ファイルが無いとき・生きたセッションの作業ディレクトリを引けないとき
 * @throws {Error} セッションの置き場や会話ログのファイルを読めなかったとき
 */
function findOwnOccupiedSlot(slots, { sessionProcessId, configDirectory }) {
  const ownSession = readLiveSessions(configDirectory).find(({ pid }) => pid === sessionProcessId)
  if (ownSession === undefined) {
    throw new TechnicalError(
      `このセッション（PID: ${sessionProcessId}）の登録ファイルが無く、作業ディレクトリを確かめられません`
    )
  }
  const ownWorkingDirectory = resolveRealPathIfPossible(ownSession.workingDirectory)
  return slots.find((slot) =>
    isSameOrInsideDirectory({
      targetPath: ownWorkingDirectory,
      directoryPath: resolveRealPathIfPossible(slot.slotPath)
    })
  )
}

/**
 * 確かめる固定の worktree を挙げる。
 *
 * @param {{ branchName: string, slots: ReturnType<typeof listWorktreeSlots>,
 *   ownOccupiedSlot: ReturnType<typeof listWorktreeSlots>[number] | undefined }} params
 *   branchName: 作業ブランチ名 / slots: すべての固定の worktree / ownOccupiedSlot: このセッションが中に居るもの
 * @returns {ReturnType<typeof listWorktreeSlots>} 中に居るものがあればそれだけ。外からなら、ブランチを持つものが
 *   あればそれだけ、どこも持っていなければ全部
 * @throws {BusinessError} 固定の worktree でない場所がブランチを持つとき・中に居るのに別の番号がブランチを持つとき
 * @throws {TechnicalError} git が失敗したとき
 */
function listCandidateSlots({ branchName, slots, ownOccupiedSlot }) {
  const holderSlot = findSlotHoldingBranch({ branchName, slots })
  if (ownOccupiedSlot === undefined) return holderSlot === undefined ? slots : [holderSlot]
  if (holderSlot !== undefined && holderSlot !== ownOccupiedSlot) {
    throw new BusinessError(
      `ブランチ ${branchName} は ${holderSlot.slotNumber}番が使っています。いま中に居る ${ownOccupiedSlot.slotNumber}番からは、別の番号へ移りません`
    )
  }
  return [ownOccupiedSlot]
}

/**
 * ブランチを持つ固定の worktree を引く。
 *
 * @param {{ branchName: string, slots: ReturnType<typeof listWorktreeSlots> }} params
 *   branchName: 作業ブランチ名 / slots: すべての固定の worktree
 * @returns {ReturnType<typeof listWorktreeSlots>[number] | undefined} ブランチを持つもの。どこも持っていなければ undefined
 * @throws {BusinessError} 固定の worktree でない場所がブランチを持つとき
 * @throws {TechnicalError} git が失敗したとき
 */
function findSlotHoldingBranch({ branchName, slots }) {
  const holderPath = findWorktreePathHoldingBranch(branchName)
  if (holderPath === undefined) return undefined
  const holderSlot = slots.find(
    (slot) =>
      relative(resolveRealPathIfPossible(slot.slotPath), resolveRealPathIfPossible(holderPath)) ===
      ''
  )
  if (holderSlot === undefined) {
    throw new BusinessError(
      `ブランチ ${branchName} は、固定の worktree でない次の場所が使っています: ${holderPath}`
    )
  }
  return holderSlot
}

/**
 * ブランチを checkout している worktree を引く。
 *
 * @param {string} branchName ブランチ名
 * @returns {string | undefined} その worktree のパス。どこも持っていなければ undefined
 * @throws {TechnicalError} git が失敗したとき
 */
function findWorktreePathHoldingBranch(branchName) {
  // 1つの worktree が空行で区切られた1かたまりで、1行目が `worktree <パス>`
  const holderLines = runGit(['worktree', 'list', '--porcelain'])
    .split('\n\n')
    .map((worktreeRecord) => worktreeRecord.split('\n'))
    .find((lines) => lines.includes(`branch refs/heads/${branchName}`))
  return holderLines?.[0].slice('worktree '.length)
}

/**
 * 番号の小さい順に確かめ、最初に取れた固定の worktree を返す。
 *
 * @param {ReturnType<typeof listWorktreeSlots>} candidateSlots 確かめる固定の worktree
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {{ slotPath: string, failureReports: string[] }}
 *   取れた worktree の絶対パスと、それより前の番号のうち、確かめるか作るのに失敗したものの報告
 * @throws {BusinessError} 確かめた番号がどれも使用中のとき。メッセージは番号ごとのブランチと理由を含む
 * @throws {TechnicalError} どの番号も取れず、確かめるか作るのに失敗した番号があるとき。メッセージは同上
 */
function claimWorktreeSlot(candidateSlots, context) {
  const unavailableReports = []
  const failureReports = []
  for (const slot of candidateSlots) {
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
  const summary =
    context.ownOccupiedSlotPath === undefined
      ? '空いている固定の worktree がありません'
      : '中に居る固定の worktree を使えません（中からは、別の番号へ移りません）'
  throw new UnavailableError(`${summary}\n${unavailableReports.join('\n')}`)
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
  // lock が null なのは、このセッションが前に取ったロックがあるとき
  const isOwnSessionSlot = lock === null || slotPath === context.ownOccupiedSlotPath
  let isClaimed = false
  try {
    // 中の作業が終わったかは、gh を呼びうるので最後に見る
    const unavailableReason =
      prepareSlot(slotPath, context) ??
      (isOwnSessionSlot || isSlotOnBranch(slotPath, context.branchName)
        ? undefined
        : findReasonFromUnfinishedWork(slotPath, context))
    isClaimed = unavailableReason === undefined
    return isClaimed ? { isClaimed: true } : { isClaimed: false, reason: unavailableReason }
  } finally {
    if (!isClaimed && lock !== null) releaseLockFile(lock)
  }
}

/**
 * ロックを取った番号を使える状態にする。まだ無ければ作り、あれば、ほかのセッションと未コミットの変更が無いかを確かめる。
 * 中の作業が終わったかは確かめない。
 *
 * @param {string} slotPath 固定の worktree の置き場
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {string | undefined} 空かない理由。使える状態なら undefined
 * @throws {TechnicalError} まだ無い番号を作れなかった・空きを確かめられなかったとき
 * @throws {Error} 置き場や会話ログのファイルを読めなかったとき
 */
function prepareSlot(slotPath, context) {
  if (!existsSync(slotPath)) {
    createSlotWorktree({ slotPath, defaultBranchName: context.defaultBranchName })
    return undefined
  }
  if (!isOwnWorktree({ slotPath, gitCommonDirectory: context.gitCommonDirectory })) {
    return 'このリポジトリの worktree でないものがある'
  }
  return (
    findReasonFromOtherSessions(slotPath, context) ?? findReasonFromUncommittedChanges(slotPath)
  )
}

/**
 * origin/<デフォルトブランチ> を、detached HEAD の worktree にする。最新にするには、呼ぶ前に fetch しておく。
 *
 * @param {{ slotPath: string, defaultBranchName: string }} params
 *   slotPath: 作る場所 / defaultBranchName: デフォルトブランチ名
 * @returns {void}
 * @throws {TechnicalError} worktree の作成が失敗したとき
 */
function createSlotWorktree({ slotPath, defaultBranchName }) {
  runGit(['worktree', 'add', '--detach', slotPath, `refs/remotes/origin/${defaultBranchName}`])
}

/**
 * origin のブランチ1つの最新を取得する。
 *
 * @param {string} branchName origin にあるブランチ名
 * @returns {void}
 * @throws {TechnicalError} fetch が失敗したとき
 */
function fetchOriginBranch(branchName) {
  runGit(['fetch', 'origin', '--end-of-options', branchName])
}

/**
 * 取った worktree を作業ブランチに乗せる。同名のローカルブランチがあれば切り替える。origin にだけあれば、
 * それを追跡するブランチを作る。どちらにも無ければ、origin/<デフォルトブランチ> の最新から作る。
 *
 * @param {{ slotPath: string, branchName: string, defaultBranchName: string }} params
 *   slotPath: 取った worktree / branchName: 作業ブランチ名 / defaultBranchName: デフォルトブランチ名
 * @returns {void}
 * @throws {TechnicalError} git が失敗したとき
 */
function switchToWorkBranch({ slotPath, branchName, defaultBranchName }) {
  if (runGit(['branch', '--list', branchName]) !== '') {
    runGit(['-C', slotPath, 'switch', branchName])
    return
  }
  // origin の同名ブランチを見落としてデフォルトブランチから作ると、履歴が分かれて push が拒まれる
  const isOnOrigin = runGit(['ls-remote', 'origin', `refs/heads/${branchName}`]) !== ''
  const startBranchName = isOnOrigin ? branchName : defaultBranchName
  fetchOriginBranch(startBranchName)
  runGit([
    '-C',
    slotPath,
    'switch',
    // デフォルトブランチから作るときに追跡を付けると、作業ブランチの上流がデフォルトブランチになる
    isOnOrigin ? '--track' : '--no-track',
    '-c',
    branchName,
    `refs/remotes/origin/${startBranchName}`
  ])
}

/**
 * 取った worktree の依存のうち、入っていないか古いものを入れる。
 *
 * @param {{ slotPath: string, npmCliPath: string }} params
 *   slotPath: 取った worktree / npmCliPath: npm 本体のパス
 * @returns {void}
 * @throws {TechnicalError} git ls-files か npm ci が失敗したとき・npm ci を起動できないとき
 */
function installSlotDependencies({ slotPath, npmCliPath }) {
  installOutdatedDependencies(slotPath, {
    installStampFileName: INSTALL_STAMP_FILE_NAME,
    runNpmCi: (packageDirectory) => runNpmCi({ packageDirectory, npmCliPath }),
    onInstallStart: (relativePackageDirectory) =>
      console.error(`依存を入れます: ${join(slotPath, relativePackageDirectory)}`),
    onInstalled: (relativePackageDirectory, elapsedMs) =>
      console.error(
        `依存を入れました: ${relativePackageDirectory}（${Math.round(elapsedMs / 1000)}秒）`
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
  const { status, error } = spawnSync(
    process.execPath,
    [npmCliPath, 'ci', '--loglevel=notice'],
    // 子の標準出力も標準エラー（2）へ向ける。このスクリプトの標準出力はパスの1行だけにする
    { cwd: packageDirectory, stdio: ['ignore', 2, 2] }
  )
  if (error) throw new TechnicalError('npm ci を起動できません', { cause: error })
  return { exitCode: status }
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
 * ほかの生きたセッションが理由で、worktree が空かないかを調べる。このセッションは数えない。
 *
 * @param {string} slotPath 調べる worktree
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {string | undefined} 空かない理由（中に居る別のセッションがある）。無ければ undefined
 * @throws {TechnicalError} セッションの登録ファイルや会話ログから、作業中のフォルダを引けないとき
 * @throws {Error} 置き場や会話ログのファイルを読めなかったとき
 */
function findReasonFromOtherSessions(slotPath, { sessionProcessId, configDirectory }) {
  const slotRealPath = realpathSync(slotPath)
  const isUsed = readLiveSessions(configDirectory).some(
    ({ pid, workingDirectory }) =>
      pid !== sessionProcessId &&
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
 * worktree が指定のブランチに乗っているかを返す。
 *
 * @param {string} slotPath 調べる worktree
 * @param {string} branchName ブランチ名
 * @returns {boolean} 乗っていれば true。detached HEAD なら false
 * @throws {TechnicalError} git が失敗したとき
 */
function isSlotOnBranch(slotPath, branchName) {
  return readSlotBranchName(slotPath) === branchName
}

/**
 * worktree が乗っているブランチを引く。
 *
 * @param {string} slotPath 調べる worktree
 * @returns {string} ブランチ名。detached HEAD なら空文字
 * @throws {TechnicalError} git が失敗したとき
 */
function readSlotBranchName(slotPath) {
  return runGit(['-C', slotPath, 'branch', '--show-current'])
}

/**
 * 中の作業が終わっていないことが理由で、worktree が空かないかを調べる。
 * origin/<デフォルトブランチ> は、呼ぶ前に fetch しておく。
 *
 * @param {string} slotPath 調べる worktree
 * @param {ClaimContext} context 番号を確かめるのに使う値
 * @returns {string | undefined} 空かない理由（origin/<デフォルトブランチ> に無いコミットがあり、マージ済み PR の作業でない）。
 *   無ければ undefined
 * @throws {TechnicalError} git や gh が失敗して確かめられないとき（マージ済み PR のコミットが手元に無いときを含む）
 */
function findReasonFromUnfinishedWork(slotPath, { originUrl, defaultBranchName }) {
  const unmergedCommitCount = runGit([
    '-C',
    slotPath,
    'rev-list',
    '--count',
    'HEAD',
    '--not',
    `refs/remotes/origin/${defaultBranchName}`
  ])
  if (unmergedCommitCount === '0') return undefined
  // squash マージした作業は、コミットがデフォルトブランチに残らないので、PR で確かめる。detached HEAD は PR を引けない
  const slotBranchName = readSlotBranchName(slotPath)
  const isMergedWork =
    slotBranchName !== '' &&
    isCoveredByMergedPullRequest({ originUrl, defaultBranchName, branch: slotBranchName })
  return isMergedWork
    ? undefined
    : `origin/${defaultBranchName} に無いコミットがあり、PR がマージされていない`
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
    return readSlotBranchName(slotPath) || 'detached HEAD'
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
