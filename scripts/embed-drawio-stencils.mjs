#!/usr/bin/env node
// 責務: drawio の style に読める XML のまま書かれた自作図形（ステンシル）を、draw.io が読む形に変換して書き戻すことだけを担う。
//
// 設計意図（WHY）:
// - 変換は URL エンコード → ヘッダーの無い deflate → base64 の順。draw.io が自作図形を保存する形に合わせている。
// - ファイルの中の図形をまとめて変換する。1ページに何十種類も置くことがあり、1個ずつでは貼る手間が残る。
// - 図形を探す範囲は style 属性1つの中に限る。ファイル全体で `</shape>` を探すと、閉じ忘れた図形が
//   次のセルの `</shape>` までを飲み込み、ファイルを壊しても成功と表示される。
// - 全部を変換し終えてから1回だけ書く。途中の図形で失敗したときに、ファイルを書き換えずに終えるため。
// - 相対パスの引数は、npm run から打たれたときは打った場所（INIT_CWD）を基準に解く。npm run は cwd をパッケージ直下に変えるため。
//   INIT_CWD は親の npm run から受け継がれて残ることがあるので、この npm script から起動されたときだけ使う。
//
// 使い方: npm run --silent embed-drawio-stencils -- <drawio のパス>

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

import { BusinessError } from './lib/errors.mjs'

const USAGE_MESSAGE =
  'drawio のパスを1つ渡してください（例: npm run --silent embed-drawio-stencils -- docs/guide/aidd-practices-guide.drawio）'
const STYLE_ATTRIBUTE_PATTERN = /\sstyle=(?:"[^"]*"|'[^']*')/g
const READABLE_STENCIL_START_PATTERN = /shape=stencil\(\s*(?:&lt;|<)shape\b/
// `>` は属性の中に生のまま書いても正しい XML なので、`&gt;` と両方を受ける
const READABLE_STENCIL_PATTERN = /shape=stencil\(\s*(&lt;shape\b.*?&lt;\/shape\s*(?:&gt;|>))\s*\)/gs
const XML_CHARACTER_REFERENCE_PATTERN = /&(?:lt|gt|quot|apos|amp|#\d+|#x[\da-fA-F]+);/g
const XML_ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }
const ERROR_EXCERPT_LENGTH = 120

try {
  const { drawioPath, embeddedCount } = embedDrawioStencils(process.argv.slice(2))
  console.log(`自作図形を ${embeddedCount} 個埋め込みました: ${drawioPath}`)
} catch (error) {
  console.error(error instanceof BusinessError ? `埋め込めません（${error.message}）` : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数で指定された drawio の、読める形の図形をすべて埋め込む。対象が無ければファイルに触らない。
 *
 * @param {string[]} commandLineArguments `node scripts/embed-drawio-stencils.mjs` の後ろに渡された引数
 * @returns {{ drawioPath: string, embeddedCount: number }} drawio の絶対パスと、書き換えた図形の個数
 * @throws {BusinessError} 引数が不正なとき・drawio が無いとき・図形が閉じていないとき（どれもファイルは書き換えない）
 */
function embedDrawioStencils(commandLineArguments) {
  const drawioPath = parseDrawioPath(commandLineArguments)
  const { embeddedText, embeddedCount } = embedReadableStencils(readDrawio(drawioPath))
  if (embeddedCount > 0) {
    writeFileSync(drawioPath, embeddedText)
  }
  return { drawioPath, embeddedCount }
}

/**
 * @param {string[]} commandLineArguments コマンドラインの引数
 * @returns {string} drawio の絶対パス
 * @throws {BusinessError} 引数が1つでないとき・拡張子が違うとき
 */
function parseDrawioPath(commandLineArguments) {
  if (commandLineArguments.length !== 1) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const isLaunchedByThisNpmScript = process.env.npm_lifecycle_event === 'embed-drawio-stencils'
  const baseDirectoryPath = isLaunchedByThisNpmScript ? process.env.INIT_CWD : process.cwd()
  const drawioPath = path.resolve(baseDirectoryPath, commandLineArguments[0])
  if (path.extname(drawioPath).toLowerCase() !== '.drawio') {
    throw new BusinessError(`.drawio のファイルを渡してください（${drawioPath}）`)
  }
  return drawioPath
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
 * @param {string} drawioText drawio の中身
 * @returns {{ embeddedText: string, embeddedCount: number }} 図形を埋め込んだ中身と、書き換えた図形の個数
 * @throws {BusinessError} 読める形の図形が、style 属性の中で閉じていないとき
 */
function embedReadableStencils(drawioText) {
  let embeddedCount = 0
  const embeddedText = drawioText.replace(STYLE_ATTRIBUTE_PATTERN, (styleAttribute) => {
    const embeddedStyle = styleAttribute.replace(
      READABLE_STENCIL_PATTERN,
      (_stencil, escapedShapeXml) => {
        embeddedCount += 1
        return `shape=stencil(${encodeShapeXml(decodeCharacterReferences(escapedShapeXml))})`
      }
    )
    const unclosedStencilIndex = embeddedStyle.search(READABLE_STENCIL_START_PATTERN)
    if (unclosedStencilIndex !== -1) {
      throw new BusinessError(
        `図形が閉じていません。shape=stencil(&lt;shape …&gt;…&lt;/shape&gt;) の形で、中の < は &lt;、" は &quot; と書いてください: ${embeddedStyle.slice(unclosedStencilIndex, unclosedStencilIndex + ERROR_EXCERPT_LENGTH)}`
      )
    }
    return embeddedStyle
  })
  return { embeddedText, embeddedCount }
}

/**
 * @param {string} shapeXml `<shape …>…</shape>`
 * @returns {string} draw.io が `shape=stencil(…)` の中に読む文字列
 */
function encodeShapeXml(shapeXml) {
  return deflateRawSync(encodeURIComponent(shapeXml)).toString('base64')
}

/**
 * @param {string} escapedText XML の属性値の中の文字列
 * @returns {string} 文字参照（`&lt;`・`&#39;`・`&#xa;` など）を1回だけ戻した文字列
 */
function decodeCharacterReferences(escapedText) {
  return escapedText.replace(XML_CHARACTER_REFERENCE_PATTERN, (characterReference) => {
    if (characterReference.startsWith('&#x')) {
      return String.fromCodePoint(Number.parseInt(characterReference.slice(3, -1), 16))
    }
    if (characterReference.startsWith('&#')) {
      return String.fromCodePoint(Number.parseInt(characterReference.slice(2, -1), 10))
    }
    return XML_ENTITIES[characterReference]
  })
}
