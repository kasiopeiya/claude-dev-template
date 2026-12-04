#!/usr/bin/env node
// 責務: open な週次の文書点検 Issue が無いときだけ、その Issue を起票する。
//   起点は、実行結果コメントが付いた直近の週次 Issue の HEAD SHA から今回の HEAD までの変更にする（設計判断は
//   scripts/auto-programmer/README.md 「週次スクリプトが Issue を供給する」を参照）。載せるチェックは次の3つ。
//   - /doc-consistency：docs/ と .claude/ の Skill・agent・Rule とルートの CLAUDE.md（CHECK_TARGET_PATHS）の *.md が変わった週
//   - /slim-always-loaded-docs：毎回読まれる文書（ALWAYS_LOADED_DOC_PATHS）が /doc-consistency の対象に含まれる週
//   - /prune-docs：リポジトリが追跡する *.md のどれかが変わった週（起点の SHA が無い週は載せない）
//   ラベルの作成から起票まで自分で行い、呼び出し側の GitHub Actions
//   （.github/workflows/doc-consistency-weekly.yml）にはこのファイルを1回呼ぶことだけを残す
//   （判定に使うラベルと起票時に付けるラベルを分けて持つと、一致を呼び出し側の約束に頼ることになるため）。
//
// 使い方:
//   node scripts/ci/doc-audit-weekly-issue.mjs         起票したら、その URL を標準出力に返す。
//                                                     次のどちらかに当たるときは起票せず、その理由を標準出力に返す：
//                                                     open な週次 Issue がある／前回処理以降に Markdown の変更が無い

import { execFileSync } from 'child_process'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

import {
  GITHUB_ISSUE_BODY_MAX_LENGTH,
  PARALLEL_FLOW_NOTE,
  assertEmbeddablePaths,
  createIssue,
  ensureLabelExists,
  fetchIssueComments,
  hasOpenIssueWithLabel,
  listIssuesWithLabel
} from './weekly-issue-filing.mjs'
import { TechnicalError } from '../lib/errors.mjs'

// git はこのディレクトリを基準に実行する（カレントディレクトリに依存させない。
// 依存させると、リポジトリ直下以外から起動したとき走査範囲の変更が見つからず、黙って起票しない）
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const WEEKLY_ISSUE_LABEL = 'doc-audit-weekly'

// /doc-consistency の走査範囲。差分の起点を集める `git diff` のパスと、起点が無いときに Issue 本文へ書く
// 「全体」の表示が、ともにこの一覧になる（別々に持つと、広げたときに片方だけ漏れる）。
// /doc-consistency が実際に走査する範囲は doc-consistency-reviewer-agent.md の「走査範囲」が別に持つので、
// 変えるときは両方を直す。.claude/ の hooks・settings.json は文書ではないので入れない
const CHECK_TARGET_PATHS = [
  'docs',
  '.claude/skills',
  '.claude/agents',
  '.claude/rules',
  '.claude/rule-bodies',
  'CLAUDE.md'
]

// /prune-docs の対象。/prune-docs の「対象」節（リポジトリが追跡する *.md のすべて）と同じ範囲にする
const ALL_MARKDOWN_PATHSPECS = ['*.md']

// ディレクトリには末尾の `/` を付けて表示する（ファイルの CLAUDE.md には付けない）
const CHECK_TARGET_PATHS_LABEL = CHECK_TARGET_PATHS.map((path) =>
  path.endsWith('.md') ? `\`${path}\`` : `\`${path}/\``
).join('・')

// 毎回読まれる文書。減量チェックの対象にする候補で、/slim-always-loaded-docs の「対象」節（引数が無いときの既定と、
// CLAUDE.md が `@` で import する project-claude.md）と同じ一覧。変えるときは両方を直す。
// すべて CHECK_TARGET_PATHS の下に置く（外にあると、変わっても差分に出ず、載せる週が来ない）。
// assertAlwaysLoadedDocsAreScanned が起動時に確かめる
const ALWAYS_LOADED_DOC_PATHS = [
  'CLAUDE.md',
  'docs/project-context/project-claude.md',
  'docs/policy-hub.md',
  'docs/design-hub.md'
]

