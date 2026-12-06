#!/usr/bin/env node
// 責務: 起票を取りやめた人間の指摘を、この端末のログに1行ずつ足すことと、全行を出すことのみを担う。
//   `/quick-issue`「人間の指摘を過去の指摘と照合する」が、取りやめるときに `add` を、照合するときに `list` を打つ。
//
// 設計意図（WHY）:
// - 置き場は Claude Code の設定ディレクトリ（既定は ~/.claude）の下の `human-correction/<リポジトリ名>.log` にする。
//   作業フォルダ（元のフォルダと固定の worktree）と Auto Programmer の別 clone のどれから打っても、同じファイルを引くため。
//   リポジトリ直下はフォルダごとに割れ、`.git/` の下は別 clone から見えない。git で追跡しないので、他の人の指摘も見えない
// - `<リポジトリ名>` は origin の URL の末尾から求め、フォルダ名は使わない。フォルダ名は worktree
//   （claude-dev-template-worktree-1）や2つ目の clone（claude-dev-template-2）で変わり、ログが割れる
// - 1行は `<日付><タブ><発言の原文>` だけにし、項目名を書かない。照合に要るのはこの2つで、ホーム配下は消されずに
//   残り続けるので、大きくしない。発言の中の改行とタブは空白に置き換え、1行・2項目の形を崩さない
// - 行は消さず、追記だけにする。起票した後に行を消すと、`/issue-check` の監査が照合を打ち直したときに、
//   「再発した」の根拠の行が出ない。人間が行を手で消せば、その指摘は照合から外れる
// - 書くのはこのスクリプトだけにする。AI が手順のシェル（`printf … >> <ログ>`）で書くと、リポジトリ名を毎回埋めることになり、
//   発言に `'` が入るとコマンドが壊れる
// - `add` は発言を標準入力から読む。シェルの引数で受けると、呼ぶ側が発言をコマンドに埋め込むことになり、
//   二重引用符の中の `` ` ``・`$(...)` が展開されて発言の一部が実行される。引用符付きのヒアドキュメント（`<<'EOF'`）なら何も展開されない
// - 足す前に、ファイルが改行で終わっていなければ改行を補う。人間が行を手で消すと末尾の改行が落ちうり、
//   そのまま足すと2件が1行につながる
//
// 使い方:
//   npm run --silent human-correction-log -- add <<'EOF'   # ログに1行足す（発言は次の行から書き、EOF の行で閉じる）
//   <人間の発言>
//   EOF
//   npm run --silent human-correction-log -- list          # 全行を出す（ログが無ければ何も出さない）

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { BusinessError, TechnicalError } from './lib/errors.mjs'
import { isExecutedDirectly } from './lib/isExecutedDirectly.mjs'
import { resolveClaudeConfigDirectory } from './liveClaudeSessions.mjs'
import { runCommand } from './runCommand.mjs'

const USAGE = [
  '使い方:',
  "  npm run --silent human-correction-log -- add <<'EOF'",
  '  <人間の発言>',
  '  EOF',
  '  npm run --silent human-correction-log -- list'
].join('\n')

/**
 * origin の URL の末尾から、リポジトリ名を求める。
 *
 * https（`https://github.com/owner/name.git`）と ssh（`git@github.com:owner/name.git`）のどちらの形も受ける。
 *
 * @param {string} originUrl origin の URL
 * @returns {string} リポジトリ名（例：`claude-dev-template`）
 * @throws {TechnicalError} URL の末尾からリポジトリ名を取り出せないとき
 */
function extractRepositoryNameFromOriginUrl(originUrl) {
  const name = originUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .at(-1)
  if (!name) {
    // URL そのものは出さない（https://user:token@... のように認証情報を含みうるため）
    throw new TechnicalError('origin の URL の末尾から、リポジトリ名を取り出せませんでした')
  }
  return name
}

/**
 * ログのパスを決める。
 *
 * @param {NodeJS.ProcessEnv} env 環境変数（`CLAUDE_CONFIG_DIR` で設定ディレクトリを変えられる）
 * @param {string} originUrl origin の URL
 * @returns {string} ログの絶対パス
 */
function resolveLogFilePath(env, originUrl) {
  return join(
    resolveClaudeConfigDirectory(env),
    'human-correction',
    `${extractRepositoryNameFromOriginUrl(originUrl)}.log`
  )
}

/**
 * ログに足す1行を作る。
 *
 * @param {Date} now いまの時刻（日付は端末のタイムゾーンで取る）
 * @param {string} statement 人間の発言の原文
 * @returns {string} `<YYYY-MM-DD><タブ><発言>`（末尾の改行は含まない）
 * @throws {BusinessError} 発言が空のとき
 */
function formatLogLine(now, statement) {
  const singleLine = statement.replace(/[\r\n\t]+/g, ' ').trim()
  if (!singleLine) {
    throw new BusinessError(`足す発言が空です\n${USAGE}`)
  }
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-')
  return `${date}\t${singleLine}`
}

/**
 * ログに1行足す。ファイルが改行で終わっていなければ、先に改行を補う。
 *
 * @param {string} logFilePath ログの絶対パス
 * @param {string} statement 人間の発言の原文
 * @returns {void}
 * @throws {BusinessError} 発言が空のとき
 */
function appendLogLine(logFilePath, statement) {
  const line = formatLogLine(new Date(), statement)
  mkdirSync(dirname(logFilePath), { recursive: true })
  const existingLog = existsSync(logFilePath) ? readFileSync(logFilePath, 'utf8') : ''
  const separator = existingLog === '' || existingLog.endsWith('\n') ? '' : '\n'
  appendFileSync(logFilePath, `${separator}${line}\n`)
}

/**
 * ログの全行を標準出力に出す。ログが無ければ何も出さない。
 *
 * @param {string} logFilePath ログの絶対パス
 * @returns {void}
 */
function printLog(logFilePath) {
  if (existsSync(logFilePath)) {
    process.stdout.write(readFileSync(logFilePath, 'utf8'))
  }
}

/**
 * 引数に従って、標準入力の発言をログに1行足すか、全行を出す。
 *
 * @param {string[]} args コマンドライン引数（`add` か `list` の1つだけ）
 * @returns {void}
 * @throws {BusinessError} 引数が使い方に合わないとき・足す発言が空のとき
 * @throws {TechnicalError} origin の URL を引けないとき・URL からリポジトリ名を取り出せないとき
 */
function runCli(args) {
  const [subcommand, ...extraArgs] = args
  if ((subcommand !== 'add' && subcommand !== 'list') || extraArgs.length > 0) {
    throw new BusinessError(USAGE)
  }
  const logFilePath = resolveLogFilePath(
    process.env,
    runCommand('git', ['remote', 'get-url', 'origin'])
  )
  if (subcommand === 'add') {
    appendLogLine(logFilePath, readFileSync(0, 'utf8'))
    return
  }
  printLog(logFilePath)
}

if (isExecutedDirectly(import.meta.url)) {
  try {
    runCli(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
