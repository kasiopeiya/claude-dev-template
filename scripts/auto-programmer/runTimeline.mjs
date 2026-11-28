// 責務: 実行記録の1行（1回）と、その回のセッションのイベントの記録から、帯に描く区間（段と、セッションの外の時間）を時刻順に組み立てる。
//
// 設計意図（WHY）:
// - 1回とセッションは、記録に残るセッション ID で結ぶ。イベントの記録は全部のリポジトリで共有するので、Issue 番号で引くと
//   別のリポジトリの同じ番号を拾う。CI を2回以上直した回は、記録の `ciFixSessionId` に最後の修正の ID しか残らないので、
//   前の修正はファイル名の `auto-fix-ci-<Issue 番号>-<run ID>` と、記録の `ciRuns` の run ID で引く（run ID は GitHub 全体で一意）。
// - 帯の全体は、記録の始め（sessionStartedAt）から終わり（finishedAt）までにする。一覧の所要時間と同じ長さに揃える。
//   セッションとセッションの間の空きも区間にする。記録の CI の run は時刻を持たないので、push するセッションの後の空きを
//   CI を待った時間とみなす。

import {
  readSessionEventLogDigest,
  rebuildSessionStages,
  toSlashCommandFileNamePart
} from './sessionEventLog.mjs'
import { sumStageDurations } from './sessionStage.mjs'

const CI_WAIT_SEGMENT_NAME = 'CI 待ち'
const OUTSIDE_SESSION_SEGMENT_NAME = 'セッションの外'

// これより短いセッションの外の時間は区間にしない。セッションの間の数秒の準備で、帯が細い線だらけになるのを防ぐ
const MIN_OUTSIDE_SESSION_MS = 1000

// 記録のセッション ID の項目と、そのセッションのスラッシュコマンド（見出しの行が無い古い記録で、最初の段を決める）
const SESSION_ID_FIELDS = [
  { fieldName: 'issueCheckSessionId', slashCommand: '/issue-check' },
  { fieldName: 'autoDevSessionId', slashCommand: '/auto-dev' },
  { fieldName: 'conflictResolutionSessionId', slashCommand: '/auto-resolve-conflict' },
  { fieldName: 'ciFixSessionId', slashCommand: '/auto-fix-ci' }
]

// 終わると CI が走るセッション。この後の空きを CI 待ちとみなす
const PUSHING_SLASH_COMMANDS = ['/auto-dev', '/auto-resolve-conflict', '/auto-fix-ci']

/** @typedef {{ segmentName: string, startedAtMs: number, finishedAtMs: number, isOutsideSession: boolean }} RunTimelineSegment 帯の区間1つ。isOutsideSession はセッションの外の時間（CI 待ちを含む） */

/** @typedef {{ segmentName: string, totalMs: number, isOutsideSession: boolean }} RunTimelineSegmentTotal 区間の名前ごとの合計時間 */

/** @typedef {{ segments: RunTimelineSegment[], segmentTotals: RunTimelineSegmentTotal[], totalMs: number, longestStage: RunTimelineSegmentTotal | null }} RunTimeline 1回ぶんのタイムライン。segments は長さが0より大きい区間（古い順）、segmentTotals は初めて出た順、longestStage はセッションの外の時間を除いた中でいちばん長い段 */

/**
 * 1回ぶんのタイムラインを組み立てる。
 *
 * @param {{ record: Record<string, any>, logFiles: import('./sessionEventLog.mjs').SessionEventLogFile[] }} params 実行記録の1行・イベントの記録のファイル（listSessionEventLogFiles）
 * @returns {RunTimeline | null} タイムライン。記録の sessionStartedAt・finishedAt を時刻として読めない、セッション ID が無い、その回のイベントの記録が1つも見つからない、または区間の長さの合計が0なら null
 * @throws {Error} イベントの記録を読めなかったとき
 */
export function summarizeRunTimeline({ record, logFiles }) {
  const segments = (buildRunTimelineSegments({ record, logFiles }) ?? []).filter(
    ({ startedAtMs, finishedAtMs }) => finishedAtMs > startedAtMs
  )
  const segmentTotals = sumStageDurations(
    segments.map(({ segmentName, startedAtMs, finishedAtMs }) => ({
      stageName: segmentName,
      startedAtMs,
      finishedAtMs
    }))
  ).map(({ stageName, totalMs }) => ({
    segmentName: stageName,
    totalMs,
    isOutsideSession: segments.some(
      (segment) => segment.segmentName === stageName && segment.isOutsideSession
    )
  }))
  const totalMs = segmentTotals.reduce((sumMs, segmentTotal) => sumMs + segmentTotal.totalMs, 0)
  if (totalMs === 0) return null
  const longestStage =
    segmentTotals
      .filter(({ isOutsideSession }) => !isOutsideSession)
      .toSorted((left, right) => right.totalMs - left.totalMs)[0] ?? null
  return { segments, segmentTotals, totalMs, longestStage }
}

