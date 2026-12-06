#!/usr/bin/env node
// 責務: ハーネス部品（Skill・SubAgent・Rule・Policy の Markdown）の正味の字数を数える。
//   引数が無ければ、全部品を字数の多い順に並べ、`/halve-doc` 用の Issue がすでにある文書を外した上位と、外した文書（Issue 番号つき）を出す。
//   `--count` でパスを渡せば、その文書（`--lines` があればその行範囲）の正味の字数だけを出す（`/halve-doc` 手順1が使う）。
//
// 設計意図（WHY）:
// - 数える処理をスクリプトに置く。字数は誰が打っても同じでなければならず、AI がその場で式を組むと打つたびにぶれる（#2296）。
//   週次の選定と `/halve-doc` 手順1が同じ関数で数えるので、式は1か所に保たれる。
// - 正味の字数は、UTF-8 ロケールで打った次の式と同じ数え方にする。この式で数えた過去の記録と比べられるようにするため。
//     sed -E '/^\|[-|: ]+\|$/d; s/[[:space:]]{2,}/ /g; s/^[[:space:]]//; s/[[:space:]]$//' | tr -d '\n' | wc -m
//   罫線行は詰める前の行で判定する（字下げした罫線行は sed でも消えない）。行頭・行末は1文字だけ削る（詰めた後なので足りる）。
// - `/halve-doc` 用の Issue がある文書を外す処理もスクリプトに置く。AI に文章で外させると、退けた候補を再び起票した（#2063）。
//   open も closed も外す。open だけを外すと、削り終えた文書がまた選ばれる。
//   gh が失敗したら止める。外す文書が無いものとして続けると、削り中の文書が上位に出る。
// - Issue の見分け方は、タイトルが `/halve-doc で` を含み、本文に `/halve-doc <対象のパス>` を持つこと。
//   GitHub の検索は語に区切って当てるので、検索で絞った後にタイトルを文字列で当て直す。
//   GitHub の検索は1000件までしか返さないので、上限に届いたら取りこぼしとして止める。
//
// 使い方:
//   npm run --silent rank-harness-docs                                        字数の上位と、外した文書を出す
//   npm run --silent rank-harness-docs -- --count <パス> [--lines 開始,終了]   正味の字数だけを出す（行範囲は1始まりで両端を含む）

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { runJson } from './auto-programmer/shell.mjs'
import { countCharacters } from './ci/count-characters.mjs'
import { listWorkingTreeFiles } from './ci/list-working-tree-files.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const TOP_COUNT = 10
const ISSUE_SEARCH_LIMIT = 1000
const HALVE_DOC_TITLE_MARKER = '/halve-doc で'
const HALVE_DOC_TARGET_PATTERN = /\/halve-doc\s+([^\s`]+)/g

// UTF-8 ロケールの sed の [[:space:]] のうち、行の中に現れうるもの（改行は行の区切りなので含めない）。
// 全角空白（U+3000）と改行しない空白（U+00A0）も、sed は空白として詰める
const WHITESPACE_CLASS = '[ \\t\\v\\f\\r\\u00a0\\u3000]'
const TABLE_RULE_LINE = /^\|[-|: ]+\|$/
const WHITESPACE_RUN = new RegExp(`${WHITESPACE_CLASS}{2,}`, 'g')
const LEADING_WHITESPACE = new RegExp(`^${WHITESPACE_CLASS}`)
const TRAILING_WHITESPACE = new RegExp(`${WHITESPACE_CLASS}$`)

// 並べる対象。#2247 の選定で数えた範囲と同じ。`:(glob)` を付けないと、git の `*` が `/` にも当たり、下の階層まで拾う
const HARNESS_DOC_PATHSPECS = [
  ':(glob).claude/skills/*/SKILL.md',
  ':(glob).claude/agents/*/*.md',
  ':(glob).claude/rules/*.md',
  ':(glob).claude/rule-bodies/*.md',
  ':(glob)docs/policy/*.md'
]

try {
  runCli()
} catch (error) {
  console.error(error instanceof BusinessError ? error.message : error.stack)
  process.exitCode = 1
}

/**
 * 引数で、字数の上位を出すか、1文書の字数だけを出すかを分ける。
 *
 * @throws {BusinessError} 引数の組み合わせや形が誤っているとき、または `--count` のファイルを読めないとき
 * @throws {TechnicalError} gh が失敗したとき
 */
function runCli() {
  const { values: options } = parseArgs({
    options: { count: { type: 'string' }, lines: { type: 'string' } }
  })
  if (options.count === undefined) {
    if (options.lines !== undefined) {
      throw new BusinessError('--lines は --count と一緒に渡してください')
    }
    printRanking()
    return
  }
  const lineRange = options.lines === undefined ? undefined : parseLineRange(options.lines)
  console.log(countNetCharacters(readTargetFile(options.count), lineRange))
}

/**
 * 字数の上位と、外した文書を出す。
 *
 * @throws {TechnicalError} gh が失敗したとき
 */
function printRanking() {
  const issueNumbersByPath = findHalveDocIssueNumbersByPath()
  const rankedDocs = rankByNetCharacters(
    listWorkingTreeFiles(repositoryRoot, HARNESS_DOC_PATHSPECS)
  )
  const excludedDocs = rankedDocs.filter(({ path }) => issueNumbersByPath.has(path))
  const remainingDocs = rankedDocs.filter(({ path }) => !issueNumbersByPath.has(path))
  printTopDocs(remainingDocs, rankedDocs.length)
  console.log('')
  printExcludedDocs(excludedDocs, issueNumbersByPath)
}

/**
 * @param {string[]} relativePaths リポジトリ直下からのパス
 * @returns {Array<{ path: string, netCharacters: number }>} 正味の字数の多い順（同じ字数はパス順）
 */
function rankByNetCharacters(relativePaths) {
  return relativePaths
    .map((path) => ({
      path,
      netCharacters: countNetCharacters(readFileSync(join(repositoryRoot, path), 'utf8'))
    }))
    .sort((a, b) => b.netCharacters - a.netCharacters || a.path.localeCompare(b.path))
}

/**
 * @param {Array<{ path: string, netCharacters: number }>} remainingDocs 外した後の文書（字数の多い順）
 * @param {number} totalDocCount 並べた対象の本数
 */
function printTopDocs(remainingDocs, totalDocCount) {
  console.log(
    `正味の字数の上位${TOP_COUNT}（/halve-doc 用の Issue がある文書を除く。対象 ${totalDocCount}本）`
  )
  remainingDocs.slice(0, TOP_COUNT).forEach(({ path, netCharacters }, index) => {
    console.log(`${index + 1}. ${formatCharacters(netCharacters)} ${path}`)
  })
}

/**
 * @param {Array<{ path: string, netCharacters: number }>} excludedDocs 外した文書（字数の多い順）
 * @param {Map<string, number[]>} issueNumbersByPath 対象のパスから Issue 番号への対応
 */
function printExcludedDocs(excludedDocs, issueNumbersByPath) {
  console.log(`外した文書（/halve-doc 用の Issue がある。${excludedDocs.length}本）`)
  if (excludedDocs.length === 0) console.log('なし')
  for (const { path, netCharacters } of excludedDocs) {
    const issueReferences = issueNumbersByPath
      .get(path)
      .map((issueNumber) => `#${issueNumber}`)
      .join('・')
    console.log(`- ${formatCharacters(netCharacters)} ${path}（${issueReferences}）`)
  }
}

