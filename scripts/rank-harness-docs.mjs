#!/usr/bin/env node
// 責務: ハーネス部品（Skill・SubAgent・Rule・Policy の Markdown）の正味の字数を数える。
//   引数が無ければ、全部品を字数の多い順に並べ、`/halve-doc` 用の Issue がある文書を外した上位と、外した文書（Issue 番号つき）を出す。
//   ただし、Issue を閉じてから RETURN_WAIT_DAYS 日以上たち、字数が閉じた時の RETURN_GROWTH_RATIO 倍以上に増えた文書は、`復帰` の印を付けて上位の候補に戻す。
//   各行には、会話記録から数えた直近の読み込み回数を添える。
//   `--count` でパスを渡せば、その文書（`--lines` があればその行範囲）の正味の字数だけを出す（`/halve-doc` 手順1が使う）。
//
// 設計意図（WHY）:
// - 数える処理をスクリプトに置く。字数は誰が打っても同じでなければならず、AI がその場で式を組むと打つたびにぶれる（#2296）。
//   週次の選定と `/halve-doc` 手順1が同じ関数で数えるので、式は1か所に保たれる。
// - 正味の字数は、UTF-8 ロケールで打った次の式と同じ数え方にする。この式で数えた過去の記録と比べられるようにするため。
//     sed -E '/^\|[-|: ]+\|$/d; s/[[:space:]]{2,}/ /g; s/^[[:space:]]//; s/[[:space:]]$//' | tr -d '\n' | wc -m
//   罫線行は詰める前の行で判定する（字下げした罫線行は sed でも消えない）。行頭・行末は1文字だけ削る（詰めた後なので足りる）。
// - `/halve-doc` 用の Issue がある文書を外す処理もスクリプトに置く。AI に文章で外させると、退けた候補を再び起票した（#2063）。
//   open の Issue がある文書は必ず外す。closed だけの文書も、上の「責務」の条件を満たすまでは外す。すぐ戻すと、削り終えた文書がまた選ばれる。
//   gh が失敗したら止める。外す文書が無いものとして続けると、削り中の文書が上位に出る。
// - 日数だけでは戻さない。削り終えた文書が上位を占め、人間が「残す」と決めた行の判断を繰り返させる（#2564）。
//   閉じた理由（COMPLETED・NOT_PLANNED）では分けない。見送った文書も、太れば見送った時と前提が変わっている。
// - 閉じた時の字数は、その文書を変えたコミットのうち、閉じた時刻より前の最後のものから数える。`main` の履歴を閉じた時刻で切ると、
//   Issue を閉じた後にマージされた削減を拾えない（#2250 では、削る前の字数が返った）。
//   数えられないときは外したままにし、「閉じた時の字数不明」と出す。増えたと確かめられない文書を戻さず、失敗も隠さないため。
// - Issue の見分け方は、タイトルが `/halve-doc で` を含み、本文に `/halve-doc <対象のパス>` を持つこと。
//   GitHub の検索は語に区切って当てるので、検索で絞った後にタイトルを文字列で当て直す。
//   GitHub の検索は1000件までしか返さないので、上限に届いたら取りこぼしとして止める。
// - 読み込み回数は、選ぶ AI が参考にする値で、順位には使わない（#2297）。順位を字数×回数にすると、
//   app/・infra/ が空のこのリポジトリでは、利用先でよく読まれるコード用の文書が選ばれなくなる。
// - 会話記録の読み方は liveClaudeSessions.mjs に任せ、ここでは projects のパスを組み立てない。形式は Claude Code の版で変わりうるので、
//   直す場所を1つにする（4007b18d）。ここが持つのは、同じリポジトリの見分け・期間の絞り込み・文書の種類ごとの数え方である。
// - 同じリポジトリかは、記録の cwd で引いた origin を、いまのリポジトリの origin と比べて見分ける。利用先も同じ相対パスの文書を持つので、
//   パスだけでは混ざる。cwd が消えた記録は見分けられないので数えない。
// - 会話記録のフォルダを読めない端末では、回数を「不明」と出して続ける。端末の違いで週次の選定を止めないため。
// - 数える期間（READ_COUNT_PERIOD_DAYS）は、Claude Code が会話記録を消すまでの日数（設定 cleanupPeriodDays。既定30日）より短くする。
//   利用者がこの設定を期間より短くすると、消えた分だけ少なく数え、「不明」とは出ない。
// - 文書の種類ごとに、並べる範囲（pathspec）と数え方を HARNESS_DOC_KINDS の1行にまとめる。分けて持つと、種類を足したときに
//   数え方だけ漏れ、読まれていても「0回」と出る。
//
// 使い方:
//   npm run --silent rank-harness-docs                                        字数の上位と、外した文書を出す
//   npm run --silent rank-harness-docs -- --count <パス> [--lines 開始,終了]   正味の字数だけを出す（行範囲は1始まりで両端を含む）

