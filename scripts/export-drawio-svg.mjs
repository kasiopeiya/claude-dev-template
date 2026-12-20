#!/usr/bin/env node
// 責務: drawio の図と非圧縮の `.drawio.svg` の間で、図を行き来させることだけを担う。行き来は draw.io デスクトップ版の CLI に任せる。
//
// 設計意図（WHY）:
// - 表示用の SVG は手で書かず、XML から CLI で作る。AWS アイコンの絵は draw.io の図形データから描かれ、手で書いた SVG では出せない（Issue #2645）。
// - `.drawio.svg` は XML を非圧縮で埋め込む（`--embed-diagram --uncompressed`）。圧縮すると、差分と Read で中身が読めない。
// - 明るいテーマ（`--theme light`）で書き出す。既定の auto では、ダークテーマの GitHub で線が見えなくなる。
//   背景色は XML の `background` 属性で付け、この2つで SVG の style が `background: ...; color-scheme: light` になる。
// - 直すときは XML を下書きの `.drawio` に取り出し、直して書き出し直す。`content` 属性のエスケープされた文字を手で直さないため。
//   書き出しと取り出しは同じ1組の形式の行き来なので、1つのコマンドにまとめ、どちらをするかは出力先の拡張子で決める（Issue #2645 の対応方針）。
// - PNG の書き出し（export-drawio-page）に役目を足さず、別のスクリプトにする。あちらは「PNG に書き出すことだけ」を担う。
// - CLI の出力は、一時ディレクトリに書かせてから出力先へ写す。CLI を呼ぶ部品は書き出す前に出力先を消すので、
//   入力と出力に同じ `.drawio.svg` を渡すと、入力が消えて元の図を失う。
//   また CLI は出力の拡張子から形式を決め、`.drawio` を形式として知らないので、取り出しは一時ディレクトリの `.xml` に書かせる。
// - 書き出した SVG の `<image>` が `data:` 以外を参照していたら、出力先へ写さずに止める。draw.io の同梱画像（style の
//   `image=img/lib/...`）は `file:///Applications/draw.io.app/...` のような書き出した PC の中のパスになり、GitHub では
//   壊れた画像になる。PNG の確認では手元の draw.io が描くので見えない（Issue #2672）。外部 URL も GitHub の画像表示で
//   読まれない見込みなので、`data:` 以外はすべて止める。`<a>` の `href` と `<use>` の同じファイル内の参照は画像ではないので見ない。
//
// 使い方:
//   npm run --silent export-drawio-svg -- <.drawio か .drawio.svg のパス> <出力先の .drawio.svg のパス>  # 書き出す
//   npm run --silent export-drawio-svg -- <.drawio.svg のパス> <取り出し先の .drawio のパス>             # XML を取り出す

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveCommandLinePath } from './lib/commandLinePath.mjs'
import { findDrawioExecutable, runDrawioExport } from './lib/drawio-cli.mjs'
import { BusinessError } from './lib/errors.mjs'

