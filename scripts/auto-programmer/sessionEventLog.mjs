// 責務: セッションのイベントの記録（config.sessionEventLogDir の JSONL）の形（ファイル名と見出しの行）を決め、記録を読んで
//   ダッシュボードが使う形にまとめる。
//
// 設計意図（WHY）:
// - 書く側（claudeSession.mjs）と読む側で記録の形が食い違うと、記録が黙って読めなくなる。ファイル名と見出しの行の形は、
//   書き方と読み方をこのファイルに並べて持つ。
// - 記録は消えずに溜まり、画面は数秒ごとに読み直す。毎回全部のファイルを読まないよう、ファイルごとの要約を、
//   更新時刻と大きさが変わるまで覚えておく。要約に持つのは段の区切りと使用制限の値だけで、イベントそのものは持たない。
// - 段の区切りの規則は sessionStage.mjs に任せる。端末の表示と画面で、段の名前と長さが食い違わないようにする。
// - 時刻を持つのは `assistant` と `user` のイベントだけである（`system`・`rate_limit_event`・`result` は持たない）。
//   セッションの始まりは見出しの行の時刻、無ければファイル名の時刻にする。
// - 記録は Auto Programmer を使う全部のリポジトリで共有する。1回とセッションは、Issue 番号ではなくセッション ID で結ぶ
//   （runTimeline.mjs）。

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

import { config } from './config.mjs'
import { createSessionStageTimeline, pickInvokedSkillName } from './sessionStage.mjs'

// セッションの始まりに書く見出しの行の type。stream-json のイベントの type と重ならない名前にする
const SESSION_START_EVENT_TYPE = 'auto_programmer_session_start'

// セッションが終わったときに書く終わりの行の type。打ち切り・中止・起動の失敗では claude が `result` を残さないので、
// 終わったかどうかはこの行で決める
const SESSION_END_EVENT_TYPE = 'auto_programmer_session_end'

// `<開始時刻（UTC。: と . を - にしたもの）>-<スラッシュコマンドの部分>-<セッション ID>.jsonl`（buildSessionEventLogFileName）
const EVENT_LOG_FILE_NAME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/

const MILLISECONDS_PER_SECOND = 1000
const MILLISECONDS_PER_MINUTE = 60 * MILLISECONDS_PER_SECOND

// 使用制限の値を探しにいく古さの上限。週の枠より古い値は、どの枠もリセットを過ぎている
const USAGE_LOOKBACK_MS = 7 * 24 * 60 * MILLISECONDS_PER_MINUTE

// rate_limit_info.unifiedWindows の枠と、画面に出す名前。並びは画面の並び
const USAGE_WINDOWS = [
  { windowKey: 'five_hour', label: '使用制限（5時間枠）', isResetTimeShown: true },
  { windowKey: 'seven_day', label: '使用制限（週）', isResetTimeShown: false }
]

/** @typedef {{ filePath: string, sessionId: string, slashCommandPart: string, startedAtMs: number, modifiedAtMs: number, byteSize: number }} SessionEventLogFile イベントの記録のファイル1つ。slashCommandPart はファイル名のスラッシュコマンドの部分（例 `auto-fix-ci-2033-46148690248`）、startedAtMs はファイル名の開始時刻 */

/** @typedef {{ issueNumber: number | null, issueTitle: string | null, slashCommand: string, startedAtMs: number }} SessionStartHeader 見出しの行の中身 */

/** @typedef {{ header: SessionStartHeader | null, skillInvocations: { skillName: string, atMs: number }[], lastActivityAtMs: number | null, isFinished: boolean, isWaitingForUsageLimit: boolean, usageLimitWaitStartedAtMs: number | null, finishedUsageLimitWaitsMs: number, latestRateLimitInfo: Record<string, any> | null }} SessionEventLogDigest ファイル1つの要約。usageLimitWaitStartedAtMs はいまの待ちを始めた時刻、finishedUsageLimitWaitsMs は終わった待ちの合計。待ちの始まりは `rate_limit_event` の直前の会話の時刻とみなす（`rate_limit_event` は時刻を持たない）。isFinished は終わりの行があるか、最後の `result` より後に `assistant`・`user` のイベントが無いこと。isWaitingForUsageLimit は `status` が `rejected` の最後の `rate_limit_event` より後に、`assistant`・`user` のイベントが無いこと */