import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { runCapture, runJson } from './auto-programmer/shell.mjs'
import { countCharacters } from './ci/count-characters.mjs'
import { listWorkingTreeFiles } from './ci/list-working-tree-files.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'
import {
  readTranscriptDocumentReferences,
  resolveClaudeConfigDirectory
} from './liveClaudeSessions.mjs'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const TOP_COUNT = 10
const READ_COUNT_PERIOD_DAYS = 28
const RETURN_WAIT_DAYS = 60
const RETURN_GROWTH_RATIO = 1.1
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000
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

// 並べる対象と、読み込みの数え方。範囲は #2247 の選定で数えた範囲と同じ。`:(glob)` を付けないと、git の `*` が `/` にも当たり、下の階層まで拾う。
// referenceKind は数える手がかりの種類（liveClaudeSessions.mjs の TranscriptDocumentReference）。
// Skill と SubAgent は起動（Skill は Skill ツールと `/コマンド`）、Rule は読み込み（nested_memory）、Rule の本体と Policy は Read で数える。
// toDocPath は手がかりを数える先の文書のパスに直し、この種類に当たらなければ undefined を返す
const HARNESS_DOC_KINDS = [
  {
    pathspec: ':(glob).claude/skills/*/SKILL.md',
    referenceKind: 'skill',
    toDocPath: (skillName) => `.claude/skills/${skillName}/SKILL.md`
  },
  {
    pathspec: ':(glob).claude/agents/*/*.md',
    referenceKind: 'subagent',
    toDocPath: (agentType) => `.claude/agents/${agentType}/${agentType}.md`
  },
  {
    pathspec: ':(glob).claude/rules/*.md',
    referenceKind: 'nestedMemory',
    toDocPath: (absolutePath, recordRepositoryRoot) =>
      toRepositoryRelativePathUnder({
        absolutePath,
        recordRepositoryRoot,
        directory: '.claude/rules/'
      })
  },
  {
    pathspec: ':(glob).claude/rule-bodies/*.md',
    referenceKind: 'read',
    toDocPath: (absolutePath, recordRepositoryRoot) =>
      toRepositoryRelativePathUnder({
        absolutePath,
        recordRepositoryRoot,
        directory: '.claude/rule-bodies/'
      })
  },
  {
    pathspec: ':(glob)docs/policy/*.md',
    referenceKind: 'read',
    toDocPath: (absolutePath, recordRepositoryRoot) =>
      toRepositoryRelativePathUnder({
        absolutePath,
        recordRepositoryRoot,
        directory: 'docs/policy/'
      })
  }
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
    printRanking(resolveClaudeConfigDirectory(process.env))
    return
  }
  const lineRange = options.lines === undefined ? undefined : parseLineRange(options.lines)
  console.log(countNetCharacters(readTargetFile(options.count), lineRange))
}

/**
 * 字数の上位と、外した文書を出す。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @throws {TechnicalError} gh が失敗したとき
 */