/**
 * @param {number} netCharacters 正味の字数
 * @returns {string} 3桁区切りの字数（例: `12,345字`）
 */
function formatCharacters(netCharacters) {
  return `${netCharacters.toLocaleString('en-US')}字`
}

/**
 * 正味の字数を返す。表の罫線行を除き、2つ以上続く空白を1つに詰め、行頭・行末の空白と改行を除いて数える。
 *
 * @param {string} markdownText Markdown の全文
 * @param {{ start: number, end: number }} [lineRange] 数える行範囲（1始まり・両端を含む）。省くと全体
 * @returns {number} 正味の字数
 */
function countNetCharacters(markdownText, lineRange) {
  const lines = markdownText.split('\n')
  const selectedLines = lineRange ? lines.slice(lineRange.start - 1, lineRange.end) : lines
  const netText = selectedLines
    .filter((line) => !TABLE_RULE_LINE.test(line))
    .map((line) =>
      line
        .replaceAll(WHITESPACE_RUN, ' ')
        .replace(LEADING_WHITESPACE, '')
        .replace(TRAILING_WHITESPACE, '')
    )
    .join('')
  return countCharacters(netText)
}

/**
 * `--lines` の値（`開始,終了`）を読む。
 *
 * @param {string} rawLineRange `--lines` の値
 * @returns {{ start: number, end: number }} 行範囲
 * @throws {BusinessError} 形が `開始,終了` でないか、開始が1未満か、開始が終了より後のとき
 */