/** @typedef {{ issueNumber: number | null, issueTitle: string | null, slashCommand: string, sessionStartedAtMs: number, sessionPausedMs: number, stageName: string, stageStartedAtMs: number, usageLimitWait: { waitStartedAtMs: number, resetsAtMs: number | null } | null }} RunningSession 動いているセッション1つ。sessionPausedMs は使用制限を待った時間の合計（打ち切りの時計は、この時間を数えない）。usageLimitWait は使用制限のリセットを待っている間だけ入る */

/** @type {Map<string, { modifiedAtMs: number, byteSize: number, digest: SessionEventLogDigest }>} */
const digestCache = new Map()

/**
 * スラッシュコマンドを、ファイル名に入れる部分にする。英数字以外の並びを `-` 1つにし、両端の `-` を落とす。
 *
 * @param {string} slashCommand スラッシュコマンド（引数を含む。例 `/auto-fix-ci 2033 46148690248`）
 * @returns {string} ファイル名の部分（例 `auto-fix-ci-2033-46148690248`）
 */
export function toSlashCommandFileNamePart(slashCommand) {
  return slashCommand.replaceAll(/[^A-Za-z0-9]+/g, '-').replaceAll(/^-|-$/g, '')
}

/**
 * セッション1つぶんのイベントを残すファイルの名前を作る。開始時刻・スラッシュコマンド・セッション ID の順に並べる。
 * 開始時刻を先頭に置くのは、名前の順に並べれば古い順になり、実行記録（runs.jsonl）の時刻から引けるため。
 * 時刻の `:` は Windows のファイル名に使えないので `-` に置き換える。
 *
 * @param {{ startedAt: Date, slashCommand: string, sessionId: string }} sessionIdentity セッションの開始時刻・実行するスラッシュコマンド（引数を含む）・`claude --session-id` に渡したセッション ID
 * @returns {string} ファイル名（例：`2026-11-28T01-35-37-123Z-auto-dev-2023-<セッション ID>.jsonl`）
 */
export function buildSessionEventLogFileName({ startedAt, slashCommand, sessionId }) {
  const sortableTimestamp = startedAt.toISOString().replaceAll(/[:.]/g, '-')
  return `${sortableTimestamp}-${toSlashCommandFileNamePart(slashCommand)}-${sessionId}.jsonl`
}

/**
 * 記録の1行目に書く、見出しの行を作る。まだ実行記録に載っていない動いているセッションが、どの Issue のものかを
 * ダッシュボードが知るために書く。
 *
 * @param {{ issueNumber: number, issueTitle?: string, slashCommand: string, startedAt: Date }} sessionIdentity 対象の Issue の番号とタイトル（省いてよい）・スラッシュコマンド・セッションの開始時刻
 * @returns {string} 改行で終わる JSON の1行
 */
export function buildSessionStartHeaderLine({ issueNumber, issueTitle, slashCommand, startedAt }) {
  const sessionStartHeader = {
    type: SESSION_START_EVENT_TYPE,
    issueNumber,
    issueTitle,
    slashCommand,
    startedAt: startedAt.toISOString()
  }
  return `${JSON.stringify(sessionStartHeader)}\n`
}

/**
 * 記録の最後に書く、終わりの行を作る。
 *
 * @param {Date} finishedAt セッションが終わった時刻
 * @returns {string} 改行で終わる JSON の1行
 */
export function buildSessionEndLine(finishedAt) {
  return `${JSON.stringify({ type: SESSION_END_EVENT_TYPE, finishedAt: finishedAt.toISOString() })}\n`
}