function printRanking(configDirectory) {
  const halveDocIssuesByPath = findHalveDocIssuesByPath()
  const readCountOf = countDocumentReads(configDirectory)
  const rankedDocs = rankByNetCharacters(
    listWorkingTreeFiles(
      repositoryRoot,
      HARNESS_DOC_KINDS.map(({ pathspec }) => pathspec)
    )
  ).map((doc) => ({
    ...doc,
    readCount: readCountOf(doc.path),
    ...judgeExclusion(doc, halveDocIssuesByPath.get(doc.path) ?? [])
  }))
  printTopDocs(
    rankedDocs.filter(({ isExcluded }) => !isExcluded),
    rankedDocs.length
  )
  console.log('')
  printExcludedDocs(
    rankedDocs.filter(({ isExcluded }) => isExcluded),
    halveDocIssuesByPath
  )
}

/**
 * 文書を候補から外すか、戻すかを決める。
 *
 * @param {{ path: string, netCharacters: number }} doc 文書のパスと、いまの正味の字数
 * @param {HalveDocIssue[]} issues その文書の `/halve-doc` 用の Issue。無ければ空配列
 * @returns {ExclusionJudgment} 判定
 */
function judgeExclusion({ path, netCharacters }, issues) {
  if (issues.length === 0) return { isExcluded: false }
  if (issues.some(({ state }) => state === 'OPEN')) return { isExcluded: true }

  const lastClosedIssue = issues.reduce((latest, issue) =>
    Date.parse(issue.closedAt) > Date.parse(latest.closedAt) ? issue : latest
  )
  const elapsedMs = Date.now() - Date.parse(lastClosedIssue.closedAt)
  if (elapsedMs < RETURN_WAIT_DAYS * MILLISECONDS_PER_DAY) return { isExcluded: true }

  const netCharactersAtClose = countNetCharactersAt(path, lastClosedIssue.closedAt)
  if (netCharactersAtClose === undefined) {
    return { isExcluded: true, isCharactersAtCloseUnknown: true }
  }
  // 掛け算で比べると、小数の誤差でちょうど境界の字数が外れる（10000 * 1.1 は 11000 を超える）
  return netCharacters / netCharactersAtClose >= RETURN_GROWTH_RATIO
    ? { isExcluded: false, returnedFromIssueNumber: lastClosedIssue.number }
    : { isExcluded: true }
}

/**
 * ある時刻での文書の正味の字数を、git の履歴から数える。
 *
 * @param {string} docPath リポジトリ直下からのパス
 * @param {string} timestamp 時刻（ISO 8601）
 * @returns {number | undefined} 正味の字数。その時刻より前のコミットが無い、または中身を取り出せないときは undefined
 */
function countNetCharactersAt(docPath, timestamp) {
  const commitHash = readGitOutput(repositoryRoot, [
    'log',
    '-1',
    `--before=${timestamp}`,
    '--format=%H',
    '--',
    docPath
  ])
  if (!commitHash) return undefined
  // readGitOutput が落とす前後の空白は、正味の字数に数えないので結果は変わらない
  const markdownText = readGitOutput(repositoryRoot, ['show', `${commitHash}:${docPath}`])
  return markdownText === undefined ? undefined : countNetCharacters(markdownText)
}

/**
 * 直近 READ_COUNT_PERIOD_DAYS 日に、このリポジトリの会話記録で各文書が読み込まれた回数を数える。
 * 数え方は文書の種類ごとに決める（HARNESS_DOC_KINDS）。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @returns {(docPath: string) => number | undefined} リポジトリ直下からのパスを受け、回数を返す関数。
 *   読まれていない文書は 0。会話記録のフォルダを読めない、またはこのリポジトリの origin を引けないときは、常に undefined
 */
