#!/usr/bin/env node
// 責務: drawio ファイルの1ページを、ページ名で指定して PNG に書き出すことだけを担う。書き出しは draw.io デスクトップ版の CLI に任せる。
//
// 設計意図（WHY）:
// - Read は drawio を XML の文字として返すので、ページを絵として確かめるには画像に書き出すほかない（Issue #2181）。
//   スライドを編集する人の PC にはデスクトップ版がある（保存したファイルの冒頭が `<mxfile host="Electron"`）ので、その CLI を使う。
// - Bash の1行ではなく Node のスクリプトにする。実行ファイルの場所が OS ごとに違い、Windows でも動かすため。
// - ページは名前で受け取り、CLI の `--page-index` に変えて渡す。`--page-index` は1から数える
//   （0から数えて渡すと1つ前のページが出ることを、デスクトップ版 32.7.4 で確かめた）。番号を人や AI に数えさせると、ページの増減でずれる。
// - 実行ファイルが無いときに、PNG の代わりにページ内のラベルの文字列を出す代替の経路は作らない。
//   経路が2本になるうえ、文字列では配置の混み具合を確かめられないため。
// - 前回の PNG は、書き出す前に消す。CLI が失敗しても終了コード 0 で終わることがあるので、書き出した後に PNG があるかで成否を決める。
//   古い PNG が残ると、失敗を成功と取り違える。
// - 相対パスの引数は、npm run から打たれたときは打った場所（INIT_CWD）を基準に解く。npm run は cwd をパッケージ直下に変えるため。
//   INIT_CWD は親の npm run から受け継がれて残ることがあるので、この npm script から起動されたときだけ使う。
//   残った値を使うと、別の作業フォルダの drawio を読み、そこの PNG を消して書き出す。
//
// 使い方: npm run --silent export-drawio-page -- <drawio のパス> <ページ名> <出力先の .png のパス>

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { BusinessError, TechnicalError } from './lib/errors.mjs'

const USAGE_MESSAGE =
  'drawio のパス・ページ名・出力先の .png のパスの3つを渡してください（例: npm run --silent export-drawio-page -- docs/guide/ai-driven-development-practices.drawio subagent-use-cases /tmp/page.png）'
// デスクトップ版が応答しないときに、呼び出し元ごと止めないための上限。1ページは約4秒で書き出せる
const EXPORT_TIMEOUT_MS = 120_000
const DIAGRAM_TAG_PATTERN = /<diagram\b[^>]*>/g
const NAME_ATTRIBUTE_PATTERN = /\sname=(?:"([^"]*)"|'([^']*)')/
const XML_CHARACTER_REFERENCE_PATTERN = /&(?:lt|gt|quot|apos|amp|#\d+|#x[\da-fA-F]+);/g
const XML_ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }

try {
  const pngPath = exportDrawioPage(process.argv.slice(2))
  console.log(`ページを PNG に書き出しました: ${pngPath}`)
} catch (error) {
  console.error(error instanceof BusinessError ? `書き出せません（${error.message}）` : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数で指定された drawio のページを PNG に書き出す。
 *
 * @param {string[]} commandLineArguments `node scripts/export-drawio-page.mjs` の後ろに渡された引数
 * @returns {string} 書き出した PNG の絶対パス
 * @throws {BusinessError} 引数が不正なとき・drawio やページが無いとき・デスクトップ版が無いとき
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに PNG が無いとき
 */
function exportDrawioPage(commandLineArguments) {
  const { drawioPath, pageName, pngPath } = parseArguments(commandLineArguments)
  const pageIndex = findPageIndex({ drawioText: readDrawio(drawioPath), pageName, drawioPath })
  runDrawioExport({ drawioExecutablePath: findDrawioExecutable(), drawioPath, pageIndex, pngPath })
  return pngPath
}

/**
 * draw.io の CLI で1ページを PNG に書き出し、PNG ができたかで成否を決める。
 *
 * @param {{ drawioExecutablePath: string, drawioPath: string, pageIndex: number, pngPath: string }} params
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに PNG が無いとき
 */
function runDrawioExport({ drawioExecutablePath, drawioPath, pageIndex, pngPath }) {
  rmSync(pngPath, { force: true })
  mkdirSync(path.dirname(pngPath), { recursive: true })
  execFileSync(
    drawioExecutablePath,
    [
      '--export',
      '--format',
      'png',
      '--page-index',
      String(pageIndex),
      '--output',
      pngPath,
      drawioPath
    ],
    { stdio: ['ignore', 'ignore', 'inherit'], timeout: EXPORT_TIMEOUT_MS }
  )
  if (!existsSync(pngPath)) {
    throw new TechnicalError(`draw.io が終了コード 0 で終わったのに PNG がありません（${pngPath}）`)
  }
}

/**
 * @param {string[]} commandLineArguments コマンドラインの引数
 * @returns {{ drawioPath: string, pageName: string, pngPath: string }} drawio と出力先は絶対パス
 * @throws {BusinessError} 引数が3つでないとき・拡張子が違うとき
 */
function parseArguments(commandLineArguments) {
  if (commandLineArguments.length !== 3) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const isLaunchedByThisNpmScript = process.env.npm_lifecycle_event === 'export-drawio-page'
  const baseDirectoryPath = isLaunchedByThisNpmScript ? process.env.INIT_CWD : process.cwd()
  const drawioPath = path.resolve(baseDirectoryPath, commandLineArguments[0])
  const pngPath = path.resolve(baseDirectoryPath, commandLineArguments[2])
  if (path.extname(drawioPath).toLowerCase() !== '.drawio') {
    throw new BusinessError(`.drawio のファイルを渡してください（${drawioPath}）`)
  }
  if (path.extname(pngPath).toLowerCase() !== '.png') {
    throw new BusinessError(`出力先は .png のパスにしてください（${pngPath}）`)
  }
  return { drawioPath, pageName: commandLineArguments[1], pngPath }
}

/**
 * @param {string} drawioPath drawio の絶対パス
 * @returns {string} drawio の中身
 * @throws {BusinessError} drawio が無いとき
 */
function readDrawio(drawioPath) {
  try {
    return readFileSync(drawioPath, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
    throw new BusinessError(`drawio がありません（${drawioPath}）`, { cause: error })
  }
}

/**
 * ページ名を、CLI の `--page-index` に渡す1から数えた番号に変える。
 *
 * @param {{ drawioText: string, pageName: string, drawioPath: string }} params
 * @returns {number} 1から数えたページの番号
 * @throws {BusinessError} その名前のページが無いとき・同じ名前のページが2つ以上あるとき
 */
function findPageIndex({ drawioText, pageName, drawioPath }) {
  const pageNames = [...drawioText.matchAll(DIAGRAM_TAG_PATTERN)].map(([diagramTag]) =>
    readPageName(diagramTag)
  )
  const matchedPositions = pageNames.flatMap((name, position) =>
    name === pageName ? [position] : []
  )
  if (matchedPositions.length === 0) {
    throw new BusinessError(
      `「${pageName}」という名前のページがありません（${drawioPath}。あるページ: ${pageNames.map((name) => `「${name}」`).join(', ')}）`
    )
  }
  if (matchedPositions.length > 1) {
    throw new BusinessError(
      `「${pageName}」という名前のページが ${matchedPositions.length} つあり、どれか決められません（${drawioPath}）`
    )
  }
  return matchedPositions[0] + 1
}

/**
 * @param {string} diagramTag `<diagram ...>` の開始タグ
 * @returns {string} name 属性の値（XML の文字参照を戻したもの）。無ければ空文字
 */
function readPageName(diagramTag) {
  const match = NAME_ATTRIBUTE_PATTERN.exec(diagramTag)
  if (match === null) {
    return ''
  }
  return (match[1] ?? match[2]).replace(XML_CHARACTER_REFERENCE_PATTERN, decodeCharacterReference)
}

/**
 * @param {string} characterReference `&amp;`・`&#39;`・`&#xa;` のような XML の文字参照1つ
 * @returns {string} 参照が表す文字
 */
function decodeCharacterReference(characterReference) {
  if (characterReference.startsWith('&#x')) {
    return String.fromCodePoint(Number.parseInt(characterReference.slice(3, -1), 16))
  }
  if (characterReference.startsWith('&#')) {
    return String.fromCodePoint(Number.parseInt(characterReference.slice(2, -1), 10))
  }
  return XML_ENTITIES[characterReference]
}

/**
 * いまの OS で draw.io デスクトップ版の実行ファイルを探す。
 *
 * @returns {string} 見つかった実行ファイルのパス
 * @throws {BusinessError} どの場所にも無いとき
 */
function findDrawioExecutable() {
  const candidatePaths = listDrawioExecutableCandidates()
  const drawioExecutablePath = candidatePaths.find((candidatePath) => existsSync(candidatePath))
  if (drawioExecutablePath === undefined) {
    throw new BusinessError(
      `draw.io デスクトップ版が要ります。https://github.com/jgraph/drawio-desktop/releases から入れてください（探した場所: ${candidatePaths.join(', ')}）`
    )
  }
  return drawioExecutablePath
}

/**
 * @returns {string[]} いまの OS で draw.io デスクトップ版の実行ファイルがありうる場所
 */
function listDrawioExecutableCandidates() {
  if (process.platform === 'darwin') {
    const relativeExecutablePath = path.join('draw.io.app', 'Contents', 'MacOS', 'draw.io')
    return [
      path.join('/Applications', relativeExecutablePath),
      path.join(os.homedir(), 'Applications', relativeExecutablePath)
    ]
  }
  if (process.platform === 'win32') {
    // TODO(#2184): Windows 実機で、全ユーザー向けとユーザー単位のインストール先を確かめる
    return [
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'draw.io', 'draw.io.exe'),
      process.env.LOCALAPPDATA &&
        path.join(process.env.LOCALAPPDATA, 'Programs', 'draw.io', 'draw.io.exe')
    ].filter(Boolean)
  }
  return ['/opt/drawio/drawio', '/usr/bin/drawio', '/snap/bin/drawio']
}