const DOC_CONSISTENCY_COMMAND_NAME = '/doc-consistency'
const SLIM_COMMAND_NAME = '/slim-always-loaded-docs'
const PRUNE_COMMAND_NAME = '/prune-docs'

const AI_FIXABLE_LABEL = 'ai-fixable'

/**
 * @typedef {{ kind: 'all' } | { kind: 'changedFiles', files: string[] } | { kind: 'none' }} DocConsistencyScope
 *   /doc-consistency の対象範囲。all は走査範囲の全体、changedFiles は変わったファイル（必ず1件以上）、none は載せない週
 */

/**
 * @typedef {object} WeeklyCheckScope 今回の週次 Issue に載せるチェックの対象範囲
 * @property {DocConsistencyScope} docConsistency /doc-consistency の対象範囲
 * @property {string | null} pruneBaseSha /prune-docs に渡す起点の SHA。null なら /prune-docs を載せない
 */

/**
 * @typedef {object} WeeklyCheck 週次 Issue に載せるチェック1つ分の、各節へ足す文言。各節は載せるチェックの文言を
 *   並べるだけにし、節ごとの文言を1か所に集めて、チェックの仕様が変わったときに直す場所をそのチェックを作る関数だけにする
 * @property {string} skillName 完了条件に書く Skill の名前（引数なし）
 * @property {string} command タスク一覧・対応方針・実装フローに書く、実行するコマンド
 * @property {string} titlePart 題に並べる、チェックの名前
 * @property {string} reason 「この変更が必要な理由」に足す段落
 * @property {string} approach 「対応方針」の採る案に足す文
 * @property {string} targets 「現状」に足す行（`- ` から始まる）
 * @property {string} flowKind 「実装フロー」の表の変更種別
 */

// タスク一覧・完了条件に書く見出しと、処理済みの週次 Issue を見分ける目印を1か所で持つ
// （ずれると処理済みの Issue が見つからず、毎回走査範囲の全体が起点に戻る）
const RESULT_COMMENT_HEADING = '## 実行結果'

// 公開リポジトリでは誰でもコメントできるため、権限を持つ人の実行結果コメントだけを「処理済み」の目印にする
const TRUSTED_AUTHOR_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

// renderCurrentStateSection が書き出す HEAD SHA の行から、次回の起点として読み戻すための書式（1か所にまとめ、書き出す側と読み戻す側がずれないようにする）
const HEAD_SHA_LINE_PREFIX = '起票時点の既定ブランチの HEAD は'
const HEAD_SHA_LINE_PATTERN = new RegExp(`${HEAD_SHA_LINE_PREFIX} \`([0-9a-f]{7,40})\``)

// 処理済みの週次 Issue を探して遡る最大件数。週次頻度なら約2年分で、これを超えて未処理のまま
// 閉じた Issue が続くと走査範囲の全体へ静かにフォールバックする
const WEEKLY_ISSUE_LOOKUP_LIMIT = 100

function main() {
  assertAlwaysLoadedDocsAreScanned()
  if (hasOpenIssueWithLabel(WEEKLY_ISSUE_LABEL)) {
    console.log('起票しない（open な週次 Issue が既にある）')
    return
  }
  ensureLabelExists({
    name: WEEKLY_ISSUE_LABEL,
    description: '週次の文書点検 Issue',
    color: '5319E7'
  })
  ensureLabelExists({
    name: AI_FIXABLE_LABEL,
    description: '問題と対応方針が一意に定まり、AIが単独で対応できるIssue',
    color: '0E8A16'
  })

  const headSha = getCurrentHeadSha()
  const scope = decideCheckScope(headSha)
  if (!scope) {
    console.log('起票しない（前回処理以降に Markdown の変更が無い）')
    return
  }
  const { title, body } = buildWeeklyIssue(headSha, scope)
  const issueUrl = createIssue({
    title,
    labelNames: [AI_FIXABLE_LABEL, WEEKLY_ISSUE_LABEL],
    body
  })
  console.log(issueUrl)
}

/**
 * 毎回読まれる文書がすべて走査範囲（`CHECK_TARGET_PATHS`）の下にあることを確かめる。
 *
 * 外にあると、その文書が変わっても走査範囲の差分に出ず、減量チェックを載せる週が静かに来なくなる。
 *
 * @returns {void}
 * @throws {TechnicalError} 走査範囲の外にある文書が `ALWAYS_LOADED_DOC_PATHS` にあるとき
 */
