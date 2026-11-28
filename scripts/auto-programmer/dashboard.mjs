// 責務: 実行記録（config.runLogPath）とセッションのイベントの記録（config.sessionEventLogDir）を読み、ブラウザで開く
//   読むだけの画面（いまの状況・過去の回・1回のタイムライン）として返す HTTP サーバーを担う。
//
// 設計意図（WHY）:
// - 記録は Issue 1件につき1行の JSON で、端末では項目が多すぎて読めない。どの Issue がどう終わったかを、一覧で見られるようにする。
// - 並べて動かしたプロセスが何をしているかと、1回がどの段に時間を使ったかは、イベントの記録にしか無い。読み方は
//   sessionEventLog.mjs と runTimeline.mjs が持ち、ここは HTML を組むだけにする。
// - 画面の形・文言・色は、人間が合意した見本（Issue #2028 のコメント）に合わせる。
// - 結果の分類は decideRunOutcome をそのまま使う。別に判定すると、端末の締め・読み上げと画面で結果が食い違う（Issue #780）。
// - HTML はサーバーで組み立て、記録の文字列はすべてエスケープしてから埋める。記録を JSON のまま <script> に埋めると、
//   タイトルに `</script>` が入った回でタグが閉じて、記録の文字列がスクリプトとして働く。
// - 開いている画面と絞り込みは URL のクエリに持たせる。読み直しても、人間が選んだ画面のまま残る。
// - 127.0.0.1 だけで待ち受け、Host が自分でない要求は断る。ほかのマシンからも、DNS リバインディングで
//   よそのページからも、記録を読ませない。

import { createServer } from 'node:http'

import { TechnicalError } from '../lib/errors.mjs'
import { config } from './config.mjs'
import {
  hasSessionSucceeded,
  validateSessionEventLogDir,
  validateUsageLimitWaitMaxMinutes
} from './claudeSession.mjs'
import { readRunRecords } from './runLog.mjs'
import { decideRunOutcome } from './runOutcome.mjs'
import { summarizeRunTimeline } from './runTimeline.mjs'
import {
  listRunningSessions,
  listSessionEventLogFiles,
  readLatestUsageWindows
} from './sessionEventLog.mjs'
import { showError, showInfo } from './ui.mjs'
import {
  buildUsageLimitWaitText,
  collapseToSingleLine,
  formatElapsedTime,
  formatErrorMessage,
  formatErrorWithStack,
  formatMinutesSeconds
} from './uiFormat.mjs'

const LISTEN_HOST = '127.0.0.1'
const RELOAD_INTERVAL_SECONDS = 5
const EMPTY_VIEW_HTML = '<div class="card"><p class="empty">まだありません</p></div>'
const MILLISECONDS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60
const MILLISECONDS_PER_MINUTE = SECONDS_PER_MINUTE * MILLISECONDS_PER_SECOND

// 段に割り当てる色の数（PAGE_STYLE の --s1〜--s6。色覚の違いがあっても隣どうしを見分けられるかを確かめた並び）
const STAGE_COLOR_COUNT = 6
// 帯の中に時間を書く、全体に占める割合の下限（見本と同じ）。これより細い区間は、吹き出しだけで時間を出す
const MIN_SHARE_FOR_INLINE_LABEL = 0.09

// decideRunOutcome の戻り値ごとの、画面での語・印・色の組（見本の OUTCOMES と同じ）
const OUTCOME_DISPLAYS = {
  completed: { label: '完了', icon: '✓', className: 'st-completed' },
  'needs-human-attention': { label: '要確認', icon: '!', className: 'st-attention' },
  failed: { label: '失敗', icon: '✕', className: 'st-failed' },
  'handed-over-to-sub-issues': { label: '子へ引き継ぎ', icon: '→', className: 'st-handed' }
}

