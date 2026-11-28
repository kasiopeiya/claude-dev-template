// 責務: AI 専用 clone の中で `claude` を起動し、Issue 1件ぶんの Skill を1つずつ無人セッションとして走らせ、終了状態が正常終了かを判定する。
//
// 設計意図（WHY）:
// - Issue ごと・Skill ごとにプロセスを作り直す。1つのセッションで何件も処理すると文脈が積もり、品質が
//   落ちる。監査と実装を分けるのは、実装セッションが差し替わった本文をクリーンな文脈で読むため。
// - 手順そのものは各 Skill の SKILL.md が持つ。ここが渡すのは Issue 番号だけで、
//   プロンプト文字列に手順を書かない（書くとドキュメントレビューの対象外になる）。
// - 時間で打ち切る。無人のセッションが固まると、止める手段は起動側にしか無い。
// - セッション中は経過時間をステータス行に出し続ける。claude は長いツール呼び出しの間、何分も文章を出さないことがあり、
//   無音のままだと、人間は固まったのか動いているのかを見分けられない（Issue #782）。TTY では上限までの
//   残りが一目で分かるよう、スピナーとプログレスバーで出す。
// - セッションの終わりに、終了状態と所要時間の行を出す。無いと、何分かかったかを時刻の引き算でしか知れない。
// - ステータス行とセッションの終わりに、いま何の段か（どの Skill を進めているか）と段ごとの時間を出す。全体の経過だけでは、
//   実装中なのか実装後のテスト中なのかを見分けられず、遅い回の原因を直せない（#2025）。段の区切りの規則は sessionStage.mjs が持つ。
// - 使用制限（プランのセッション上限・週次上限）に当たったら、リセットが待つ上限より近ければ、claude に同じプロセスの中で待たせる（#2026）。プロセスが
//   終わらなければ、会話も作業中のファイルもそのまま続く。待つ間は打ち切りの時計を止めるが、止める長さは待つ上限
//   （config.usageLimitWaitMaxMinutes。1回の待ちごとに数える）までにする。上限が無いと、待ちが明けたことを知らせるイベントが来なかったとき時計が
//   戻らず、固まったセッションを打ち切れなくなる。時計を止める合図は `rate_limit_event` の `status` が `rejected` になった
//   ときだけで、このイベントが出ない環境（Amazon Bedrock 経由など）では時計を止めない。
// - stream-json（イベントを1行1件の JSON で流す出力形式）で起動し、イベントをセッションごとのファイルに残す。
//   遅い理由や使用制限の状態は、イベントの中にしか無い（#2023）。CLI の JSON 出力形式は黙って変わりうるので、
//   その形式への依存を小さく保つ手立ては sessionEventRelay.mjs が持つ。
// - セッション ID はこちらで決めて `--session-id` で渡す。最初のイベントを待たずに、記録のファイル名が決まる。
//   その ID を終了状態と一緒に返す。止まった Issue の続きを、人間が `claude --resume` で開けるようにするため（#2027）。

import { appendFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'

import { TechnicalError } from '../lib/errors.mjs'
import { config } from './config.mjs'
import {
  buildSessionEndLine,
  buildSessionEventLogFileName,
  buildSessionStartHeaderLine
} from './sessionEventLog.mjs'
import { createSessionEventRelay } from './sessionEventRelay.mjs'
import { buildSessionModelArgs } from './sessionModel.mjs'
import { createSessionStageTimeline, sumStageDurations } from './sessionStage.mjs'
import { runStreamingAsync } from './shell.mjs'
import { createThrottledStatusLine, showInfo, showSuccess, showWarning } from './ui.mjs'
import {
  buildSessionProgressAppendText,
  buildSessionProgressText,
  buildStageDurationsText,
  buildUsageLimitWaitText,
  formatElapsedTime,
  formatErrorMessage,
  pickSpinnerFrame
} from './uiFormat.mjs'
import {
  UNATTENDED_SESSION_ENV_NAME,
  UNATTENDED_SESSION_ENV_VALUE
} from './unattendedSessionEnv.mjs'

const MILLISECONDS_PER_MINUTE = 60 * 1000

// 非TTY で経過時間を追記する間隔。1秒ごとの経過表示をそのまま追記すると、1セッションで数千行に膨らむ
const ELAPSED_TIME_APPEND_INTERVAL_MS = 5 * MILLISECONDS_PER_MINUTE

const MILLISECONDS_PER_SECOND = 1000

// 使用制限の状態を伝えるイベントの type と、上限に当たって待っていることを表す status。rejected 以外（allowed_warning など、
// 上限が近いという知らせ）では、セッションは動いている
const RATE_LIMIT_EVENT_TYPE = 'rate_limit_event'
const RATE_LIMIT_REJECTED_STATUS = 'rejected'

/** @typedef {{ exitCode: number, signal: string | null, sessionId: string }} FinishedSession 終えた claude セッションの終了状態（打ち切られたときは signal が入る）と、`--session-id` に渡したセッション ID */

/**
 * `/issue-check #<Issue番号>` を無人セッションとして実行する。判定を Issue へ書き戻す手順は Skill が持ち、
 * 終了コード 0 は書き戻しが済んだことを保証しない。
 *
 * @param {{ issueNumber: number, issueTitle?: string, workspaceDir: string, abortSignal: AbortSignal }} params 監査させる Issue の番号・タイトル（イベントの記録の見出しの行に残す。省いてよい）・セッションを動かす AI 専用 clone・中止の合図（runUnattendedSession を参照）
 * @returns {Promise<FinishedSession>} 終えたセッションの終了状態と ID
 * @throws {Error} claude を起動できなかったとき
 */
export function runIssueCheckSession({ issueNumber, issueTitle, workspaceDir, abortSignal }) {
  // `#` を付ける。素の数字は /issue-check が件数として読む
  return runUnattendedSession({
    slashCommand: `/issue-check #${issueNumber}`,
    issueNumber,
    issueTitle,
    workspaceDir,
    abortSignal
  })
}

/**
 * `/auto-dev <Issue番号>` を無人セッションとして実行する。
 *
 * @param {{ issueNumber: number, issueTitle?: string, workspaceDir: string, abortSignal: AbortSignal }} params 実装させる Issue の番号・タイトル（イベントの記録の見出しの行に残す。省いてよい）・セッションを動かす AI 専用 clone・中止の合図（runUnattendedSession を参照）
 * @returns {Promise<FinishedSession>} 終えたセッションの終了状態と ID
 * @throws {Error} claude を起動できなかったとき
 */
export function runAutoDevSession({ issueNumber, issueTitle, workspaceDir, abortSignal }) {
  return runUnattendedSession({
    slashCommand: `/auto-dev ${issueNumber}`,
    issueNumber,
    issueTitle,
    workspaceDir,
    abortSignal
  })
}

/**
 * `/auto-fix-ci <Issue番号> <run ID>` を無人セッションとして実行する。
 *
 * @param {{ issueNumber: number, issueTitle?: string, runId: number, workspaceDir: string, abortSignal: AbortSignal }} params 直させる Issue の番号とタイトル（イベントの記録の見出しの行に残す。省いてよい）、落ちた CI の run ID（番号と run ID はどちらも数値なので、取り違えないよう名前で渡す）、セッションを動かす AI 専用 clone、中止の合図（runUnattendedSession を参照）
 * @returns {Promise<FinishedSession>} 終えたセッションの終了状態と ID
 * @throws {Error} claude を起動できなかったとき
 */
export function runAutoFixCiSession({ issueNumber, issueTitle, runId, workspaceDir, abortSignal }) {
  return runUnattendedSession({
    slashCommand: `/auto-fix-ci ${issueNumber} ${runId}`,
    issueNumber,
    issueTitle,
    workspaceDir,
    abortSignal
  })
}

/**
 * `/auto-resolve-conflict <Issue番号>` を無人セッションとして実行する。clone は、衝突した PR のブランチへ切り替えてから渡す。
 *
 * @param {{ issueNumber: number, issueTitle?: string, workspaceDir: string, abortSignal: AbortSignal }} params 衝突した PR の Issue の番号・タイトル（イベントの記録の見出しの行に残す。省いてよい）・セッションを動かす AI 専用 clone・中止の合図（runUnattendedSession を参照）
 * @returns {Promise<FinishedSession>} 終えたセッションの終了状態と ID
 * @throws {Error} claude を起動できなかったとき
 */
export function runAutoResolveConflictSession({
  issueNumber,
  issueTitle,
  workspaceDir,
  abortSignal
}) {
  return runUnattendedSession({
    slashCommand: `/auto-resolve-conflict ${issueNumber}`,
    issueNumber,
    issueTitle,
    workspaceDir,
    abortSignal
  })
}

/**
 * イベントの記録の置き場の設定が、絶対パスであることを確かめる。config.mjs はテンプレート同期の対象外で、
 * 同期した利用先では欠けうる。欠けたまま動かすと、Issue を拾ってカードを動かした後のセッションの起動で落ちるので、
 * Issue を拾う前に止める。
 *
 * @param {unknown} sessionEventLogDir config.mjs の `sessionEventLogDir`
 * @returns {void}
 * @throws {TechnicalError} 欠けている・文字列でない・絶対パスでないとき
 */
export function validateSessionEventLogDir(sessionEventLogDir) {
  if (typeof sessionEventLogDir === 'string' && isAbsolute(sessionEventLogDir)) return
  throw new TechnicalError(
    `scripts/auto-programmer/config.mjs の sessionEventLogDir を絶対パスで指定してください（いまの値: ${String(sessionEventLogDir)}）。テンプレートの config.mjs と同じく resolve(autoProgrammerHomeDir, 'session-events') を足せば、既定の置き場になります`
  )
}

/**
 * claude プロセスが正常終了したか。
 *
 * @param {{ exitCode: number, signal: string | null }} status 終了状態
 * @returns {boolean} 終了コード 0 で、シグナルで止められていなければ true
 */
export function hasSessionSucceeded({ exitCode, signal }) {
  return exitCode === 0 && signal === null
}

/**
 * スラッシュコマンド1つを無人セッションとして実行する。
 *
 * @param {{ slashCommand: string, issueNumber: number, issueTitle?: string, workspaceDir: string, abortSignal: AbortSignal }} params 実行するスラッシュコマンド（引数を含む）・対象の Issue の番号とタイトル（イベントの記録の見出しの行に残す。タイトルは省いてよい）・セッションを動かす AI 専用 clone・中止の合図（中止されると reason のシグナルを claude へ子孫ごと送る）
 * @returns {Promise<FinishedSession>} 終えたセッションの終了状態と ID
 * @throws {Error} claude を起動できなかったとき
 */
async function runUnattendedSession({
  slashCommand,
  issueNumber,
  issueTitle,
  workspaceDir,
  abortSignal
}) {
  showInfo(`▶ ${slashCommand} を実行`)
  const timeoutMs = config.sessionTimeoutMinutes * MILLISECONDS_PER_MINUTE
  const startedAtMs = Date.now()
  const sessionId = randomUUID()
  const stageTimeline = createSessionStageTimeline({ slashCommand, startedAtMs })
  // 待たせるか（環境変数）と時計を止めるかを、同じ1つの値で決める。片方だけ効くと、待つ間に打ち切られる
  const usageLimitWaitMaxMs = readUsageLimitWaitMaxMs()
  const usageLimitClockPause = createUsageLimitClockPause({ maxWaitMs: usageLimitWaitMaxMs })
  const eventLogFilePath = prepareSessionEventLogFile({
    startedAt: new Date(startedAtMs),
    slashCommand,
    sessionId,
    issueNumber,
    issueTitle
  })
  const sessionEventRelay = createSessionEventRelay({
    eventLogFilePath,
    onSessionEvent: createSessionEventRecorder({ stageTimeline, usageLimitClockPause })
  })
  const exitStatus = await runMarkingSessionEnd(eventLogFilePath, async () => {
    const claudeExitStatus = await runStreamingAsync(
      'claude',
      buildClaudeSessionArgs({ slashCommand, sessionId }),
      {
        cwd: workspaceDir,
        extraEnv: buildUnattendedSessionEnv(usageLimitWaitMaxMs),
        timeoutMs,
        readPausedMs: () => usageLimitClockPause.readPausedMs(Date.now()),
        abortSignal,
        onTick: createSessionProgressReporter({ stageTimeline, usageLimitClockPause, timeoutMs }),
        onOutput: sessionEventRelay.onOutput
      }
    )
    // runStreamingAsync は出力を読み切ってから返るので、改行で終わらない最後の行はここで処理する
    sessionEventRelay.flush()
    return claudeExitStatus
  })
  const finishedAtMs = Date.now()
  showSessionOutcome(slashCommand, exitStatus, finishedAtMs - startedAtMs)
  showStageDurations({ stageTimeline, usageLimitClockPause, finishedAtMs })
  return { ...exitStatus, sessionId }
}

/**
 * 無人セッションの claude に足す環境変数を組み立てる。
 *
 * 無人の印は、中で動く hook と Skill が無人だと見分けるため（読み手と理由は unattendedSessionEnv.mjs）。
 * 使用制限のリセットを待たせる2つの変数は、両方そろえて渡すか、どちらも渡さない。待つ上限が無いまま待たせると、
 * 週次上限のリセットまで何日も待ち続ける。
 *
 * @param {number | null} usageLimitWaitMaxMs 使用制限のリセットを待つ上限（ミリ秒。readUsageLimitWaitMaxMs。null なら待たせない）
 * @returns {Record<string, string>} 親の環境変数に足す環境変数（値はすべて文字列）
 */
function buildUnattendedSessionEnv(usageLimitWaitMaxMs) {
  const unattendedSessionEnv = { [UNATTENDED_SESSION_ENV_NAME]: UNATTENDED_SESSION_ENV_VALUE }
  if (usageLimitWaitMaxMs === null) return unattendedSessionEnv
  return {
    ...unattendedSessionEnv,
    CLAUDE_CODE_RETRY_WATCHDOG: '1',
    CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS: String(usageLimitWaitMaxMs)
  }
}

/**
 * 使用制限のリセットを待つ上限の設定が、有限の正の数であることを確かめる。キーが無いのは、待たせない指定として受け付ける
 * （config.mjs はテンプレート同期の対象外で、同期した利用先では欠けうる）。書き間違いのまま動かすと、使用制限に当たった
 * セッションが待たずに失敗し、原因が設定にあることがどこにも出ないので、Issue を拾う前に止める。
 *
 * @param {unknown} usageLimitWaitMaxMinutes config.mjs の `usageLimitWaitMaxMinutes`
 * @returns {void}
 * @throws {TechnicalError} 欠けておらず、有限の正の数でないとき
 */
export function validateUsageLimitWaitMaxMinutes(usageLimitWaitMaxMinutes) {
  if (usageLimitWaitMaxMinutes === undefined) return
  if (Number.isFinite(usageLimitWaitMaxMinutes) && usageLimitWaitMaxMinutes > 0) return
  throw new TechnicalError(
    `scripts/auto-programmer/config.mjs の usageLimitWaitMaxMinutes は正の数（分）で指定してください（いまの値: ${String(usageLimitWaitMaxMinutes)}）。待たせないなら、キーごと消してください`
  )
}

/**
 * 使用制限のリセットを待つ上限を、config.mjs から読む（値は validateUsageLimitWaitMaxMinutes で確かめてある）。
 *
 * @returns {number | null} 待つ上限（ミリ秒）。キーが無い config.mjs なら null で、待たせない
 */
function readUsageLimitWaitMaxMs() {
  const { usageLimitWaitMaxMinutes } = config
  if (usageLimitWaitMaxMinutes === undefined) return null
  return usageLimitWaitMaxMinutes * MILLISECONDS_PER_MINUTE
}

/**
 * claude が使用制限のリセットを待っていると告げるイベントか。
 *
 * @param {Record<string, unknown>} sessionEvent イベント
 * @returns {boolean} `rate_limit_event` で、`rate_limit_info.status` が `rejected` なら true（ほかの種類のイベントは false）
 */
function isUsageLimitRejectedEvent(sessionEvent) {
  return readRateLimitInfo(sessionEvent)?.status === RATE_LIMIT_REJECTED_STATUS
}

/**
 * 止めた打ち切りの時計を戻す時刻を決める。リセットの時刻と、止めてから待つ上限が経つ時刻のうち、早いほうを取る。
 * 次のときは止めた時刻を返し、時計をすぐ戻す。リセットが待つ上限より先のとき（claude は待たずに失敗する）と、
 * リセットの時刻が止めた時刻より前のとき（手元の時計が進んでいる・古い値が届いた）である。
 *
 * @param {{ resetsAtMs: number | null, pausedAtMs: number, maxWaitMs: number }} params 時計を止めた `rejected` の `rate_limit_event` が告げるリセットの時刻（readResetsAtMs。無ければ null）・止めた時刻・待つ上限（時刻と時間はどれもミリ秒）
 * @returns {number} 時計を戻す時刻（ミリ秒）。リセットの時刻が無ければ「止めた時刻＋待つ上限」
 */
function decideUsageLimitClockResumeAtMs({ resetsAtMs, pausedAtMs, maxWaitMs }) {
  const maxWaitEndsAtMs = pausedAtMs + maxWaitMs
  if (resetsAtMs === null) return maxWaitEndsAtMs
  if (resetsAtMs > maxWaitEndsAtMs) return pausedAtMs
  return Math.max(pausedAtMs, resetsAtMs)
}

/**
 * イベントから `rate_limit_info` を取り出す。
 *
 * @param {Record<string, unknown>} sessionEvent イベント
 * @returns {{ status?: unknown, resetsAt?: unknown } | null} `rate_limit_event` の `rate_limit_info`（無い・オブジェクトでなければ null）
 */
function readRateLimitInfo(sessionEvent) {
  if (sessionEvent.type !== RATE_LIMIT_EVENT_TYPE) return null
  const rateLimitInfo = sessionEvent.rate_limit_info
  return rateLimitInfo !== null && typeof rateLimitInfo === 'object' ? rateLimitInfo : null
}

/**
 * `rate_limit_event` から、使用制限がリセットされる時刻を取り出す。
 *
 * @param {Record<string, unknown>} rateLimitEvent `rate_limit_event`
 * @returns {number | null} リセットの時刻（ミリ秒。イベントの `resetsAt` は UNIX 秒）。無ければ null
 */
function readResetsAtMs(rateLimitEvent) {
  const resetsAtUnixSeconds = readRateLimitInfo(rateLimitEvent)?.resetsAt
  return Number.isFinite(resetsAtUnixSeconds) ? resetsAtUnixSeconds * MILLISECONDS_PER_SECOND : null
}

/**
 * 使用制限のリセットを待つ間、打ち切りの時計を止めた時間を数える入れ物を作る。
 *
 * `rejected` の `rate_limit_event` で止め、`rejected` 以外の `rate_limit_event` が来たとき・時計を戻す時刻
 * （decideUsageLimitClockResumeAtMs）が来たときのうち早いほうで戻す。止めている間に `rejected` がまた届いたら、
 * 止めた時刻はそのままで戻す時刻だけを決め直す。戻す時刻は、そのイベントが届いた時刻より前にしない。
 * 届いた時点では待っていたので、それより前に戻すと、数え終えた止めた時間が後から減る。
 *
 * @param {{ maxWaitMs: number | null }} params 待つ上限（ミリ秒。null なら時計を止めない）
 * @returns {{ recordSessionEvent: (sessionEvent: Record<string, unknown>, atMs: number) => void, readPausedMs: (atMs: number) => number, readWaitState: (atMs: number) => { pausedAtMs: number, resetsAtMs: number | null } | null }} イベントを受けて時計を止め・戻す関数・止めた時間の合計（ミリ秒）を返す関数・待っている間なら止めた時刻とリセットの時刻を返す関数（待っていなければ null）
 */
function createUsageLimitClockPause({ maxWaitMs }) {
  let finishedPausesMs = 0
  /** @type {{ pausedAtMs: number, resumeAtMs: number, resetsAtMs: number | null } | null} */
  let currentPause = null

  const endPause = (endedAtMs) => {
    finishedPausesMs += Math.max(0, endedAtMs - currentPause.pausedAtMs)
    currentPause = null
  }
  const endPauseIfDue = (atMs) => {
    if (currentPause !== null && atMs >= currentPause.resumeAtMs) endPause(currentPause.resumeAtMs)
  }

  return {
    recordSessionEvent: (sessionEvent, atMs) => {
      if (sessionEvent.type !== RATE_LIMIT_EVENT_TYPE) return
      endPauseIfDue(atMs)
      if (!isUsageLimitRejectedEvent(sessionEvent)) {
        if (currentPause !== null) endPause(atMs)
        return
      }
      if (maxWaitMs === null) return
      const pausedAtMs = currentPause?.pausedAtMs ?? atMs
      const resetsAtMs = readResetsAtMs(sessionEvent)
      const resumeAtMs = decideUsageLimitClockResumeAtMs({ resetsAtMs, pausedAtMs, maxWaitMs })
      currentPause = { pausedAtMs, resumeAtMs: Math.max(atMs, resumeAtMs), resetsAtMs }
    },
    readPausedMs: (atMs) => {
      endPauseIfDue(atMs)
      return finishedPausesMs + (currentPause === null ? 0 : atMs - currentPause.pausedAtMs)
    },
    readWaitState: (atMs) => {
      endPauseIfDue(atMs)
      return currentPause === null
        ? null
        : { pausedAtMs: currentPause.pausedAtMs, resetsAtMs: currentPause.resetsAtMs }
    }
  }
}

/**
 * セッション中に1秒ごとに呼ばれ、いまの段とその段の経過・セッション全体の経過をステータス行に出す関数を作る。
 * 使用制限のリセットを待っている間は、段の名前の代わりに待ちとリセットの時刻を出す。全体の経過は、時計を止めた時間を除いて
 * 上限と比べる。
 *
 * @param {{ stageTimeline: { readCurrentStage: () => { stageName: string, startedAtMs: number } }, usageLimitClockPause: { readPausedMs: (atMs: number) => number, readWaitState: (atMs: number) => { pausedAtMs: number, resetsAtMs: number | null } | null }, timeoutMs: number }} params 段の移り変わりの記録（sessionStage.mjs の createSessionStageTimeline）・時計を止めた時間の記録（createUsageLimitClockPause）・打ち切るまでの上限（ミリ秒）
 * @returns {(sessionElapsedMs: number) => void} 止めた時間を含むセッション全体の経過（ミリ秒）を受け取って表示する関数
 */
function createSessionProgressReporter({ stageTimeline, usageLimitClockPause, timeoutMs }) {
  const showSessionProgress = createThrottledStatusLine({
    minAppendIntervalMs: ELAPSED_TIME_APPEND_INTERVAL_MS
  })
  return (sessionElapsedMs) => {
    const nowMs = Date.now()
    const waitState = usageLimitClockPause.readWaitState(nowMs)
    const currentStage = stageTimeline.readCurrentStage()
    const stageName =
      waitState === null
        ? currentStage.stageName
        : buildUsageLimitWaitText(
            waitState.resetsAtMs === null ? null : new Date(waitState.resetsAtMs)
          )
    const stageElapsedMs = nowMs - (waitState?.pausedAtMs ?? currentStage.startedAtMs)
    const timeoutClockElapsedMs = sessionElapsedMs - usageLimitClockPause.readPausedMs(nowMs)
    showSessionProgress(
      buildSessionProgressAppendText({
        stageName,
        stageElapsedMs,
        elapsedMs: timeoutClockElapsedMs,
        limitMs: timeoutMs
      }),
      {
        liveMessage: buildSessionProgressText({
          stageName,
          stageElapsedMs,
          elapsedMs: timeoutClockElapsedMs,
          limitMs: timeoutMs
        }),
        symbol: pickSpinnerFrame(sessionElapsedMs)
      }
    )
  }
}

/**
 * セッションの終わりに、段ごとの合計時間を1行で出す。使用制限のリセットを待った時間は、待っていた段の時間に入るので、
 * 待った合計を添える。添えないと、遅かったのが作業か待ちかを見分けられない。
 *
 * @param {{ stageTimeline: { finish: (atMs: number) => import('./sessionStage.mjs').SessionStage[] }, usageLimitClockPause: { readPausedMs: (atMs: number) => number }, finishedAtMs: number }} params 段の移り変わりの記録（sessionStage.mjs の createSessionStageTimeline。ここで閉じる）・時計を止めた時間の記録（createUsageLimitClockPause）・セッションが終わった時刻（ミリ秒）
 * @returns {void}
 */
function showStageDurations({ stageTimeline, usageLimitClockPause, finishedAtMs }) {
  showInfo(
    buildStageDurationsText({
      stageDurations: sumStageDurations(stageTimeline.finish(finishedAtMs)),
      usageLimitWaitMs: usageLimitClockPause.readPausedMs(finishedAtMs)
    })
  )
}

/**
 * 無人セッションの claude に渡す引数を組み立てる。
 *
 * @param {{ slashCommand: string, sessionId: string }} params 実行するスラッシュコマンド（引数を含む）・`--session-id` に渡すセッション ID
 * @returns {string[]} claude の引数
 */
function buildClaudeSessionArgs({ slashCommand, sessionId }) {
  // 権限確認を飛ばして起動する。無人セッションには権限プロンプトへ答える人間がおらず、
  // `--allowedTools` での列挙は漏れたところで空転するため（README.md「使う前に済ませておくこと」）。
  // この形は .claude/hooks/forbiddenCommandMatcher.mjs が「ゲートの迂回」として禁じているが、
  // それは Bash ツールへ渡すコマンドへの禁止であり、ローカルのファイルへの影響は AI 専用 clone の中に閉じる。
  // clone の中でも .claude/hooks/ のガードは効き続け、このツール自体の起動も AI には禁じている。
  // 無人セッションは完了通知で進むので、予約系のツールは要らない。ScheduleWakeup・CronCreate は
  // 「あとで自分に指示を送り直す」ツールで、使われると Skill が同じ作業を繰り返し、打ち切りまで
  // 止まらない（#1119・#1497：/issue-check #1497 が約11分おきに6回走った）。Skill 本文に「使うな」と
  // 書く方法は書き漏らしで再発するので、起動時にツールを外す。deny は権限確認を飛ばすモードでも効く。
  return [
    '-p',
    slashCommand,
    '--dangerously-skip-permissions',
    '--disallowedTools',
    'ScheduleWakeup',
    'CronCreate',
    '--session-id',
    sessionId,
    '--output-format',
    'stream-json',
    // -p で stream-json を使うには --verbose が要る
    '--verbose',
    ...buildSessionModelArgs(config)
  ]
}

/**
 * セッション1つぶんのイベントを残すファイルを作り、パスを返す。置き場のディレクトリを作り、最初の行に見出しの行
 * （sessionEventLog.mjs の buildSessionStartHeaderLine）を書く。
 * ディレクトリは起動前に作る。出力の中継中に作れず例外になると、捕まえる場所が無く、このツールごと落ちて claude だけが残る。
 *
 * @param {{ startedAt: Date, slashCommand: string, sessionId: string, issueNumber: number, issueTitle?: string }} sessionIdentity セッションの開始時刻・実行するスラッシュコマンド・セッション ID・対象の Issue の番号とタイトル（省いてよい）
 * @returns {string} イベントを追記するファイルの絶対パス
 * @throws {Error} ディレクトリを作れなかったとき
 */
function prepareSessionEventLogFile({
  startedAt,
  slashCommand,
  sessionId,
  issueNumber,
  issueTitle
}) {
  mkdirSync(config.sessionEventLogDir, { recursive: true })
  const eventLogFilePath = resolve(
    config.sessionEventLogDir,
    buildSessionEventLogFileName({ startedAt, slashCommand, sessionId })
  )
  appendSessionEventLogLine(
    eventLogFilePath,
    buildSessionStartHeaderLine({ issueNumber, issueTitle, slashCommand, startedAt })
  )
  return eventLogFilePath
}

/**
 * 受け取ったイベントを、段の区切りと使用制限の時計の両方へ、同じ受け取り時刻で渡す関数を作る。
 *
 * @param {{ stageTimeline: ReturnType<typeof createSessionStageTimeline>, usageLimitClockPause: ReturnType<typeof createUsageLimitClockPause> }} params 段の区切り・使用制限の時計
 * @returns {(sessionEvent: Record<string, any>) => void} イベントを受ける関数
 */
function createSessionEventRecorder({ stageTimeline, usageLimitClockPause }) {
  return (sessionEvent) => {
    const receivedAtMs = Date.now()
    stageTimeline.recordSessionEvent(sessionEvent, receivedAtMs)
    usageLimitClockPause.recordSessionEvent(sessionEvent, receivedAtMs)
  }
}

/**
 * セッションを動かし、終わり方によらず、イベントの記録の最後に終わりの行を書く。
 * 打ち切り・中止・起動の失敗では、claude が終わりのイベント（`result`）を残さない。終わったことを知っているこちらが書き、
 * ダッシュボードが終わったセッションを動いていると見誤らないようにする。
 *
 * @template T
 * @param {string} eventLogFilePath イベントを追記するファイルの絶対パス
 * @param {() => Promise<T>} runSession セッションを動かす関数
 * @returns {Promise<T>} runSession の結果
 */
async function runMarkingSessionEnd(eventLogFilePath, runSession) {
  try {
    return await runSession()
  } finally {
    appendSessionEventLogLine(eventLogFilePath, buildSessionEndLine(new Date()))
  }
}

/**
 * イベントの記録に、Auto Programmer が書く行（見出しの行・終わりの行）を足す。書けなければ警告を出して続ける。
 * 記録は診断のためのもので、書けないことで Issue の処理を止めない（sessionEventRelay.mjs と同じ扱い）。
 *
 * @param {string} eventLogFilePath イベントを追記するファイルの絶対パス
 * @param {string} line 足す行（改行で終わる）
 * @returns {void}
 */
function appendSessionEventLogLine(eventLogFilePath, line) {
  try {
    appendFileSync(eventLogFilePath, line)
  } catch (error) {
    showWarning(
      `イベントの記録に書けませんでした（${eventLogFilePath}）: ${formatErrorMessage(error)}`
    )
  }
}

/**
 * セッション1つの終わりを、終了状態と所要時間の1行で示す。
 *
 * @param {string} slashCommand 実行したスラッシュコマンド
 * @param {{ exitCode: number, signal: string | null }} status claude プロセスの終了状態
 * @param {number} elapsedMs 所要時間（ミリ秒）
 * @returns {void}
 */
function showSessionOutcome(slashCommand, { exitCode, signal }, elapsedMs) {
  const elapsedTime = formatElapsedTime(elapsedMs)
  if (exitCode === 0 && signal === null) {
    showSuccess(`${slashCommand}  ${elapsedTime}`)
    return
  }
  const exitStatusText = signal === null ? `終了コード ${exitCode}` : `シグナル ${signal} で停止`
  showWarning(`${slashCommand}  ${exitStatusText}  ${elapsedTime}`)
}