function countDocumentReads(configDirectory) {
  const since = Date.now() - READ_COUNT_PERIOD_DAYS * MILLISECONDS_PER_DAY
  const references = readTranscriptDocumentReferences({ configDirectory, since })
  const repositoryOrigin = readGitOutput(repositoryRoot, ['remote', 'get-url', 'origin'])
  if (references === undefined || repositoryOrigin === undefined) return () => undefined

  const repositoryRootByCwd = new Map()
  const findSameRepositoryRoot = (cwd) => {
    if (!repositoryRootByCwd.has(cwd)) {
      const isSameRepository =
        readGitOutput(cwd, ['remote', 'get-url', 'origin']) === repositoryOrigin
      repositoryRootByCwd.set(
        cwd,
        isSameRepository ? readGitOutput(cwd, ['rev-parse', '--show-toplevel']) : undefined
      )
    }
    return repositoryRootByCwd.get(cwd)
  }

  const readCounts = new Map()
  for (const reference of references) {
    const recordRepositoryRoot = findSameRepositoryRoot(reference.cwd)
    if (recordRepositoryRoot === undefined) continue
    const docPath = resolveCountedDocPath(reference, recordRepositoryRoot)
    if (docPath !== undefined) readCounts.set(docPath, (readCounts.get(docPath) ?? 0) + 1)
  }
  return (docPath) => readCounts.get(docPath) ?? 0
}

/**
 * 手がかりを、数える先の文書のパスに直す。数え方は HARNESS_DOC_KINDS が決める。
 *
 * @param {import('./liveClaudeSessions.mjs').TranscriptDocumentReference} reference 手がかり
 * @param {string} recordRepositoryRoot 記録の cwd が属するリポジトリの最上位
 * @returns {string | undefined} リポジトリ直下からのパス。数える種類に当たらなければ undefined
 */
function resolveCountedDocPath({ kind, target }, recordRepositoryRoot) {
  return HARNESS_DOC_KINDS.filter(({ referenceKind }) => referenceKind === kind)
    .map(({ toDocPath }) => toDocPath(target, recordRepositoryRoot))
    .find((docPath) => docPath !== undefined)
}

/**
 * @param {{ absolutePath: string, recordRepositoryRoot: string, directory: string }} params
 *   absolutePath: 記録されたファイルの絶対パス / recordRepositoryRoot: リポジトリの最上位 /
 *   directory: 当てるディレクトリ（リポジトリ直下からの `/` 区切り。末尾に `/` を付ける）
 * @returns {string | undefined} `/` 区切りのリポジトリ直下からのパス。directory の外なら undefined
 */
function toRepositoryRelativePathUnder({ absolutePath, recordRepositoryRoot, directory }) {
  const relativePath = relative(recordRepositoryRoot, absolutePath)
  // 外かどうかの判定は liveClaudeSessions.mjs の isWorkingDirectoryInside と同じ式にそろえる
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    return undefined
  }
  const docPath = relativePath.split(sep).join('/')
  return docPath.startsWith(directory) ? docPath : undefined
}

/**
 * @param {string} directoryPath git を打つディレクトリ
 * @param {string[]} args git の引数
 * @returns {string | undefined} 前後の空白を除いた標準出力。失敗した・ディレクトリが無いときは undefined
 */
function readGitOutput(directoryPath, args) {
  try {
    const { exitCode, stdout } = runCapture('git', ['-C', directoryPath, ...args])
    return exitCode === 0 ? stdout.trim() : undefined
  } catch {
    return undefined
  }
}

/**
 * @typedef {{ number: number, state: 'OPEN' | 'CLOSED', closedAt: string | null }} HalveDocIssue
 *   closedAt は閉じた時刻（ISO 8601）。open なら null
 */

/**
 * @typedef {{ isExcluded: boolean, returnedFromIssueNumber?: number, isCharactersAtCloseUnknown?: boolean }} ExclusionJudgment
 *   returnedFromIssueNumber は、戻した文書だけが持つ、最後に閉じた Issue の番号。
 *   isCharactersAtCloseUnknown は、閉じた時の字数を数えられずに外したときだけ true
 */

/**
 * @typedef {{ path: string, netCharacters: number, readCount: number | undefined } & ExclusionJudgment} RankedDoc
 *   readCount は直近 READ_COUNT_PERIOD_DAYS 日の読み込み回数。数えられなければ undefined
 */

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
 * @param {RankedDoc[]} remainingDocs 外した後の文書（字数の多い順）
 * @param {number} totalDocCount 並べた対象の本数
 */