/**
 * イベントの記録のファイルを、名前の順（＝古い順）に並べる。名前の形が違うファイルは飛ばす。
 *
 * @returns {SessionEventLogFile[]} ファイルの一覧（置き場がまだ無ければ空）
 * @throws {Error} 置き場があるのに読めなかったとき
 */
export function listSessionEventLogFiles() {
  return readEventLogFileNames()
    .toSorted()
    .flatMap((fileName) => {
      const fileNameMatch = fileName.match(EVENT_LOG_FILE_NAME_PATTERN)
      if (!fileNameMatch) return []
      const [, datePart, hours, minutes, seconds, milliseconds, slashCommandPart, sessionId] =
        fileNameMatch
      const filePath = resolve(config.sessionEventLogDir, fileName)
      const fileStat = statIfExists(filePath)
      if (fileStat === null) return []
      return [
        {
          filePath,
          sessionId,
          slashCommandPart,
          startedAtMs: Date.parse(`${datePart}T${hours}:${minutes}:${seconds}.${milliseconds}Z`),
          modifiedAtMs: fileStat.mtimeMs,
          byteSize: fileStat.size
        }
      ]
    })
}

/**
 * 置き場のファイル名を読む。
 *
 * @returns {string[]} ファイル名（置き場がまだ無ければ空）
 * @throws {Error} 置き場があるのに読めなかったとき
 */
function readEventLogFileNames() {
  try {
    return readdirSync(config.sessionEventLogDir)
  } catch (error) {
    if (isFileNotFoundError(error)) return []
    throw error
  }
}

/**
 * ファイルの状態を読む。一覧を取ってから読むまでの間に消えたファイルは無かったことにする。
 *
 * @param {string} filePath ファイルの絶対パス
 * @returns {import('node:fs').Stats | null} ファイルの状態（消えていれば null）
 * @throws {Error} 消えた以外の理由で読めなかったとき
 */
function statIfExists(filePath) {
  try {
    return statSync(filePath)
  } catch (error) {
    if (isFileNotFoundError(error)) return null
    throw error
  }
}

/**
 * @param {unknown} error 投げられた値
 * @returns {boolean} ファイルが無いことを表すエラーなら true
 */
function isFileNotFoundError(error) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/**
 * ファイル1つの要約を返す。更新時刻と大きさが前に読んだときと同じなら、読み直さない。
 *
 * @param {SessionEventLogFile} logFile イベントの記録のファイル
 * @returns {SessionEventLogDigest} 要約
 * @throws {Error} ファイルを読めなかったとき
 */
export function readSessionEventLogDigest(logFile) {
  const cached = digestCache.get(logFile.filePath)
  if (cached?.modifiedAtMs === logFile.modifiedAtMs && cached.byteSize === logFile.byteSize) {
    return cached.digest
  }
  const fileText = readFileIfExists(logFile.filePath)
  // 一覧を取ってから読むまでの間に消えたファイルは、無かったことにする（覚えておかない）
  if (fileText === null) return digestSessionEvents([])
  const digest = digestSessionEvents(fileText.split('\n').flatMap(parseEventLine))
  digestCache.set(logFile.filePath, {
    modifiedAtMs: logFile.modifiedAtMs,
    byteSize: logFile.byteSize,
    digest
  })
  return digest
}

/**
 * @param {string} filePath ファイルの絶対パス
 * @returns {string | null} ファイルの中身（消えていれば null）
 * @throws {Error} 消えた以外の理由で読めなかったとき
 */
function readFileIfExists(filePath) {
  try {
    return readFileSync(filePath, 'utf8')
  } catch (error) {
    if (isFileNotFoundError(error)) return null
    throw error
  }
}

/**
 * 記録の1行を読む。書きかけの最後の行など、JSON のオブジェクトとして読めない行は飛ばす。
 *
 * @param {string} line 記録の1行
 * @returns {Record<string, any>[]} 読めたイベント1件だけの配列（読めなければ空）
 */