function assertAlwaysLoadedDocsAreScanned() {
  const unscannedPaths = ALWAYS_LOADED_DOC_PATHS.filter(
    (path) => !CHECK_TARGET_PATHS.some((target) => path === target || path.startsWith(`${target}/`))
  )
  if (unscannedPaths.length > 0) {
    throw new TechnicalError(
      `毎回読まれる文書が走査範囲の外にある（減量チェックを載せる週が来なくなる）: ${unscannedPaths.join('・')}`
    )
  }
}

/**
 * リポジトリのローカル HEAD の SHA を返す。
 *
 * @returns {string} コミット SHA
 */
function getCurrentHeadSha() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim()
}

/**
 * 今回の週次チェックの対象範囲を決める。
 *
 * 処理済みの週次 Issue が無い・本文から SHA を読み取れない・SHA がこのリポジトリに無い
 * （履歴の書き換えなど）場合は、/doc-consistency を走査範囲の全体にし、/prune-docs は載せない
 * （/prune-docs は起点が無いと動かない）。前回処理以降に Markdown の変更が無い場合は null を返し、
 * 起票しないと呼び出し側に判断させる。
 *
 * @param {string} headSha 今回のチェックの終点にする HEAD SHA
 * @returns {WeeklyCheckScope | null} 対象範囲
 * @throws {BusinessError} 変わったファイルのパスに、Issue 本文へ埋め込めない文字（改行など）があるとき
 */
function decideCheckScope(headSha) {
  const lastProcessedSha = findLastProcessedWeeklyIssueSha()
  if (!lastProcessedSha || !isCommitAvailable(lastProcessedSha)) {
    return { docConsistency: { kind: 'all' }, pruneBaseSha: null }
  }

  const changedMarkdownFiles = computeChangedMarkdownFilesBetween({
    fromSha: lastProcessedSha,
    toSha: headSha,
    pathspecs: ALL_MARKDOWN_PATHSPECS
  })
  if (changedMarkdownFiles.length === 0) return null

  const docConsistencyFiles = computeChangedMarkdownFilesBetween({
    fromSha: lastProcessedSha,
    toSha: headSha,
    pathspecs: CHECK_TARGET_PATHS
  })
  assertEmbeddablePaths(docConsistencyFiles)
  return {
    docConsistency:
      docConsistencyFiles.length === 0
        ? { kind: 'none' }
        : { kind: 'changedFiles', files: docConsistencyFiles },
    pruneBaseSha: lastProcessedSha
  }
}

/**
 * 直近で処理済み（信頼できる投稿者による `${RESULT_COMMENT_HEADING}` から始まるコメントが
 * 付いている）な週次 Issue の、起票時点の HEAD SHA を返す。
 *
 * 処理されずに閉じた週次 Issue（コメントが無いもの）は読み飛ばし、より古い Issue を見る。
 * 処理済みの週次 Issue が無い、または本文から SHA を読み取れない場合は null を返す。
 *
 * @returns {string | null} HEAD SHA。見つからなければ null
 */
function findLastProcessedWeeklyIssueSha() {
  const issues = listIssuesWithLabel({
    labelName: WEEKLY_ISSUE_LABEL,
    limit: WEEKLY_ISSUE_LOOKUP_LIMIT
  })
  issues.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

  for (const issue of issues) {
    if (!hasResultComment(issue.number)) continue
    const match = issue.body.match(HEAD_SHA_LINE_PATTERN)
    return match ? match[1] : null
  }
  return null
}

/**
 * 指定した週次 Issue に、信頼できる投稿者による `${RESULT_COMMENT_HEADING}` から始まる
 * コメントが付いているかを返す。
 *
 * @param {number} issueNumber Issue番号
 * @returns {boolean} 付いていれば true
 */
function hasResultComment(issueNumber) {
  return fetchIssueComments(issueNumber).some(
    (comment) =>
      TRUSTED_AUTHOR_ASSOCIATIONS.has(comment.authorAssociation) &&
      comment.body.trimStart().startsWith(RESULT_COMMENT_HEADING)
  )
}

/**
 * 指定した SHA がこのリポジトリのローカル履歴に存在するかを返す。
 *
 * @param {string} sha コミット SHA
 * @returns {boolean} 存在すれば true
 */
