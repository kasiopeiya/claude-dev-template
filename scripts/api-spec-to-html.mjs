#!/usr/bin/env node
// 責務: OpenAPI の YAML を検査し、規格に合うものだけを、元のフォルダの tmp/api-spec-to-html/ に1枚の HTML として書き出すことだけを担う。
//   検査と HTML の作成は @redocly/cli に任せる。
//
// 設計意図（WHY）:
// - HTML を作る前に検査する。`redocly build-docs` は、`responses` を `respones` と打ち間違えた YAML でも終了コード 0 で終わり、
//   応答の欄が消えた HTML を作る。読み手は、それを正しい仕様だと思って読んでしまう。
// - 検査は、規格に反するかだけを見る `spec` を使う。既定の `recommended` は、`security`（認証の指定）を書いていないだけの
//   正しい YAML もエラーにする。
// - 描画用の JavaScript は HTML に埋め込む（--inlineBundle）。埋め込まないと、開くたびに外から取るので、
//   プロキシで止まる所では読めない。
// - 出力先は、元のフォルダ（`git worktree list` の1行目）の tmp/api-spec-to-html/（git 管理外）。worktree に出すと、人間が見に行けない。
//   tmp/ の直下に出すと、人間が置いた同じ名前の HTML を消しうる。
// - 前回の HTML は、検査の前に消す。残すと、検査に落ちた YAML の古い HTML を、いまの仕様だと思って読みうる。
// - redocly は、`npx` でなく node で起動する。Windows の `npx` は `.cmd` で、シェルなしには起動できない。
//
// 使い方: npm run --silent api-spec-to-html -- <OpenAPI の YAML のパス>

import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveCommandLinePath } from './lib/commandLinePath.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'
import { runCommand } from './runCommand.mjs'

const NPM_SCRIPT_NAME = 'api-spec-to-html'
const OUTPUT_DIRECTORY_IN_ORIGINAL_FOLDER = path.join('tmp', 'api-spec-to-html')
// redocly lint は、YAML の誤りを 1、設定の誤りなど redocly 側の故障を 2 で返す
const LINT_PROBLEM_EXIT_CODE = 1
const USAGE_MESSAGE =
  'OpenAPI の YAML のパスを1つ渡してください（例: npm run --silent api-spec-to-html -- docs/design/interface-specification/member-api.yaml）'

try {
  console.log(`書き出しました: ${convertApiSpecToHtml(process.argv.slice(2))}`)
} catch (error) {
  console.error(error instanceof BusinessError ? error.message : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数が指す YAML を検査し、通れば HTML を書き出す。
 *
 * @param {string[]} commandLineArguments `node scripts/api-spec-to-html.mjs` の後ろに渡された引数
 * @returns {string} 書き出した HTML の絶対パス
 * @throws {BusinessError} 引数が1つでないとき・YAML が検査に通らないとき
 * @throws {TechnicalError} 元のフォルダが分からないとき・redocly のプロセスを起動できないとき・検査か HTML の作成が故障したとき
 */
function convertApiSpecToHtml(commandLineArguments) {
  if (commandLineArguments.length !== 1) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const apiSpecPath = resolveCommandLinePath({
    npmScriptName: NPM_SCRIPT_NAME,
    argumentPath: commandLineArguments[0]
  })
  const htmlPath = resolveHtmlPath(apiSpecPath)
  rmSync(htmlPath, { force: true })

  const lintResult = runRedocly(['lint', '--extends=spec', apiSpecPath])
  if (lintResult.exitCode === LINT_PROBLEM_EXIT_CODE) {
    throw new BusinessError(
      `${lintResult.outputText}\n検査に通らないので、HTML を作りません（${apiSpecPath}）`
    )
  }
  if (lintResult.exitCode !== 0) {
    throw new TechnicalError(`検査できません（${apiSpecPath}）\n${lintResult.outputText}`)
  }
  const buildResult = runRedocly([
    'build-docs',
    '--inlineBundle',
    '--output',
    htmlPath,
    apiSpecPath
  ])
  if (buildResult.exitCode !== 0) {
    throw new TechnicalError(`HTML を作れません（${apiSpecPath}）\n${buildResult.outputText}`)
  }
  return htmlPath
}

/**
 * @param {string} apiSpecPath YAML の絶対パス
 * @returns {string} 元のフォルダの tmp/api-spec-to-html/ に置く、YAML と同じ名前の HTML の絶対パス
 * @throws {TechnicalError} git が失敗したとき
 */
function resolveHtmlPath(apiSpecPath) {
  const gitCommonDirectoryPath = runCommand('git', [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir'
  ])
  return path.join(
    path.dirname(gitCommonDirectoryPath),
    OUTPUT_DIRECTORY_IN_ORIGINAL_FOLDER,
    `${path.parse(apiSpecPath).name}.html`
  )
}

/**
 * @param {string[]} redoclyArguments redocly に渡す引数
 * @returns {{ exitCode: number | null, outputText: string }} 終了コード（シグナルで終わったときは null）と、標準出力・標準エラーを続けた文字列
 * @throws {TechnicalError} redocly のプロセスを起動できないとき
 */
function runRedocly(redoclyArguments) {
  const redoclyCliPath = fileURLToPath(import.meta.resolve('@redocly/cli/bin/cli.js'))
  const { status, stdout, stderr, error } = spawnSync(
    process.execPath,
    [redoclyCliPath, ...redoclyArguments],
    { encoding: 'utf8', env: { ...process.env, REDOCLY_TELEMETRY: 'off' } }
  )
  if (error) throw new TechnicalError('redocly を起動できません', { cause: error })
  return { exitCode: status, outputText: `${stdout}${stderr}` }
}