function parseEventLine(line) {
  if (line.trim() === '') return []
  try {
    const sessionEvent = JSON.parse(line)
    return isPlainObject(sessionEvent) ? [sessionEvent] : []
  } catch {
    return []
  }
}

/**
 * セッション1つぶんのイベントを、要約にまとめる。
 *
 * @param {Record<string, any>[]} sessionEvents 記録の全イベント（古い順）
 * @returns {SessionEventLogDigest} 要約
 */
function digestSessionEvents(sessionEvents) {
  /** @type {SessionEventLogDigest} */
  const digest = {
    header: null,
    skillInvocations: [],
    lastActivityAtMs: null,
    isFinished: false,
    isWaitingForUsageLimit: false,
    usageLimitWaitStartedAtMs: null,
    finishedUsageLimitWaitsMs: 0,
    latestRateLimitInfo: null
  }
  for (const sessionEvent of sessionEvents) {
    digest.header ??= readSessionStartHeader(sessionEvent)
    if (sessionEvent.type === 'result') digest.isFinished = true
    recordRateLimit(digest, sessionEvent)
    recordActivity(digest, sessionEvent)
  }
  if (sessionEvents.some(({ type }) => type === SESSION_END_EVENT_TYPE)) {
    digest.isFinished = true
    digest.isWaitingForUsageLimit = false
  }
  // 待ちの後に会話が来ないまま `rejected` でなくなった（`allowed` に戻った）なら、待ちは終わっていない扱いにしない
  if (!digest.isWaitingForUsageLimit) digest.usageLimitWaitStartedAtMs = null
  return digest
}

/**
 * `rate_limit_event` を要約に足す。最後の値を残し、`rejected` なら待ちを始める（待ちの途中なら始まりを変えない）。
 *
 * @param {SessionEventLogDigest} digest 書き足す先の要約
 * @param {Record<string, any>} sessionEvent イベント
 * @returns {void}
 */
function recordRateLimit(digest, sessionEvent) {
  if (sessionEvent.type !== 'rate_limit_event' || !isPlainObject(sessionEvent.rate_limit_info))
    return
  digest.latestRateLimitInfo = sessionEvent.rate_limit_info
  digest.isWaitingForUsageLimit = sessionEvent.rate_limit_info.status === 'rejected'
  if (!digest.isWaitingForUsageLimit) return
  digest.usageLimitWaitStartedAtMs ??= digest.lastActivityAtMs ?? digest.header?.startedAtMs ?? null
}

/**
 * `assistant`・`user` のイベントを要約に足す。時刻を進め、`result` や使用制限の待ちの後に会話が続いていれば
 * 終わっていない・待っていないことにし、起動された Skill を時刻つきで残す。
 *
 * @param {SessionEventLogDigest} digest 書き足す先の要約
 * @param {Record<string, any>} sessionEvent イベント
 * @returns {void}
 */
function recordActivity(digest, sessionEvent) {
  if (sessionEvent.type !== 'assistant' && sessionEvent.type !== 'user') return
  digest.isFinished = false
  digest.isWaitingForUsageLimit = false
  const atMs = Date.parse(String(sessionEvent.timestamp))
  if (Number.isNaN(atMs)) return
  if (digest.usageLimitWaitStartedAtMs !== null) {
    digest.finishedUsageLimitWaitsMs += Math.max(0, atMs - digest.usageLimitWaitStartedAtMs)
    digest.usageLimitWaitStartedAtMs = null
  }
  digest.lastActivityAtMs = atMs
  const skillName = pickInvokedSkillName(sessionEvent)
  if (skillName !== null) digest.skillInvocations.push({ skillName, atMs })
}

/**
 * 見出しの行を読む。
 *
 * @param {Record<string, any>} sessionEvent イベント
 * @returns {SessionStartHeader | null} 見出しの行なら中身（スラッシュコマンドか開始時刻が読めなければ null）。見出しの行でなければ null
 */