function printTopDocs(remainingDocs, totalDocCount) {
  console.log(
    `正味の字数の上位${TOP_COUNT}（/halve-doc 用の Issue がある文書を除く。「復帰」は、Issue を閉じて${RETURN_WAIT_DAYS}日以上たち、閉じた時の${RETURN_GROWTH_RATIO}倍以上に増えた文書。対象 ${totalDocCount}本。読み込みは直近${READ_COUNT_PERIOD_DAYS}日）`
  )
  remainingDocs.slice(0, TOP_COUNT).forEach((doc, index) => {
    const returnMark =
      doc.returnedFromIssueNumber === undefined ? '' : `（復帰：#${doc.returnedFromIssueNumber}）`
    console.log(
      `${index + 1}. ${formatCharacters(doc.netCharacters)} ${doc.path} ${formatReadCount(doc.readCount)}${returnMark}`
    )
  })
}

/**
 * @param {RankedDoc[]} excludedDocs 外した文書（字数の多い順）
 * @param {Map<string, HalveDocIssue[]>} halveDocIssuesByPath 対象のパスから Issue への対応
 */
function printExcludedDocs(excludedDocs, halveDocIssuesByPath) {
  console.log(
    `外した文書（/halve-doc 用の Issue があり、「復帰」の条件を満たさない。${excludedDocs.length}本）`
  )
  if (excludedDocs.length === 0) console.log('なし')
  for (const { path, netCharacters, readCount, isCharactersAtCloseUnknown } of excludedDocs) {
    const issueReferences = halveDocIssuesByPath
      .get(path)
      .map((issue) => `#${issue.number}`)
      .join('・')
    const unknownMark = isCharactersAtCloseUnknown ? '。閉じた時の字数不明' : ''
    console.log(
      `- ${formatCharacters(netCharacters)} ${path} ${formatReadCount(readCount)}（${issueReferences}${unknownMark}）`
    )
  }
}

/**
 * @param {number | undefined} readCount 読み込み回数。数えられなければ undefined
 * @returns {string} 3桁区切りの回数（例: `読み込み1,234回`）。数えられなければ `読み込み不明`
 */
function formatReadCount(readCount) {
  return readCount === undefined ? '読み込み不明' : `読み込み${readCount.toLocaleString('en-US')}回`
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
 * `/halve-doc` 用の Issue を open も closed も引き、対象のパスごとに集める。
 *
 * @returns {Map<string, HalveDocIssue[]>} 対象のパスから、Issue（番号の小さい順）への対応
 * @throws {TechnicalError} gh が失敗したとき、または取りこぼしうる件数が返ったとき
 */
function findHalveDocIssuesByPath() {
  const issues = runJson('gh', [
    'issue',
    'list',
    '--state',
    'all',
    '--search',
    `"${HALVE_DOC_TITLE_MARKER}" in:title`,
    '--json',
    'number,title,body,state,closedAt',
    '--limit',
    String(ISSUE_SEARCH_LIMIT)
  ])
  if (!Array.isArray(issues)) throw new TechnicalError('gh issue list の出力が配列ではありません')
  if (issues.length >= ISSUE_SEARCH_LIMIT) {
    throw new TechnicalError(
      `/halve-doc 用の Issue が ${ISSUE_SEARCH_LIMIT}件以上あり、取りこぼします`
    )
  }

  const issuesByPath = new Map()
  for (const { number, title, body, state, closedAt } of issues) {
    if (!title.includes(HALVE_DOC_TITLE_MARKER)) continue
    const targetPaths = new Set(
      [...(body ?? '').matchAll(HALVE_DOC_TARGET_PATTERN)].map((match) => match[1])
    )
    for (const targetPath of targetPaths) {
      issuesByPath.set(targetPath, [
        ...(issuesByPath.get(targetPath) ?? []),
        { number, state, closedAt }
      ])
    }
  }
  for (const docIssues of issuesByPath.values()) docIssues.sort((a, b) => a.number - b.number)
  return issuesByPath
}
