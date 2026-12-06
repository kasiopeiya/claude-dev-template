#!/usr/bin/env node
// 責務: このリポジトリの Issue を検索語で引き、1件1行で出すことと、0件・上限到達を最後の行で告げることのみを担う。
//   重複確認（`/quick-issue` など）や過去の決定の検索（`/past-decision-search`）が、本文を読む前に候補を絞るために打つ。
//
// 設計意図（WHY）:
// - Issue は千件を超えるので、本文を出さず、番号・state・stateReason・ラベル・タイトルだけを出す。
//   一覧は1件約120字、本文とコメントは1件2,000〜4,000字で、一覧で候補を絞ってから本文を読む方がノイズが少ない（#2351）。
//   形は `human-correction-log.mjs` の `past`（#2330）に揃える
// - 件数の上限に達したことを最後の行で告げる。`gh issue list` は既定の30件で黙って切れ、31件目以降の重複や
//   却下済みの案を見落とす。0件のときも告げ、語を減らして引き直す手を示す
// - stateReason を出すのは、却下済み（NOT_PLANNED）の同じ提案を再起票しないため
// - `--state` に既定値を置かない。用途ごとに正しい state が違い（重複確認は all、過去の決定は closed）、
//   既定を open にすると、省いた呼び出しが却下済みの Issue を黙って見落とす
// - `gh search issues` は使わない。`gh issue list` で当たる語でも、ハイフンを含む名前で0件になることがある
// - 検索語は `--search` にそのまま渡す。`in:title`・`in:body`・`label:` などの修飾子を検索語に書ける。
//   argv の配列のまま `gh` に渡し、シェルを通さない（検索語の引用符や `$(...)` が解釈されないように）
// - 呼び出しを写し間違えにくくするため、Skill の手順にはこのスクリプトの1行だけを書き、jq や `--json` の項目を書かせない
//
// 使い方:
//   npm run --silent search-issues -- --state open|closed|all [--limit N] "<検索語>"
//   npm run --silent search-issues -- --help

import { parseArgs } from 'node:util'

import { BusinessError } from './lib/errors.mjs'
import { isExecutedDirectly } from './lib/isExecutedDirectly.mjs'
import { runCommand } from './runCommand.mjs'

const STATES = ['open', 'closed', 'all']
const DEFAULT_LIMIT = 50

const USAGE = [
  '使い方:',
  '  npm run --silent search-issues -- --state open|closed|all [--limit N] "<検索語>"',
  '',
  '  --state  見る Issue の状態（必須）',
  `  --limit  出す件数の上限（既定: ${DEFAULT_LIMIT}）`,
  '',
  '出力: 1件1行で `#番号<タブ>state<タブ>stateReason<タブ>ラベル<タブ>タイトル`。',
  '最後の行で、0件か上限に達したかを告げる。検索語には in:title・in:body・label: などの修飾子をそのまま書ける。',
  '検索語が - で始まるとき（-label: などの否定）は、検索語の前に -- を置く（例: --state all -- "-label:x 語"）。'
].join('\n')

/**
 * コマンドライン引数を、検索の条件にする。
 *
 * @param {string[]} args コマンドライン引数
 * @returns {{ isHelpRequested: true } | { isHelpRequested: false, state: string, limit: number, query: string }} 検索の条件
 * @throws {BusinessError} 引数が使い方に合わないとき
 */
function readSearchOptions(args) {
  const parsed = parseCommandLine(args)
  if (parsed.values.help) {
    return { isHelpRequested: true }
  }
  const state = parsed.values.state
  if (!STATES.includes(state)) {
    throw new BusinessError(`--state に ${STATES.join('・')} のどれかを渡してください\n${USAGE}`)
  }
  const limit = parsed.values.limit === undefined ? DEFAULT_LIMIT : Number(parsed.values.limit)
  if (!Number.isInteger(limit) || limit < 1) {
    throw new BusinessError(`--limit は1以上の整数です\n${USAGE}`)
  }
  const query = parsed.positionals.join(' ').trim()
  if (!query) {
    throw new BusinessError(`検索語がありません\n${USAGE}`)
  }
  return { isHelpRequested: false, state, limit, query }
}

/**
 * コマンドライン引数を、オプションと検索語に分ける。
 *
 * @param {string[]} args コマンドライン引数
 * @returns {{ values: { help?: boolean, state?: string, limit?: string }, positionals: string[] }} 分けた結果
 * @throws {BusinessError} 知らないオプションや値の無いオプションがあるとき
 */
function parseCommandLine(args) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        state: { type: 'string' },
        limit: { type: 'string' }
      }
    })
  } catch (error) {
    throw new BusinessError(`${error.message}\n${USAGE}`, { cause: error })
  }
}

/**
 * Issue 1件を1行にする。
 *
 * @param {{ number: number, state: string, stateReason: string, labels: { name: string }[], title: string }} issue gh issue list が返す Issue
 * @returns {string} `#<番号><タブ><state><タブ><stateReason、無ければ -><タブ><ラベル（カンマ区切り）、無ければ -><タブ><タイトル>`
 */
function formatIssueLine(issue) {
  const labels = issue.labels.map((label) => label.name).join(',') || '-'
  return `#${issue.number}\t${issue.state}\t${issue.stateReason || '-'}\t${labels}\t${issue.title}`
}

/**
 * 件数に応じて、最後の行に出す件数の案内を返す。0件でも上限到達でもなければ null。
 *
 * @param {number} count 出した件数
 * @param {number} limit 件数の上限
 * @returns {string | null} 件数の案内の行
 */
function buildResultCountNotice(count, limit) {
  if (count === 0) {
    return '0件。語を減らして引き直す'
  }
  if (count >= limit) {
    return `上限 ${limit} 件に達した。語を足すか in:title を付けて絞る`
  }
  return null
}

/**
 * 検索語に当たる Issue を gh で引く。
 *
 * @param {{ state: string, limit: number, query: string }} options 検索の条件
 * @returns {{ number: number, state: string, stateReason: string, labels: { name: string }[], title: string }[]} 当たった Issue
 * @throws {TechnicalError} gh で Issue を引けないとき
 */
function listMatchingIssues(options) {
  return JSON.parse(
    runCommand('gh', [
      'issue',
      'list',
      '--state',
      options.state,
      '--limit',
      String(options.limit),
      '--search',
      options.query,
      '--json',
      'number,state,stateReason,labels,title'
    ])
  )
}

/**
 * 引数に従って Issue を検索し、1件1行で出す。
 *
 * @param {string[]} args コマンドライン引数
 * @returns {void}
 * @throws {BusinessError} 引数が使い方に合わないとき
 * @throws {TechnicalError} gh で Issue を引けないとき
 */
function runCli(args) {
  const options = readSearchOptions(args)
  if (options.isHelpRequested) {
    console.log(USAGE)
    return
  }
  const issues = listMatchingIssues(options)
  for (const issue of issues) {
    console.log(formatIssueLine(issue))
  }
  const resultCountNotice = buildResultCountNotice(issues.length, options.limit)
  if (resultCountNotice) {
    console.log(resultCountNotice)
  }
}

if (isExecutedDirectly(import.meta.url)) {
  try {
    runCli(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