function readSessionStartHeader(sessionEvent) {
  if (sessionEvent.type !== SESSION_START_EVENT_TYPE) return null
  const startedAtMs = Date.parse(String(sessionEvent.startedAt))
  if (typeof sessionEvent.slashCommand !== 'string' || Number.isNaN(startedAtMs)) return null
  return {
    issueNumber: Number.isInteger(sessionEvent.issueNumber) ? sessionEvent.issueNumber : null,
    issueTitle: typeof sessionEvent.issueTitle === 'string' ? sessionEvent.issueTitle : null,
    slashCommand: sessionEvent.slashCommand,
    startedAtMs
  }
}

/**
 * @param {unknown} candidate 調べる値
 * @returns {candidate is Record<string, any>} 配列でないオブジェクトなら true
 */
function isPlainObject(candidate) {
  return candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)
}

/**
 * セッション1つの段の移り変わりを、要約から組み直す。
 *
 * @param {{ logFile: SessionEventLogFile, digest: SessionEventLogDigest, fallbackSlashCommand: string, endedAtMs: number }} params ファイル・その要約・見出しの行が無いときに最初の段を決めるスラッシュコマンド・最後の段を閉じる時刻（ミリ秒）
 * @returns {{ startedAtMs: number, currentStage: { stageName: string, startedAtMs: number }, stages: import('./sessionStage.mjs').SessionStage[] }} セッションの開始時刻・最後の段（閉じる前）・終わった段（古い順。最後の段は endedAtMs で閉じる）
 */
export function rebuildSessionStages({ logFile, digest, fallbackSlashCommand, endedAtMs }) {
  const startedAtMs = digest.header?.startedAtMs ?? logFile.startedAtMs
  const stageTimeline = createSessionStageTimeline({
    slashCommand: digest.header?.slashCommand ?? fallbackSlashCommand,
    startedAtMs
  })
  for (const { skillName, atMs } of digest.skillInvocations) {
    stageTimeline.recordInvokedSkillName(skillName, atMs)
  }
  const currentStage = stageTimeline.readCurrentStage()
  return { startedAtMs, currentStage, stages: stageTimeline.finish(endedAtMs) }
}

/**
 * 動いているセッションを、始まった順に並べる。動いているとは、終わっていない（終わりの行が無く、最後の `result` の後に
 * 会話が続くか `result` が無い）うえに、最後の追記から `sessionTimeoutMinutes` 分が経っていないことをいう。使用制限のリセットを
 * 待っているセッションは、待つ間イベントを出さないことがあるので、`usageLimitWaitMaxMinutes` 分だけ長く待つ。
 *
 * 見出しの行の無い記録は出さない。どの Issue のセッションかが分からないため。
 *
 * @param {{ logFiles: SessionEventLogFile[], nowMs: number }} params イベントの記録のファイル（listSessionEventLogFiles）・いまの時刻（ミリ秒）
 * @returns {RunningSession[]} 動いているセッション
 * @throws {Error} ファイルを読めなかったとき
 */
export function listRunningSessions({ logFiles, nowMs }) {
  const timeoutMs = config.sessionTimeoutMinutes * MILLISECONDS_PER_MINUTE
  const usageLimitWaitMaxMs = (config.usageLimitWaitMaxMinutes ?? 0) * MILLISECONDS_PER_MINUTE
  return logFiles
    .filter((logFile) => nowMs - logFile.modifiedAtMs <= timeoutMs + usageLimitWaitMaxMs)
    .flatMap((logFile) => {
      const digest = readSessionEventLogDigest(logFile)
      if (digest.isFinished || digest.header === null) return []
      const silenceLimitMs = digest.isWaitingForUsageLimit
        ? timeoutMs + usageLimitWaitMaxMs
        : timeoutMs
      if (nowMs - logFile.modifiedAtMs > silenceLimitMs) return []
      return [buildRunningSession({ logFile, digest, nowMs })]
    })
    .toSorted((left, right) => left.sessionStartedAtMs - right.sessionStartedAtMs)
}