const NPM_SCRIPT_NAME = 'export-drawio-svg'
const DRAWIO_EXTENSION = '.drawio'
const DRAWIO_SVG_EXTENSION = '.drawio.svg'
// `<image ...>` の開始タグと、その中の `href`・`xlink:href` 属性。引用符の中の `>` ではタグを閉じない。
// 埋め込んだ XML（`content` 属性）の中の `&lt;image` は当たらない
const IMAGE_TAG_PATTERN = /<image\b(?:[^>"']|"[^"]*"|'[^']*')*>/g
const IMAGE_HREF_ATTRIBUTE_PATTERN = /(?:^|\s)(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/g
const USAGE_MESSAGE =
  '入力と出力のパスの2つを渡してください（書き出す例: npm run --silent export-drawio-svg -- /tmp/draft.drawio docs/design/img/overview.drawio.svg。取り出す例: npm run --silent export-drawio-svg -- docs/design/img/overview.drawio.svg /tmp/draft.drawio）'

try {
  const completionMessage = exportOrExtractDrawio(process.argv.slice(2))
  console.log(completionMessage)
} catch (error) {
  console.error(error instanceof BusinessError ? `できません（${error.message}）` : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数で指定された図を、出力先が `.drawio.svg` なら書き出し、`.drawio` なら XML を取り出す。
 *
 * @param {string[]} commandLineArguments `node scripts/export-drawio-svg.mjs` の後ろに渡された引数
 * @returns {string} 終わったときに表示する文（何をして、どこに書いたか）
 * @throws {BusinessError} 引数が不正なとき・入力が無いとき・デスクトップ版が無いとき・書き出した SVG の画像が他の PC で読めないとき
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに出力が無いとき
 */
function exportOrExtractDrawio(commandLineArguments) {
  const parsedArguments = parseArguments(commandLineArguments)
  if (!existsSync(parsedArguments.inputPath)) {
    throw new BusinessError(`入力のファイルがありません（${parsedArguments.inputPath}）`)
  }
  const drawioExecutablePath = findDrawioExecutable()
  if (parsedArguments.operation === 'export') {
    exportDrawioSvg({
      drawioExecutablePath,
      inputPath: parsedArguments.inputPath,
      drawioSvgPath: parsedArguments.drawioSvgPath
    })
    return `.drawio.svg に書き出しました: ${parsedArguments.drawioSvgPath}`
  }
  extractDrawioXml({
    drawioExecutablePath,
    drawioSvgPath: parsedArguments.inputPath,
    extractedDrawioPath: parsedArguments.extractedDrawioPath
  })
  return `XML を .drawio に取り出しました: ${parsedArguments.extractedDrawioPath}`
}

/**
 * @param {string[]} commandLineArguments コマンドラインの引数
 * @returns {{ operation: 'export', inputPath: string, drawioSvgPath: string } | { operation: 'extract', inputPath: string, extractedDrawioPath: string }}
 *   operation は、書き出す（export）か取り出す（extract）か。パスはどれも絶対パス
 * @throws {BusinessError} 引数が2つでないとき・入力と出力の拡張子の組が書き出しにも取り出しにも当たらないとき
 */
function parseArguments(commandLineArguments) {
  if (commandLineArguments.length !== 2) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const [inputPath, outputPath] = commandLineArguments.map((argumentPath) =>
    resolveCommandLinePath({ npmScriptName: NPM_SCRIPT_NAME, argumentPath })
  )
  const isInputDrawioSvg = hasDrawioSvgExtension(inputPath)
  if (!isInputDrawioSvg && !hasDrawioExtension(inputPath)) {
    throw new BusinessError(
      `入力は .drawio か .drawio.svg のファイルにしてください（${inputPath}）`
    )
  }
  if (hasDrawioSvgExtension(outputPath)) {
    return { operation: 'export', inputPath, drawioSvgPath: outputPath }
  }
  if (!hasDrawioExtension(outputPath)) {
    throw new BusinessError(`出力先は .drawio.svg か .drawio のパスにしてください（${outputPath}）`)
  }
  if (!isInputDrawioSvg) {
    throw new BusinessError(
      `.drawio へ取り出すときは、入力を .drawio.svg にしてください（${inputPath}）`
    )
  }
  return { operation: 'extract', inputPath, extractedDrawioPath: outputPath }
}

/**
 * 図を、XML を非圧縮で埋め込んだ明るいテーマの `.drawio.svg` に書き出す。入力と出力は同じパスでもよい。
 *
 * @param {{ drawioExecutablePath: string, inputPath: string, drawioSvgPath: string }} params
 *   inputPath は `.drawio` か `.drawio.svg`、drawioSvgPath は書き出す先
 * @throws {BusinessError} 書き出した SVG の `<image>` が `data:` 以外を参照しているとき（出力先には触らない）
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに出力が無いとき
 */
function exportDrawioSvg({ drawioExecutablePath, inputPath, drawioSvgPath }) {
  runDrawioExportThroughTemporaryFile({
    drawioExecutablePath,
    inputPath,
    outputPath: drawioSvgPath,
    cliOutputFormat: 'svg',
    exportOptions: ['--embed-diagram', '--uncompressed', '--theme', 'light'],
    verifyTemporaryOutput: assertImagesAreEmbedded
  })
}

/**
 * 書き出した SVG の `<image>` が、どれも `data:` の画像を参照しているかを確かめる。
 *
 * @param {string} svgPath 書き出した SVG のパス
 * @throws {BusinessError} `data:` で始まらない参照があるとき。最初の1つの値と直し方を示す
 */
function assertImagesAreEmbedded(svgPath) {
  const svgText = readFileSync(svgPath, 'utf8')
  const imageReferences = [...svgText.matchAll(IMAGE_TAG_PATTERN)].flatMap(([imageTag]) =>
    [...imageTag.matchAll(IMAGE_HREF_ATTRIBUTE_PATTERN)].map(
      (hrefMatch) => hrefMatch[1] ?? hrefMatch[2]
    )
  )
  const unembeddedImageReference = imageReferences.find(
    (imageReference) => !imageReference.trimStart().toLowerCase().startsWith('data:')
  )
  if (unembeddedImageReference !== undefined) {
    throw new BusinessError(
      `画像の参照（${unembeddedImageReference}）は、書き出した PC の外で読めません。画像を data URI にして、style の \`image=data:image/svg+xml,<base64>;\` に書いてください（同梱画像は draw.io.app の \`app.asar\` の中にあります）`
    )
  }
}

/**
 * `.drawio.svg` に埋め込まれた XML を、非圧縮のまま `.drawio` に取り出す。
 *
 * @param {{ drawioExecutablePath: string, drawioSvgPath: string, extractedDrawioPath: string }} params
 *   extractedDrawioPath は取り出す先
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに出力が無いとき
 */
function extractDrawioXml({ drawioExecutablePath, drawioSvgPath, extractedDrawioPath }) {
  runDrawioExportThroughTemporaryFile({
    drawioExecutablePath,
    inputPath: drawioSvgPath,
    outputPath: extractedDrawioPath,
    cliOutputFormat: 'xml',
    exportOptions: ['--uncompressed']
  })
}

/**
 * CLI に一時ディレクトリへ書かせ、できたファイルを確かめてから出力先へ写す。失敗したときは出力先に触らない。
 *
 * @param {{ drawioExecutablePath: string, inputPath: string, outputPath: string, cliOutputFormat: 'svg' | 'xml', exportOptions: string[], verifyTemporaryOutput?: (temporaryOutputPath: string) => void }} params
 *   verifyTemporaryOutput は、写す前に一時ファイルを確かめ、使えなければ例外を投げる関数
 * @throws {BusinessError} verifyTemporaryOutput が投げたとき
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに出力が無いとき
 */
function runDrawioExportThroughTemporaryFile({
  drawioExecutablePath,
  inputPath,
  outputPath,
  cliOutputFormat,
  exportOptions,
  verifyTemporaryOutput = () => {}
}) {
  const temporaryDirectoryPath = mkdtempSync(path.join(os.tmpdir(), `${NPM_SCRIPT_NAME}-`))
  try {
    const temporaryOutputPath = path.join(temporaryDirectoryPath, `diagram.${cliOutputFormat}`)
    runDrawioExport({
      drawioExecutablePath,
      drawioPath: inputPath,
      outputPath: temporaryOutputPath,
      exportOptions
    })
    verifyTemporaryOutput(temporaryOutputPath)
    mkdirSync(path.dirname(outputPath), { recursive: true })
    copyFileSync(temporaryOutputPath, outputPath)
  } finally {
    rmSync(temporaryDirectoryPath, { recursive: true, force: true })
  }
}

/**
 * @param {string} filePath ファイルのパス
 * @returns {boolean} 拡張子が `.drawio.svg` か（大文字小文字は問わない）
 */
function hasDrawioSvgExtension(filePath) {
  return filePath.toLowerCase().endsWith(DRAWIO_SVG_EXTENSION)
}

/**
 * @param {string} filePath ファイルのパス
 * @returns {boolean} 拡張子が `.drawio` か（大文字小文字は問わない）
 */
function hasDrawioExtension(filePath) {
  return filePath.toLowerCase().endsWith(DRAWIO_EXTENSION)
}