const PAGE_STYLE = `
:root {
  color-scheme: light;
  --page: #f6f6f4; --surface: #ffffff; --line: #e3e3df; --track: #ececea;
  --text: #191919; --text-2: #666666; --link: #1757ac;
  --good: #0aac23; --warning: #fbb315; --critical: #dc3c3d; --neutral: #8a8a86;
  --s1: #257de0; --s2: #f47230; --s3: #00b894; --s4: #f2a600; --s5: #ee7fac; --s6: #6a4ce2;
  --s1-ink: #ffffff; --s2-ink: #191919; --s3-ink: #191919; --s4-ink: #191919; --s5-ink: #191919; --s6-ink: #ffffff;
  --wait: #b9b9b4; --meter: #257de0; --meter-track: #cce3fd;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --page: #121212; --surface: #191919; --line: #333333; --track: #2a2a2a;
    --text: #efefef; --text-2: #9c9c9c; --link: #84b9f3;
    --s1: #338ced; --s2: #e76624; --s3: #00a888; --s4: #d28e05; --s5: #e24d8b; --s6: #9887ef;
    --s1-ink: #ffffff; --s2-ink: #ffffff; --s3-ink: #ffffff; --s4-ink: #191919; --s5-ink: #ffffff; --s6-ink: #191919;
    --wait: #5a5a57; --meter: #338ced; --meter-track: #0e3d7e;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--text);
  font: 15px/1.6 -apple-system, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 20px 16px 48px; }
header { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; }
h1 { font-size: 20px; margin: 0; display: flex; align-items: center; gap: 10px; }
.usage { display: flex; gap: 20px; flex-wrap: wrap; }
.usage .item { min-width: 190px; }
.usage .label { font-size: 12px; color: var(--text-2); display: flex; justify-content: space-between; gap: 12px; }
.usage .label b { color: var(--text); font-variant-numeric: tabular-nums; }
.meter { height: 8px; border-radius: 4px; background: var(--meter-track); overflow: hidden; margin-top: 4px; }
.meter > i { display: block; height: 100%; background: var(--meter); border-radius: 4px; }
nav { display: flex; gap: 4px; margin: 20px 0 16px; border-bottom: 1px solid var(--line); }
nav a { color: var(--text-2); text-decoration: none; border-bottom: 2px solid transparent; padding: 8px 14px; }
nav a[aria-selected="true"] { color: var(--text); border-bottom-color: var(--text); font-weight: 600; }
.updated { font-size: 12px; color: var(--text-2); margin-left: auto; align-self: center; padding-right: 4px; font-variant-numeric: tabular-nums; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
.empty { padding: 16px 18px; color: var(--text-2); }
.now { display: grid; gap: 12px; }
.now .card { padding: 16px 18px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 24px; }
.issue { color: var(--text-2); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.issue b { color: var(--text); font-weight: 600; margin-right: 6px; }
.phase { font-size: 22px; font-weight: 600; display: flex; align-items: center; gap: 10px; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--good); flex: none; animation: pulse 1.6s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
.times { text-align: right; font-variant-numeric: tabular-nums; }
.times .big { font-size: 22px; font-weight: 600; }
.times small, .sess small { color: var(--text-2); font-size: 12px; }
.sess { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; font-size: 13px; font-variant-numeric: tabular-nums; }
.sess .meter { flex: 1; margin: 0; height: 4px; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.chips a { font-size: 13px; color: var(--text); text-decoration: none; background: var(--surface); border: 1px solid var(--line); border-radius: 999px; padding: 3px 12px; }
.chips a[aria-pressed="true"] { border-color: var(--text); font-weight: 600; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; font-size: 12px; font-weight: 500; color: var(--text-2); padding: 10px 14px; border-bottom: 1px solid var(--line); white-space: nowrap; }
td { padding: 10px 14px; border-bottom: 1px solid var(--line); vertical-align: top; }
tr:last-child td { border-bottom: 0; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.status { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.status i { font-style: normal; width: 18px; height: 18px; border-radius: 50%; color: #fff; font-size: 12px; font-weight: 700; display: inline-grid; place-items: center; }
.st-completed i { background: var(--good); } .st-attention i { background: var(--warning); color: #191919; }
.st-failed i { background: var(--critical); } .st-handed i { background: var(--neutral); }
.sub { color: var(--text-2); font-size: 12px; }
.nowrap { white-space: nowrap; }
a { color: var(--link); }
tbody.rows tr { position: relative; }
tbody.rows tr:hover, tbody.rows tr:focus-within { background: var(--track); }
.row-link { color: inherit; text-decoration: none; outline: none; }
.row-link::after { content: ""; position: absolute; inset: 0; }
tbody.rows td a:not(.row-link) { position: relative; z-index: 1; }
.back { display: inline-block; color: var(--link); margin-bottom: 12px; text-decoration: none; }
.detail { padding: 18px; }
.detail h2 { font-size: 17px; margin: 0 0 2px; }
.summary { display: flex; gap: 28px; flex-wrap: wrap; margin: 14px 0 18px; }
.summary div { font-size: 12px; color: var(--text-2); }
.summary b { display: block; font-size: 20px; color: var(--text); font-variant-numeric: tabular-nums; }
.bar { display: flex; gap: 2px; height: 28px; }
.seg { border-radius: 4px; min-width: 3px; font-size: 12px; font-weight: 600; padding: 0 6px; line-height: 28px; white-space: nowrap; overflow: hidden; cursor: default; }
.seg.wait { background: repeating-linear-gradient(135deg, var(--wait) 0 4px, transparent 4px 8px); outline: 1px solid var(--wait); outline-offset: -1px; color: var(--text); }
.s1 { background: var(--s1); color: var(--s1-ink); } .s2 { background: var(--s2); color: var(--s2-ink); }
.s3 { background: var(--s3); color: var(--s3-ink); } .s4 { background: var(--s4); color: var(--s4-ink); }
.s5 { background: var(--s5); color: var(--s5-ink); } .s6 { background: var(--s6); color: var(--s6-ink); }
.axis { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-2); margin-top: 4px; font-variant-numeric: tabular-nums; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 13px; margin: 14px 0 18px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.sw { width: 12px; height: 12px; border-radius: 3px; flex: none; }
.sw.wait { background: repeating-linear-gradient(135deg, var(--wait) 0 3px, transparent 3px 6px); outline: 1px solid var(--wait); outline-offset: -1px; }
.tip { position: fixed; pointer-events: none; background: var(--text); color: var(--surface); font-size: 12px; padding: 5px 9px; border-radius: 4px; display: none; z-index: 5; white-space: nowrap; }
.note { color: var(--text-2); font-size: 12px; margin-top: 14px; }
@media (max-width: 640px) { .now .card { grid-template-columns: 1fr; } .times { text-align: left; } .hide-s { display: none; } }
`