/**
 * 動いているセッション1つを、画面に出す形にする。
 *
 * @param {{ logFile: SessionEventLogFile, digest: SessionEventLogDigest, nowMs: number }} params ファイル・その要約（見出しの行があるもの）・いまの時刻（ミリ秒）
 * @returns {RunningSession} 動いているセッション
 */
function buildRunningSession({ logFile, digest, nowMs }) {
  const header = /** @type {SessionStartHeader} */ (digest.header)
  const { currentStage } = rebuildSessionStages({
    logFile,
    digest,
    fallbackSlashCommand: header.slashCommand,
    endedAtMs: nowMs
  })
  const resetsAtSeconds = digest.latestRateLimitInfo?.resetsAt
  const waitStartedAtMs = digest.usageLimitWaitStartedAtMs
  return {
    issueNumber: header.issueNumber,
    issueTitle: header.issueTitle,
    slashCommand: header.slashCommand,
    sessionStartedAtMs: header.startedAtMs,
    sessionPausedMs:
      digest.finishedUsageLimitWaitsMs + (waitStartedAtMs === null ? 0 : nowMs - waitStartedAtMs),
    stageName: currentStage.stageName,
    stageStartedAtMs: currentStage.startedAtMs,
    usageLimitWait:
      waitStartedAtMs !== null
        ? {
            waitStartedAtMs,
            resetsAtMs: Number.isFinite(resetsAtSeconds)
              ? resetsAtSeconds * MILLISECONDS_PER_SECOND
              : null
          }
        : null
  }
}

/**
 * 最後に記録された `rate_limit_event` から、使用制限の枠ごとの使用率を読む。新しく更新されたファイルから順に探し、
 * `rate_limit_event` を含む最初のファイルの、最後の1件を使う。
 *
 * 使用率が無い枠と、リセットの時刻を過ぎた枠は出さない。Amazon Bedrock 経由の環境のように `rate_limit_event` が
 * 出ない・使用率を持たない環境では、空になる。
 *
 * @param {{ logFiles: SessionEventLogFile[], nowMs: number }} params イベントの記録のファイル（listSessionEventLogFiles）・いまの時刻（ミリ秒）
 * @returns {{ label: string, utilization: number, resetsAtMs: number | null }[]} 枠ごとの名前・使用率（0〜1）・画面に出すリセットの時刻（出さない枠は null）
 * @throws {Error} ファイルを読めなかったとき
 */
export function readLatestUsageWindows({ logFiles, nowMs }) {
  const rateLimitInfo = logFiles
    .filter((logFile) => nowMs - logFile.modifiedAtMs <= USAGE_LOOKBACK_MS)
    .toSorted((left, right) => right.modifiedAtMs - left.modifiedAtMs)
    .map((logFile) => readSessionEventLogDigest(logFile).latestRateLimitInfo)
    .find((latestRateLimitInfo) => latestRateLimitInfo !== null)
  const unifiedWindows = rateLimitInfo?.unifiedWindows
  if (!isPlainObject(unifiedWindows)) return []
  return USAGE_WINDOWS.flatMap(({ windowKey, label, isResetTimeShown }) => {
    const usageWindow = unifiedWindows[windowKey]
    if (!isPlainObject(usageWindow) || !Number.isFinite(usageWindow.utilization)) return []
    const resetsAtMs = Number.isFinite(usageWindow.resetsAt)
      ? usageWindow.resetsAt * MILLISECONDS_PER_SECOND
      : null
    if (resetsAtMs !== null && resetsAtMs <= nowMs) return []
    return [
      {
        label,
        utilization: usageWindow.utilization,
        resetsAtMs: isResetTimeShown ? resetsAtMs : null
      }
    ]
  })
}