/**
 * 1回ぶんの帯の区間を組み立てる。
 *
 * @param {{ record: Record<string, any>, logFiles: import('./sessionEventLog.mjs').SessionEventLogFile[] }} params 実行記録の1行・イベントの記録のファイル
 * @returns {RunTimelineSegment[] | null} 区間（古い順）。記録の sessionStartedAt・finishedAt を時刻として読めない、セッション ID が無い、またはその回のイベントの記録が1つも見つからなければ null
 * @throws {Error} イベントの記録を読めなかったとき
 */
function buildRunTimelineSegments({ record, logFiles }) {
  const runStartedAtMs = Date.parse(String(record.sessionStartedAt))
  const runFinishedAtMs = Date.parse(String(record.finishedAt))
  if (Number.isNaN(runStartedAtMs) || Number.isNaN(runFinishedAtMs)) return null
  const runSessions = findRunSessions({ record, logFiles })
  if (runSessions.length === 0) return null
  const hasCiRuns = Array.isArray(record.ciRuns) && record.ciRuns.length > 0
  /** @type {RunTimelineSegment[]} */
  const segments = []
  let cursorAtMs = runStartedAtMs
  let isAfterPushingSession = false
  for (const { startedAtMs, stages, slashCommand } of runSessions) {
    pushOutsideSessionSegment(segments, {
      startedAtMs: cursorAtMs,
      finishedAtMs: startedAtMs,
      isCiWait: isAfterPushingSession && hasCiRuns
    })
    segments.push(
      ...stages.map(({ stageName, startedAtMs: stageStartedAtMs, finishedAtMs }) => ({
        segmentName: stageName,
        startedAtMs: stageStartedAtMs,
        finishedAtMs,
        isOutsideSession: false
      }))
    )
    cursorAtMs = Math.max(cursorAtMs, stages.at(-1)?.finishedAtMs ?? startedAtMs)
    isAfterPushingSession ||= PUSHING_SLASH_COMMANDS.includes(slashCommand)
  }
  pushOutsideSessionSegment(segments, {
    startedAtMs: cursorAtMs,
    finishedAtMs: runFinishedAtMs,
    isCiWait: isAfterPushingSession && hasCiRuns
  })
  return segments
}

/**
 * セッションの外の時間を、短すぎなければ区間として足す。
 *
 * @param {RunTimelineSegment[]} segments 足す先
 * @param {{ startedAtMs: number, finishedAtMs: number, isCiWait: boolean }} params 始め・終わりの時刻（ミリ秒）と、CI を待った時間とみなすか
 * @returns {void}
 */
function pushOutsideSessionSegment(segments, { startedAtMs, finishedAtMs, isCiWait }) {
  if (finishedAtMs - startedAtMs < MIN_OUTSIDE_SESSION_MS) return
  segments.push({
    segmentName: isCiWait ? CI_WAIT_SEGMENT_NAME : OUTSIDE_SESSION_SEGMENT_NAME,
    startedAtMs,
    finishedAtMs,
    isOutsideSession: true
  })
}

/**
 * 1回ぶんのセッションを、イベントの記録から探して段を組み直し、始まった順に並べる。
 *
 * @param {{ record: Record<string, any>, logFiles: import('./sessionEventLog.mjs').SessionEventLogFile[] }} params 実行記録の1行・イベントの記録のファイル
 * @returns {{ startedAtMs: number, slashCommand: string, stages: import('./sessionStage.mjs').SessionStage[] }[]} セッションごとの開始時刻・スラッシュコマンド・段（見つからなければ空）
 * @throws {Error} イベントの記録を読めなかったとき
 */
function findRunSessions({ record, logFiles }) {
  const recordedSessions = SESSION_ID_FIELDS.filter(
    ({ fieldName }) => typeof record[fieldName] === 'string' && record[fieldName] !== ''
  ).map(({ fieldName, slashCommand }) => ({ sessionId: record[fieldName], slashCommand }))
  if (recordedSessions.length === 0) return []
  // claudeSession.mjs の runAutoFixCiSession が組むスラッシュコマンドの形
  const ciFixCommandParts = (Array.isArray(record.ciRuns) ? record.ciRuns : []).map((ciRun) =>
    toSlashCommandFileNamePart(`/auto-fix-ci ${record.issueNumber} ${ciRun?.runId}`)
  )
  return logFiles
    .flatMap((logFile) => {
      const matchedSession = recordedSessions.find(
        ({ sessionId }) => sessionId === logFile.sessionId
      )
      const slashCommand =
        matchedSession?.slashCommand ??
        (ciFixCommandParts.includes(logFile.slashCommandPart) ? '/auto-fix-ci' : null)
      if (slashCommand === null) return []
      const digest = readSessionEventLogDigest(logFile)
      const { startedAtMs, stages } = rebuildSessionStages({
        logFile,
        digest,
        fallbackSlashCommand: slashCommand,
        endedAtMs: digest.lastActivityAtMs ?? logFile.startedAtMs
      })
      return [{ startedAtMs, slashCommand, stages }]
    })
    .toSorted((left, right) => left.startedAtMs - right.startedAtMs)
}