// 読み直しは、同じ URL を取り直して中身だけを差し替える（ページごと読み込み直すと、スクロールの位置が戻る）。
// 取り直せなかった回（サーバーが止まった・記録を読めず 500 を返した）は前の中身のまま残す。最終更新の時刻が止まるので、人間は古いと気づける
const RELOAD_SCRIPT = `
setInterval(async () => {
  try {
    const response = await fetch(location.href)
    if (!response.ok) return
    const nextDocument = new DOMParser().parseFromString(await response.text(), 'text/html')
    const nextApp = nextDocument.getElementById('app')
    if (nextApp) document.getElementById('app').replaceWith(nextApp)
  } catch {}
}, ${RELOAD_INTERVAL_SECONDS * 1000})
`

// 帯の区間に載せる（フォーカスする）と、段の名前・時間・割合を吹き出しで出す。読み直しは #app ごと差し替えるので、
// 受け手は document に付け、吹き出しの要素は #app の外に置く（中に付けると、読み直しのたびに消える）
const TOOLTIP_SCRIPT = `
const tip = document.getElementById('tip')
const hideTip = () => { tip.style.display = 'none' }
const showTip = (event) => {
  const segment = event.target instanceof Element ? event.target.closest('.seg') : null
  if (!segment) { hideTip(); return }
  const box = segment.getBoundingClientRect()
  tip.textContent = segment.dataset.tip
  tip.style.display = 'block'
  tip.style.left = Math.min(window.innerWidth - tip.offsetWidth - 8, Math.max(8, box.left + box.width / 2 - tip.offsetWidth / 2)) + 'px'
  tip.style.top = (box.top - tip.offsetHeight - 6) + 'px'
}
document.addEventListener('mouseover', showTip)
document.addEventListener('focusin', showTip)
document.addEventListener('focusout', hideTip)
`

/**
 * 文字列を、HTML の本文と属性値のどちらに埋めてもタグとして働かない形にする。
 *
 * @param {unknown} text 埋める値（記録の値など）。文字列でなければ String() で文字列にしてから置き換える（null は 'null' になる）
 * @returns {string} `&`・`<`・`>`・`"`・`'` を文字参照にした文字列
 */