function isCommitAvailable(sha) {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repoRoot, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * 指定した2つの SHA の間で変わった、指定したパスの `*.md` の一覧を返す。
 * 削除されたファイルは除き、リネームは新しいパスにする。
 *
 * @param {{ fromSha: string, toSha: string, pathspecs: string[] }} diffRange
 *   fromSha: 起点にするコミット SHA / toSha: 終点にするコミット SHA / pathspecs: `git diff` に渡すパスの絞り込み
 * @returns {string[]} 変わった Markdown ファイルのパスの一覧
 */
function computeChangedMarkdownFilesBetween({ fromSha, toSha, pathspecs }) {
  // -z（NUL区切り）でないと、日本語などASCII外のパスが core.quotePath でクォートされ、
  // 拡張子判定（.endsWith('.md')）に一致しなくなる
  const nameStatusOutput = execFileSync(
    'git',
    ['diff', '--name-status', '-z', '-M', fromSha, toSha, '--', ...pathspecs],
    { cwd: repoRoot, encoding: 'utf8' }
  )
  const fields = nameStatusOutput.split('\0').filter((field) => field.length > 0)

  const changedFiles = []
  for (let fieldIndex = 0; fieldIndex < fields.length;) {
    const status = fields[fieldIndex]
    const isRenameOrCopy = status.startsWith('R') || status.startsWith('C')
    const pathFieldCount = isRenameOrCopy ? 2 : 1
    const path = fields[fieldIndex + pathFieldCount]
    fieldIndex += 1 + pathFieldCount

    if (status.startsWith('D')) continue
    if (path.endsWith('.md')) changedFiles.push(path)
  }
  return changedFiles
}

/**
 * 今回の週次 Issue の題と本文を組み立てる。本文の長さが GitHub の Issue 本文の上限を超える場合は、
 * /doc-consistency の対象範囲を走査範囲の全体に落として作り直す（題も、落とした後の対象範囲で決め直す）。
 * /prune-docs の起点は残す（ファイルの一覧を本文に書かないので、上限を超える原因にならない。
 * 外すと、その週の変更が次の週の起点より前になり、一度も見られずに残る）。
 *
 * @param {string} headSha 起票時点の HEAD の SHA
 * @param {WeeklyCheckScope} scope 対象範囲
 * @returns {{ title: string, body: string }} Issue の題と本文
 */
function buildWeeklyIssue(headSha, scope) {
  const weeklyIssue = renderWeeklyIssue(headSha, scope)
  if (weeklyIssue.body.length <= GITHUB_ISSUE_BODY_MAX_LENGTH) return weeklyIssue
  return renderWeeklyIssue(headSha, { ...scope, docConsistency: { kind: 'all' } })
}

/**
 * パスを、入れ子の箇条書き（2文字下げ）に整形する。
 *
 * @param {string[]} paths パスの一覧
 * @returns {string} 箇条書き
 */
function formatPathBulletList(paths) {
  return paths.map((path) => `  - \`${path}\``).join('\n')
}

/**
 * 今回の週次 Issue に載せるチェックを、載せる順に並べる。
 *
 * @param {WeeklyCheckScope} scope 対象範囲
 * @returns {WeeklyCheck[]} 載せるチェック。呼び出し側が null で起票をやめるので、必ず1件以上になる
 */
function buildWeeklyChecks(scope) {
  return [
    buildDocConsistencyCheck(scope.docConsistency),
    buildSlimCheck(decideSlimTargets(scope.docConsistency)),
    buildPruneCheck(scope.pruneBaseSha)
  ].filter((check) => check !== null)
}

/**
 * @param {DocConsistencyScope} docConsistencyScope /doc-consistency の対象範囲
 * @returns {WeeklyCheck | null} /doc-consistency の文言。載せない週は null
 */
function buildDocConsistencyCheck(docConsistencyScope) {
  if (docConsistencyScope.kind === 'none') return null
  const isWholeScope = docConsistencyScope.kind === 'all'
  const command = isWholeScope
    ? DOC_CONSISTENCY_COMMAND_NAME
    : `${DOC_CONSISTENCY_COMMAND_NAME} ${docConsistencyScope.files.join(' ')}`
  const targetDocs = isWholeScope
    ? `${CHECK_TARGET_PATHS_LABEL} の全体`
    : formatPathBulletList(docConsistencyScope.files)
  return {
    skillName: DOC_CONSISTENCY_COMMAND_NAME,
    command,
    titlePart: `文書横断の重複・矛盾チェック (${DOC_CONSISTENCY_COMMAND_NAME})`,
    reason: `docs/ 配下の文書と、.claude/ の Skill・agent・Rule と、ルートの CLAUDE.md は、差分レビューでは変更行しか見ないため、文書をまたぐ重複・矛盾を拾えない。
放置すると、劣化した文書を手本に AI が横展開し、重複・矛盾が加速度的に増える。`,
    approach: `\`${command}\` を実行し、下記の対象箇所を横断チェックする。`,
    targets: `- **対象箇所**：\n${targetDocs}`,
    flowKind: '定期チェックの実行'
  }
}

/**
 * 減量チェックの対象にする、毎回読まれる文書を決める。
 *
 * /doc-consistency が走査範囲の全体を対象にする週は（理由を問わず）`ALWAYS_LOADED_DOC_PATHS` のすべて、
 * 差分を対象にする週は変わったものだけにする。
 *
 * @param {DocConsistencyScope} docConsistencyScope /doc-consistency の対象範囲
 * @returns {string[]} 対象のパス。減量チェックを載せない週は空配列
 */
function decideSlimTargets(docConsistencyScope) {
  if (docConsistencyScope.kind === 'all') return ALWAYS_LOADED_DOC_PATHS
  if (docConsistencyScope.kind === 'none') return []
  return ALWAYS_LOADED_DOC_PATHS.filter((path) => docConsistencyScope.files.includes(path))
}

/**
 * @param {string[]} slimTargets 減量チェックの対象のパス。空配列なら載せない週
 * @returns {WeeklyCheck | null} 減量チェックの文言。載せない週は null
 */
function buildSlimCheck(slimTargets) {
  if (slimTargets.length === 0) return null
  const command = `${SLIM_COMMAND_NAME} ${slimTargets.join(' ')}`
  const targetPathsLabel = slimTargets.map((path) => `\`${path}\``).join('・')
  return {
    skillName: SLIM_COMMAND_NAME,
    command,
    titlePart: `毎回読まれる文書の減量チェック (${SLIM_COMMAND_NAME})`,
    reason: `毎回全文が読まれる文書のうち ${targetPathsLabel} が今回の対象に含まれるため、その減量チェックを載せている。
これらは文字数がそのまま毎回のコンテキスト消費になるため、変わった行だけでなく全文を見直す。`,
    approach: `\`${command}\` を実行し、毎回読まれる文書の減量候補を Issue に起票する（文書そのものは直さない）。`,
    targets: `- **減量チェックの対象**：\n${formatPathBulletList(slimTargets)}`,
    flowKind: '減量チェックの実行'
  }
}

/**
 * @param {string | null} pruneBaseSha /prune-docs に渡す起点の SHA。null なら載せない週
 * @returns {WeeklyCheck | null} /prune-docs の文言。載せない週は null
 */
function buildPruneCheck(pruneBaseSha) {
  if (!pruneBaseSha) return null
  // ファイルの一覧は渡さない（/prune-docs が起点から変わった *.md を自分で集める。渡すと本文が長くなり、上限を超えうる）
  const command = `${PRUNE_COMMAND_NAME} ${pruneBaseSha}`
  return {
    skillName: PRUNE_COMMAND_NAME,
    command,
    titlePart: `変わった文書の要らない記述の洗い出し (${PRUNE_COMMAND_NAME})`,
    reason: `文書は足されるばかりで、毎回読まれる文書のほかには、要らない記述を削る候補を出す点検が無い。前回処理した週次 Issue 以降に変わった Markdown の追加行を見て、要らない記述を拾う。`,
    approach: `\`${command}\` を実行し、起点から変わった Markdown の要らない記述を、削除の候補として Issue に起票する（文書そのものは直さない）。`,
    targets: `- **要らない記述を拾う対象**：\`${pruneBaseSha}\` から HEAD までに変わった、リポジトリが追跡する \`*.md\` の追加行`,
    flowKind: '削除候補の洗い出し'
  }
}

/**
 * 週次 Issue の題と本文を描画する。
 *
 * @param {string} headSha 起票時点の HEAD の SHA
 * @param {WeeklyCheckScope} scope 対象範囲
 * @returns {{ title: string, body: string }} Issue の題と本文
 */
function renderWeeklyIssue(headSha, scope) {
  const checks = buildWeeklyChecks(scope)
  return {
    // 題から、どのチェックが載る週かが分かるようにする
    title: `週次: ${checks.map((check) => check.titlePart).join(' と ')}`,
    body: [
      renderReasonSection(checks),
      renderApproachSection(checks),
      renderTaskSection(checks),
      renderCompletionSection(checks),
      renderCurrentStateSection({ headSha, checks }),
      renderImplementationFlowSection(checks),
      renderBlockerSection()
    ].join('\n\n')
  }
}

/**
 * @param {WeeklyCheck[]} checks 載せるチェック
 * @returns {string} 「この変更が必要な理由」の節
 */
function renderReasonSection(checks) {
  return `## この変更が必要な理由

このIssueは、差分レビューでは拾えない文書の劣化を週1回拾うために自動起票された定期チェックである。

${checks.map((check) => check.reason).join('\n\n')}`
}

/**
 * @param {WeeklyCheck[]} checks 載せるチェック
 * @returns {string} 「対応方針」の節
 */
function renderApproachSection(checks) {
  return `## 対応方針

**採る案**：${checks.map((check) => check.approach).join('')}

**根拠**：このIssueは定期チェックとして自動起票されたものであり、対応方針は起票時点で固定されている。

**却下した案**：なし（自動起票のため、この Issue 自体に案の比較は無い）。`
}

/**
 * @param {WeeklyCheck[]} checks 載せるチェック
 * @returns {string} 「タスク一覧」の節
 */
function renderTaskSection(checks) {
  const taskLines = checks.map((check) => `- [ ] \`${check.command}\` を実行する`).join('\n')
  const perCheckNote = checks.length > 1 ? '。チェックごとに分けて書く' : ''
  return `## タスク一覧

${taskLines}
- [ ] 実行結果を \`${RESULT_COMMENT_HEADING}\` から始まるコメントとして残す（起票した Issue の番号。0件なら「0件」と書く${perCheckNote}）`
}

/**
 * @param {WeeklyCheck[]} checks 載せるチェック
 * @returns {string} 「完了条件」の節
 */
function renderCompletionSection(checks) {
  const perCheckLines = checks
    .map(
      (check) =>
        `- [ ] \`${check.skillName}\` の結果（起票した Issue の番号、または「該当なし」）が、そのコメントに書かれている`
    )
    .join('\n')
  return `## 完了条件

- [ ] \`${RESULT_COMMENT_HEADING}\` から始まるコメントが残っている
${perCheckLines}`
}

/**
 * @param {{ headSha: string, checks: WeeklyCheck[] }} sectionInputs
 *   headSha: 起票時点の HEAD の SHA / checks: 載せるチェック
 * @returns {string} 「現状」の節
 */
function renderCurrentStateSection({ headSha, checks }) {
  return `## 現状

${checks.map((check) => check.targets).join('\n')}
- **確認済み**：${HEAD_SHA_LINE_PREFIX} \`${headSha}\`
- **未確認**：なし
- **却下した案**：なし`
}

/**
 * @param {WeeklyCheck[]} checks 載せるチェック
 * @returns {string} 「実装フロー（使用するSkill）」の節
 */
function renderImplementationFlowSection(checks) {
  // 順はすべて 1 にする。どのチェックも互いの出力を使わず、Issue を起票するだけで文書を編集しない
  const flowRows = checks
    .map((check) => `| 1   | ${check.flowKind} | \`${check.command}\` |`)
    .join('\n')
  const flowNote = checks.length > 1 ? `\n${PARALLEL_FLOW_NOTE}\n` : ''
  return `## 実装フロー（使用するSkill）
${flowNote}
| 順  | 変更種別         | 使用Skill             |
| --- | ---------------- | ---------------------- |
${flowRows}`
}

/**
 * @returns {string} 「ブロッカー」の節（末尾の改行を含む）
 */
function renderBlockerSection() {
  return `## ブロッカー

なし（すぐ着手できる）
`
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