function parseLineRange(rawLineRange) {
  const match = /^(\d+),(\d+)$/.exec(rawLineRange)
  const start = match ? Number(match[1]) : 0
  const end = match ? Number(match[2]) : 0
  if (start < 1 || end < start) {
    throw new BusinessError(
      `--lines は「開始,終了」の形で、1以上かつ開始≦終了にしてください: ${rawLineRange}`
    )
  }
  return { start, end }
}

/**
 * `--count` に渡されたファイルを読む。
 *
 * @param {string} targetPath 数えるファイルのパス
 * @returns {string} ファイルの中身
 * @throws {BusinessError} ファイルを読めないとき
 */
function readTargetFile(targetPath) {
  try {
    return readFileSync(targetPath, 'utf8')
  } catch (error) {
    throw new BusinessError(`--count のファイルを読めません: ${targetPath}`, { cause: error })
  }
}

/**
 * `/halve-doc` 用の Issue を open も closed も引き、対象のパスごとに Issue 番号を集める。
 *
 * @returns {Map<string, number[]>} 対象のパスから、Issue 番号（小さい順）への対応
 * @throws {TechnicalError} gh が失敗したとき、または取りこぼしうる件数が返ったとき
 */
function findHalveDocIssueNumbersByPath() {
  const issues = runJson('gh', [
    'issue',
    'list',
    '--state',
    'all',
    '--search',
    `"${HALVE_DOC_TITLE_MARKER}" in:title`,
    '--json',
    'number,title,body',
    '--limit',
    String(ISSUE_SEARCH_LIMIT)
  ])
  if (!Array.isArray(issues)) throw new TechnicalError('gh issue list の出力が配列ではありません')
  if (issues.length >= ISSUE_SEARCH_LIMIT) {
    throw new TechnicalError(
      `/halve-doc 用の Issue が ${ISSUE_SEARCH_LIMIT}件以上あり、取りこぼします`
    )
  }

  const issueNumbersByPath = new Map()
  for (const { number: issueNumber, title, body } of issues) {
    if (!title.includes(HALVE_DOC_TITLE_MARKER)) continue
    const targetPaths = new Set(
      [...(body ?? '').matchAll(HALVE_DOC_TARGET_PATTERN)].map((match) => match[1])
    )
    for (const targetPath of targetPaths) {
      issueNumbersByPath.set(targetPath, [
        ...(issueNumbersByPath.get(targetPath) ?? []),
        issueNumber
      ])
    }
  }
  for (const issueNumbers of issueNumbersByPath.values()) issueNumbers.sort((a, b) => a - b)
  return issueNumbersByPath
}