function escapeHtml(text) {
  const characterReferences = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }
  return String(text).replace(/[&<>"']/g, (character) => characterReferences[character])
}

// 記録に `isAllSessionsSucceeded` が無い古い行で、claude セッション1つの終わり方を残している項目の組
const SESSION_STATUS_FIELD_NAMES = [
  { exitCodeFieldName: 'issueCheckExitCode', signalFieldName: 'issueCheckSignal' },
  { exitCodeFieldName: 'autoDevExitCode', signalFieldName: 'autoDevSignal' },
  { exitCodeFieldName: 'ciFixExitCode', signalFieldName: 'ciFixSignal' },
  { exitCodeFieldName: 'conflictResolutionExitCode', signalFieldName: 'conflictResolutionSignal' },
  { exitCodeFieldName: 'exitCode', signalFieldName: 'signal' }
]

/**
 * 走らせた claude セッションがすべて正常終了したか（decideRunOutcome の第2引数）を、記録から読む。
 *
 * 記録に `isAllSessionsSucceeded` があれば、端末の締めが使った値なのでそのまま返す。無い古い行は、残っている
 * セッションの終わり方に hasSessionSucceeded を当てて導く。
 *
 * @param {Record<string, unknown>} record 実行記録の1行
 * @returns {boolean} セッションがすべて正常終了したなら true
 */
function readIsAllSessionsSucceeded(record) {
  if (typeof record.isAllSessionsSucceeded === 'boolean') return record.isAllSessionsSucceeded
  return SESSION_STATUS_FIELD_NAMES.filter(({ exitCodeFieldName }) =>
    Object.hasOwn(record, exitCodeFieldName)
  ).every(({ exitCodeFieldName, signalFieldName }) =>
    hasSessionSucceeded({
      exitCode: record[exitCodeFieldName],
      signal: record[signalFieldName] ?? null
    })
  )
}

/**
 * 一覧の Issue の下に小さく出す、止まった理由を決める。
 *
 * @param {Record<string, any>} record 実行記録の1行
 * @param {keyof typeof OUTCOME_DISPLAYS} runOutcome decideRunOutcome が決めた結果の分類
 * @returns {string} 止まった理由（出すものが無ければ空文字）
 */
function explainRunOutcome(record, runOutcome) {
  if (runOutcome === 'failed') return collapseToSingleLine(record.error)
  if (runOutcome === 'handed-over-to-sub-issues') {
    return `子の Issue を${record.subIssueHandover.putOnReadySubIssueNumbers.length}件、着手待ちに載せました`
  }
  if (runOutcome !== 'needs-human-attention') return ''
  if (record.reasonNotToImplement) return String(record.reasonNotToImplement)
  if (!readIsAllSessionsSucceeded(record)) return 'claude のセッションが失敗しました'
  return ''
}

/**
 * 記録の時刻を「11/28 14:07」の形（このマシンの時間帯）にする。
 *
 * @param {unknown} isoTime 記録の時刻（ISO 8601）
 * @returns {string} 人間が読む時刻（読めなければ `—`）
 */
function formatFinishedAt(isoTime) {
  const finishedAt = new Date(String(isoTime))
  if (Number.isNaN(finishedAt.getTime())) return '—'
  const padToTwoDigits = (timePart) => String(timePart).padStart(2, '0')
  const datePart = `${finishedAt.getMonth() + 1}/${finishedAt.getDate()}`
  return `${datePart} ${padToTwoDigits(finishedAt.getHours())}:${padToTwoDigits(finishedAt.getMinutes())}`
}

/**
 * 記録の始めと終わりの時刻から、所要時間を「12分30秒」の形にする（端末の締めと同じ表記）。
 *
 * @param {Record<string, unknown>} record 実行記録の1行
 * @returns {string} 所要時間（どちらかの時刻が読めなければ `—`）
 */
function formatRunElapsedTime(record) {
  const elapsedMs =
    Date.parse(String(record.finishedAt)) - Date.parse(String(record.sessionStartedAt))
  return Number.isNaN(elapsedMs) ? '—' : formatElapsedTime(elapsedMs)
}

/**
 * 記録の PR の URL を、一覧の PR の列に出すリンクにする。
 *
 * @param {unknown} pullRequestUrl 記録の `pullRequestUrl`
 * @returns {string} PR へのリンクの HTML（https の URL でなければ `—`）
 */
function renderPullRequestLink(pullRequestUrl) {
  if (typeof pullRequestUrl !== 'string' || !pullRequestUrl.startsWith('https://')) return '—'
  const pullRequestNumber = pullRequestUrl.match(/\/pull\/(\d+)/)?.[1]
  const linkText = pullRequestNumber ? `#${pullRequestNumber}` : 'PR'
  return `<a href="${escapeHtml(pullRequestUrl)}" title="${escapeHtml(pullRequestUrl)}">${linkText}</a>`
}

/**
 * 結果の分類を、印と語の組にする。
 *
 * @param {keyof typeof OUTCOME_DISPLAYS} runOutcome decideRunOutcome が決めた結果の分類
 * @returns {string} 結果の HTML
 */
function renderOutcomeStatus(runOutcome) {
  const { label, icon, className } = OUTCOME_DISPLAYS[runOutcome]
  return `<span class="status ${className}"><i aria-hidden="true">${icon}</i>${label}</span>`
}

/**
 * 実行記録の1行を、一覧の表の1行にする。Issue の列に、その回のタイムラインへのリンクを置き、行のどこを選んでも開けるようにする
 * （CSS の `.row-link::after` が行全体を覆う。PR のリンクはその上に出す）。
 *
 * @param {{ record: Record<string, any>, runOutcome: keyof typeof OUTCOME_DISPLAYS, runIndex: number }} run 記録・結果の分類・記録ファイルの中での並び（古い順に0から）
 * @returns {string} 表の行の HTML
 */
function renderRunRow({ record, runOutcome, runIndex }) {
  const reason = explainRunOutcome(record, runOutcome)
  const reasonHtml = reason ? `<div class="sub">${escapeHtml(reason)}</div>` : ''
  const ciText = record.isCiPassed ? '通過' : (record.ciOutcome ?? '—')
  return `
    <tr>
      <td>${renderOutcomeStatus(runOutcome)}</td>
      <td><a class="row-link" href="?view=run&amp;run=${runIndex}"><b>#${escapeHtml(record.issueNumber)}</b> ${escapeHtml(record.issueTitle ?? '')}</a>${reasonHtml}</td>
      <td class="hide-s sub nowrap">${formatFinishedAt(record.finishedAt)}</td>
      <td class="num">${formatRunElapsedTime(record)}</td>
      <td class="hide-s">${escapeHtml(ciText)}</td>
      <td>${renderPullRequestLink(record.pullRequestUrl)}</td>
    </tr>`
}

/**
 * 結果で絞り込むボタンを、件数つきで並べる。件数が0の分類は出さない（見本と同じ）。ただし、いま選んでいる分類は0件でも出す
 * （URL で選ばれた分類が0件のとき、何で絞り込んでいるかが画面から消えないように）。
 *
 * @param {{ runs: { runOutcome: string }[], selectedOutcome: string }} params 全部の回と、いま選んでいる絞り込み（`all` は全部）
 * @returns {string} ボタンを並べた HTML
 */
function renderOutcomeFilters({ runs, selectedOutcome }) {
  const choices = [
    { outcomeKey: 'all', label: 'すべて', count: runs.length },
    ...Object.entries(OUTCOME_DISPLAYS).map(([outcomeKey, { label }]) => ({
      outcomeKey,
      label,
      count: runs.filter((run) => run.runOutcome === outcomeKey).length
    }))
  ]
  return choices
    .filter(({ outcomeKey, count }) => count > 0 || outcomeKey === selectedOutcome)
    .map(
      ({ outcomeKey, label, count }) =>
        `<a href="?view=runs&amp;outcome=${outcomeKey}" aria-pressed="${outcomeKey === selectedOutcome}">${label} ${count}</a>`
    )
    .join('')
}

/**
 * 過去の回の一覧を組み立てる。新しい回を上に置く。
 *
 * 記録は回を終えた時に追記されるので、ファイルの後ろほど新しい。並べた別のプロセスの回も、終えた順に並ぶ。
 *
 * @param {string} selectedOutcome いま選んでいる絞り込み（`all` は全部）
 * @returns {string} 一覧の画面の HTML
 * @throws {Error} 記録ファイルがあるのに読めなかったとき（readRunRecords から伝わる）
 */
function renderRunsView(selectedOutcome) {
  const runs = readRunRecords()
    .map((record, runIndex) => ({
      record,
      runOutcome: decideRunOutcome(record, readIsAllSessionsSucceeded(record)),
      runIndex
    }))
    .reverse()
  if (runs.length === 0) return EMPTY_VIEW_HTML
  const shownRuns = runs.filter(
    (run) => selectedOutcome === 'all' || run.runOutcome === selectedOutcome
  )
  const runsHtml =
    shownRuns.length === 0
      ? '<p class="empty">該当する回はありません</p>'
      : `<table>
        <thead><tr><th>結果</th><th>Issue</th><th class="hide-s">終わった時刻</th><th class="num">所要時間</th><th class="hide-s">CI</th><th>PR</th></tr></thead>
        <tbody class="rows">${shownRuns.map(renderRunRow).join('')}</tbody>
      </table>`
  return `
    <div class="chips">${renderOutcomeFilters({ runs, selectedOutcome })}</div>
    <div class="card">${runsHtml}</div>
    <p class="note">行を選ぶと、その回のタイムラインが開きます。</p>`
}

/**
 * 区間や段の時間を、帯・凡例・表に書く短い形にする（見本と同じく分で丸める。1分に満たなければ秒）。
 *
 * @param {number} durationMs 時間（ミリ秒）
 * @returns {string} 例: `18分`・`40秒`
 */
function formatShortDuration(durationMs) {
  const totalSeconds = Math.max(0, Math.round(durationMs / MILLISECONDS_PER_SECOND))
  if (totalSeconds < SECONDS_PER_MINUTE) return `${totalSeconds}秒`
  return `${Math.round(totalSeconds / SECONDS_PER_MINUTE)}分`
}

/**
 * 区間の名前ごとに、帯と凡例の色の class を決める。セッションの外の時間は斜線（`wait`）、段は現れた順に6色を割り当てる
 * （6色を使い切ったら最初の色へ戻る）。
 *
 * @param {import('./runTimeline.mjs').RunTimelineSegment[]} segments 帯の区間（古い順）
 * @returns {Map<string, string>} 区間の名前から class への対応
 */
function assignSegmentColorClasses(segments) {
  /** @type {Map<string, string>} */
  const colorClassBySegmentName = new Map()
  let stageCount = 0
  for (const { segmentName, isOutsideSession } of segments) {
    if (colorClassBySegmentName.has(segmentName)) continue
    if (isOutsideSession) {
      colorClassBySegmentName.set(segmentName, 'wait')
      continue
    }
    colorClassBySegmentName.set(segmentName, `s${(stageCount % STAGE_COLOR_COUNT) + 1}`)
    stageCount += 1
  }
  return colorClassBySegmentName
}

/**
 * 段ごとの帯を組み立てる。区間の幅は時間に比例させ、幅が足りる区間には時間を中に書く。載せると出る吹き出しの文は `data-tip` に持たせる。
 *
 * @param {{ segments: import('./runTimeline.mjs').RunTimelineSegment[], totalMs: number, colorClassBySegmentName: Map<string, string> }} params 帯の区間（古い順）・区間の時間の合計（ミリ秒。0 より大きい）・区間の名前から色の class への対応
 * @returns {string} 帯と目盛りの HTML
 */
function renderTimelineBar({ segments, totalMs, colorClassBySegmentName }) {
  const segmentsHtml = segments
    .map(({ segmentName, startedAtMs, finishedAtMs }) => {
      const durationMs = finishedAtMs - startedAtMs
      const share = durationMs / totalMs
      const inlineLabel = share >= MIN_SHARE_FOR_INLINE_LABEL ? formatShortDuration(durationMs) : ''
      const tipText = `${segmentName}\u3000${formatShortDuration(durationMs)}（${Math.round(share * 100)}%）`
      return `<div class="seg ${colorClassBySegmentName.get(segmentName)}" tabindex="0" style="flex:${durationMs} 1 0" data-tip="${escapeHtml(tipText)}">${inlineLabel}</div>`
    })
    .join('')
  return `
    <div class="bar" role="img" aria-label="段ごとの時間の帯">${segmentsHtml}</div>
    <div class="axis"><span>0分</span><span>${formatShortDuration(totalMs / 2)}</span><span>${formatShortDuration(totalMs)}</span></div>`
}

/**
 * 凡例と、段ごとの時間と割合の表を組み立てる。並びは、その段が初めて現れた順。
 *
 * @param {{ segmentTotals: import('./runTimeline.mjs').RunTimelineSegmentTotal[], totalMs: number, colorClassBySegmentName: Map<string, string> }} params 区間の名前ごとの合計時間・その合計（ミリ秒。0 より大きい）・区間の名前から色の class への対応
 * @returns {string} 凡例と表の HTML
 */
function renderTimelineLegendAndTable({ segmentTotals, totalMs, colorClassBySegmentName }) {
  const legendHtml = segmentTotals
    .map(
      ({ segmentName }) =>
        `<span><i class="sw ${colorClassBySegmentName.get(segmentName)}"></i>${escapeHtml(segmentName)}</span>`
    )
    .join('')
  const rowsHtml = segmentTotals
    .map(
      ({ segmentName, totalMs: segmentTotalMs }) =>
        `<tr><td>${escapeHtml(segmentName)}</td><td class="num">${formatShortDuration(segmentTotalMs)}</td><td class="num">${Math.round((segmentTotalMs / totalMs) * 100)}%</td></tr>`
    )
    .join('')
  return `
    <div class="legend">${legendHtml}</div>
    <table>
      <thead><tr><th>段</th><th class="num">時間</th><th class="num">割合</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>`
}

/**
 * 1回の画面の上に出す、終わった時刻・Issue・止まった理由と、結果・所要時間・いちばん長かった段を組み立てる。
 *
 * @param {{ record: Record<string, any>, runOutcome: keyof typeof OUTCOME_DISPLAYS, longestStage: import('./runTimeline.mjs').RunTimelineSegmentTotal | null }} params 実行記録の1行・結果の分類・いちばん長かった段（セッションの外の時間は含めない。出さないなら null）
 * @returns {string} 見出しと概要の HTML
 */
function renderRunSummary({ record, runOutcome, longestStage }) {
  const reason = explainRunOutcome(record, runOutcome)
  const longestStageHtml = longestStage
    ? `<div>いちばん長かった段<b>${escapeHtml(longestStage.segmentName)}（${formatShortDuration(longestStage.totalMs)}）</b></div>`
    : ''
  return `
    <div class="sub">${formatFinishedAt(record.finishedAt)} に終了</div>
    <h2>#${escapeHtml(record.issueNumber)} ${escapeHtml(record.issueTitle ?? '')}</h2>
    ${reason ? `<div class="sub">${escapeHtml(reason)}</div>` : ''}
    <div class="summary">
      <div>結果<b>${renderOutcomeStatus(runOutcome)}</b></div>
      <div>所要時間<b>${formatRunElapsedTime(record)}</b></div>
      ${longestStageHtml}
    </div>`
}

/**
 * 1回のタイムラインの画面を組み立てる。
 *
 * @param {{ runIndex: number, logFiles: import('./sessionEventLog.mjs').SessionEventLogFile[] }} params 開く回の、記録ファイルの中での並び（古い順に0から）・イベントの記録のファイル
 * @returns {string} タイムラインの画面の HTML
 * @throws {Error} 実行記録かイベントの記録が、ファイルはあるのに読めなかったとき
 */
function renderRunTimelineView({ runIndex, logFiles }) {
  const backLinkHtml = '<a class="back" href="?view=runs">← 過去の回へ戻る</a>'
  const record = readRunRecords()[runIndex]
  if (record === undefined) {
    return `${backLinkHtml}<div class="card"><p class="empty">この回は記録にありません</p></div>`
  }
  const runOutcome = decideRunOutcome(record, readIsAllSessionsSucceeded(record))
  const runTimeline = summarizeRunTimeline({ record, logFiles })
  if (runTimeline === null) {
    return `${backLinkHtml}<div class="card detail">${renderRunSummary({ record, runOutcome, longestStage: null })}<p class="sub">この回のイベントの記録はありません</p></div>`
  }
  const { segments, segmentTotals, totalMs, longestStage } = runTimeline
  const colorClassBySegmentName = assignSegmentColorClasses(segments)
  return `${backLinkHtml}
    <div class="card detail">
      ${renderRunSummary({ record, runOutcome, longestStage })}
      ${renderTimelineBar({ segments, totalMs, colorClassBySegmentName })}
      ${renderTimelineLegendAndTable({ segmentTotals, totalMs, colorClassBySegmentName })}
    </div>`
}

/**
 * 時刻を「15:00」の形（このマシンの時間帯）にする。
 *
 * @param {number} timeMs 時刻（UNIX エポックからのミリ秒）
 * @returns {string} `HH:MM`
 */
function formatHoursMinutes(timeMs) {
  const time = new Date(timeMs)
  const padToTwoDigits = (timePart) => String(timePart).padStart(2, '0')
  return `${padToTwoDigits(time.getHours())}:${padToTwoDigits(time.getMinutes())}`
}

/**
 * 画面の枠に出す、使用制限のメーターを組み立てる。
 *
 * @param {{ label: string, utilization: number, resetsAtMs: number | null }[]} usageWindows 枠ごとの使用率（sessionEventLog.mjs の readLatestUsageWindows）
 * @returns {string} メーターの HTML（枠が1つも無ければ空文字で、メーターごと出さない）
 */
function renderUsageMeters(usageWindows) {
  if (usageWindows.length === 0) return ''
  const metersHtml = usageWindows
    .map(({ label, utilization, resetsAtMs }) => {
      const percent = Math.round(Math.min(1, Math.max(0, utilization)) * 100)
      const labelText =
        resetsAtMs === null ? label : `${label}・${formatHoursMinutes(resetsAtMs)} にリセット`
      return `<div class="item"><div class="label"><span>${escapeHtml(labelText)}</span><b>${percent}%</b></div><div class="meter"><i style="width:${percent}%"></i></div></div>`
    })
    .join('')
  return `<div class="usage">${metersHtml}</div>`
}

/**
 * 動いているセッション1つを、いまの状況のカードにする。使用制限のリセットを待っている間は、段の名前の代わりに待ちを出す
 * （端末のステータス行と同じ文）。
 *
 * @param {{ runningSession: import('./sessionEventLog.mjs').RunningSession, nowMs: number }} params 動いているセッション・いまの時刻（ミリ秒）
 * @returns {string} カードの HTML
 */
function renderRunningSessionCard({ runningSession, nowMs }) {
  const {
    issueNumber,
    issueTitle,
    slashCommand,
    sessionStartedAtMs,
    sessionPausedMs,
    stageName,
    stageStartedAtMs,
    usageLimitWait
  } = runningSession
  const sessionTimeoutMs = config.sessionTimeoutMinutes * MILLISECONDS_PER_MINUTE
  // 打ち切りの時計と同じに、使用制限を待った時間を除いて上限と比べる
  const sessionElapsedMs = nowMs - sessionStartedAtMs - sessionPausedMs
  const { shownStageName, shownSinceAtMs, sinceLabel } =
    usageLimitWait === null
      ? {
          shownStageName: stageName,
          shownSinceAtMs: stageStartedAtMs,
          sinceLabel: 'この段に入ってから'
        }
      : {
          shownStageName: buildUsageLimitWaitText(
            usageLimitWait.resetsAtMs === null ? null : new Date(usageLimitWait.resetsAtMs)
          ),
          shownSinceAtMs: usageLimitWait.waitStartedAtMs,
          sinceLabel: '待ち始めてから'
        }
  const issueHtml =
    issueNumber === null
      ? escapeHtml(slashCommand)
      : `<b>#${issueNumber}</b>${escapeHtml(issueTitle ?? slashCommand)}`
  const sessionPercent = Math.min(100, Math.max(0, (sessionElapsedMs / sessionTimeoutMs) * 100))
  return `
    <div class="card">
      <div>
        <div class="issue">${issueHtml}</div>
        <div class="phase"><span class="dot" aria-hidden="true"></span>${escapeHtml(shownStageName)}</div>
      </div>
      <div class="times"><div class="big">${formatMinutesSeconds(nowMs - shownSinceAtMs)}</div><small>${sinceLabel}</small></div>
      <div class="sess"><small>セッション</small><div class="meter"><i style="width:${sessionPercent}%"></i></div><span>${formatMinutesSeconds(sessionElapsedMs)} <small>/ 上限 ${formatMinutesSeconds(sessionTimeoutMs)}</small></span></div>
    </div>`
}

/**
 * いまの状況の画面を組み立てる。
 *
 * @param {{ runningSessions: import('./sessionEventLog.mjs').RunningSession[], nowMs: number }} params 動いているセッション（始まった順）・いまの時刻（ミリ秒）
 * @returns {string} いまの状況の画面の HTML
 */
function renderNowView({ runningSessions, nowMs }) {
  if (runningSessions.length === 0) {
    return '<div class="card"><p class="empty">いま動いているセッションはありません</p></div>'
  }
  const cardsHtml = runningSessions
    .map((runningSession) => renderRunningSessionCard({ runningSession, nowMs }))
    .join('')
  return `<div class="now">${cardsHtml}</div>`
}

/**
 * 画面の枠（見出し・使用制限のメーター・タブ・最終更新の時刻）に、選んだ画面の中身を入れて、ページ全体にする。
 *
 * @param {{ view: 'now' | 'runs' | 'run', viewHtml: string, usageWindows: { label: string, utilization: number, resetsAtMs: number | null }[], runningSessionCount: number }} params 開いている画面（`run` は1回のタイムライン）・その中身の HTML・使用制限の枠ごとの使用率・動いているセッションの数
 * @returns {string} ページ全体の HTML
 */
function renderPage({ view, viewHtml, usageWindows, runningSessionCount }) {
  const updatedAt = new Date().toLocaleTimeString('ja-JP')
  const runningCountHtml =
    runningSessionCount > 0 ? ` <span class="sub">${runningSessionCount}</span>` : ''
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Auto Programmer</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="wrap" id="app">
  <header><h1>Auto Programmer</h1>${renderUsageMeters(usageWindows)}</header>
  <nav role="tablist">
    <a role="tab" href="?view=now" aria-selected="${view === 'now'}">いまの状況${runningCountHtml}</a>
    <a role="tab" href="?view=runs" aria-selected="${view !== 'now'}">過去の回</a>
    <span class="updated">最終更新 ${updatedAt}（${RELOAD_INTERVAL_SECONDS}秒ごとに読み直し）</span>
  </nav>
  <section>${viewHtml}</section>
</div>
<div class="tip" id="tip"></div>
<script>${RELOAD_SCRIPT}${TOOLTIP_SCRIPT}</script>
</body>
</html>`
}

/**
 * 要求の URL のクエリから、開く画面・絞り込み・開く回を読む。知らない値は既定（いまの状況・すべて）に倒す。
 *
 * @param {URLSearchParams} query 要求の URL のクエリ
 * @returns {{ view: 'now' | 'runs' | 'run', selectedOutcome: string, runIndex: number }} 開く画面（`run` は1回のタイムライン）・選んだ絞り込み・開く回の記録ファイルの中での並び（`run` のときだけ意味を持つ）
 */
function readPageQuery(query) {
  const outcome = query.get('outcome') ?? 'all'
  const selectedOutcome = Object.hasOwn(OUTCOME_DISPLAYS, outcome) ? outcome : 'all'
  const runIndex = Number(query.get('run'))
  const requestedView = query.get('view')
  if (requestedView === 'run' && Number.isInteger(runIndex) && runIndex >= 0) {
    return { view: 'run', selectedOutcome, runIndex }
  }
  return { view: requestedView === 'runs' ? 'runs' : 'now', selectedOutcome, runIndex: 0 }
}

/**
 * 開く画面の中身と、画面の枠に出す値をそろえる。
 *
 * @param {{ view: 'now' | 'runs' | 'run', selectedOutcome: string, runIndex: number }} pageQuery readPageQuery が読んだ値
 * @returns {string} ページ全体の HTML
 * @throws {Error} 実行記録かイベントの記録が、ファイルはあるのに読めなかったとき
 */
function buildPageHtml({ view, selectedOutcome, runIndex }) {
  const nowMs = Date.now()
  const logFiles = listSessionEventLogFiles()
  const runningSessions = listRunningSessions({ logFiles, nowMs })
  const viewHtmlBuilders = {
    now: () => renderNowView({ runningSessions, nowMs }),
    runs: () => renderRunsView(selectedOutcome),
    run: () => renderRunTimelineView({ runIndex, logFiles })
  }
  return renderPage({
    view,
    viewHtml: viewHtmlBuilders[view](),
    usageWindows: readLatestUsageWindows({ logFiles, nowMs }),
    runningSessionCount: runningSessions.length
  })
}

/**
 * 要求1件に答える。`/` だけを返し、Host が自分でない要求と、読めない URL の要求は断る。
 *
 * @param {{ request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, port: number }} params 要求・応答と、待ち受けているポート
 * @returns {void}
 */
function respondToRequest({ request, response, port }) {
  const allowedHosts = [`${LISTEN_HOST}:${port}`, `localhost:${port}`]
  if (!allowedHosts.includes(request.headers.host ?? '')) {
    respondWithText({ response, statusCode: 403, text: 'Forbidden' })
    return
  }
  // `//%` のような URL は new URL が投げる。投げるとサーバーが落ちるので、先に断る
  const requestPath = request.url ?? '/'
  const baseUrl = `http://${LISTEN_HOST}`
  if (!URL.canParse(requestPath, baseUrl)) {
    respondWithText({ response, statusCode: 400, text: 'Bad Request' })
    return
  }
  const requestUrl = new URL(requestPath, baseUrl)
  if (requestUrl.pathname !== '/') {
    respondWithText({ response, statusCode: 404, text: 'Not Found' })
    return
  }
  try {
    response
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(buildPageHtml(readPageQuery(requestUrl.searchParams)))
  } catch (error) {
    // 記録ファイルが読めなかったとき。サーバーは止めず、次の読み直しでまた読みにいく
    respondWithText({ response, statusCode: 500, text: `記録を読めませんでした: ${error}` })
  }
}

/**
 * 文字だけの応答を返す。
 *
 * @param {{ response: import('node:http').ServerResponse, statusCode: number, text: string }} params 応答・状態コード・本文
 * @returns {void}
 */
function respondWithText({ response, statusCode, text }) {
  response.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' }).end(text)
}

/**
 * config.mjs から、待ち受けるポートを読む。
 *
 * @returns {number} ポート番号
 * @throws {TechnicalError} config.mjs の dashboard.port・sessionEventLogDir・usageLimitWaitMaxMinutes が無い、または値が正しくないとき
 */
function readDashboardPort() {
  const port = config.dashboard?.port
  if (port === undefined) {
    throw new TechnicalError(
      'config.mjs に dashboard.port がありません。scripts/auto-programmer/README.md の「設定値」を見て足してください'
    )
  }
  if (!Number.isInteger(port)) {
    throw new TechnicalError(
      `config.mjs の dashboard.port が整数ではありません（いまの値: ${JSON.stringify(port)}）`
    )
  }
  return port
}

/**
 * 画面のサーバーを起動する。待ち受けに失敗したら（ポートが使用中など）、理由を出して終了コード 1 で終わる。
 *
 * @returns {void}
 * @throws {TechnicalError} config.mjs の dashboard.port・sessionEventLogDir・usageLimitWaitMaxMinutes が無い、または値が正しくないとき
 */
function startDashboard() {
  const port = readDashboardPort()
  // 欠けたまま待ち受けると、要求のたびに 500 になり、原因が設定にあると伝わらない。待ち受ける前に止める
  validateSessionEventLogDir(config.sessionEventLogDir)
  validateUsageLimitWaitMaxMinutes(config.usageLimitWaitMaxMinutes)
  createServer((request, response) => respondToRequest({ request, response, port }))
    .on('error', (error) => {
      showError(`ダッシュボードを開けませんでした: ${formatErrorMessage(error)}`)
      process.exitCode = 1
    })
    .listen(port, LISTEN_HOST, () => {
      showInfo(`ダッシュボードを開きました: http://${LISTEN_HOST}:${port}/（止めるときは Ctrl+C）`)
      showInfo(`読んでいる記録: ${config.runLogPath}`)
    })
}

try {
  startDashboard()
} catch (error) {
  showError(formatErrorWithStack(error))
  process.exitCode = 1
}
