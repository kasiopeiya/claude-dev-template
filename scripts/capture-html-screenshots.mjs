#!/usr/bin/env node
// 責務: フォルダなしで開ける1枚の HTML を headless Chrome で開き、トグルを開いた画面を、幅ごと・縦に区切って PNG に書き出すことだけを担う。
//
// 設計意図（WHY）:
// - AI が見た目を確かめるために撮る。Read は PNG を絵として読めるが、HTML の文字からは表のはみ出しや図の崩れが分からない。
// - トグル（<details>）は、ページを描き終えるのを待ってから開いて撮る。閉じたままだと中の表や図を確かめられない。
//   最初から開いておくと、読み手が後から開いたときの見え方を確かめたことにならない
//   （閉じたトグルの中の mermaid の図は、開いたときに描かれる）。
// - 縦に区切って撮る。headless Chrome の --screenshot は窓の大きさしか撮れず、長い1枚にすると Read で縮められて読めなくなる。
//   先に1回開いてページの高さを測り、決まった高さ（SEGMENT_HEIGHT）ごとに区切って撮る。
// - 2つの幅で撮る。表のはみ出し方は画面の幅で変わるので、広い画面とノートほどの幅の両方を見る。
// - 元の HTML は変えない。撮るための写しを一時フォルダに作り、終わったら消す。写しは別のフォルダに置くので、
//   相対パスで画像や CSS を読む HTML は崩れて写る（md-to-html が書き出した1枚には相対パスが無い）。
// - 待ち時間は Chrome の仮想時間（--virtual-time-budget）で数える。タイマーを早送りするので、実時間はほとんどかからない。
// - 前回の PNG は撮る前に消す。残ると、撮り損ねた区切りを古い絵で確かめてしまう。
//
// 使い方: npm run --silent capture-html-screenshots -- <HTML のパス>
//   出力: HTML と同じフォルダの screenshots/ に `<HTML の名前>-<幅>-<番号>.png` を書き、パスを1行ずつ出す

import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { resolveCommandLinePath } from './lib/commandLinePath.mjs'
import { BusinessError, TechnicalError } from './lib/errors.mjs'

const VIEWPORT_WIDTHS = [1280, 768]
const SEGMENT_HEIGHT = 2000
// mermaid が描き終えるのを待つ時間（仮想時間）。この後にトグルを開き、さらに少し待って高さを測る
const RENDER_WAIT_MS = 3000
// トグルを開いてから中の図が描かれることがあるので、描き終えるまで待ってから測る
const AFTER_OPEN_WAIT_MS = 2000
const VIRTUAL_TIME_BUDGET_MS = 20000
// 測った高さを、ページの題名に入れて --dump-dom の出力から読む
const HEIGHT_TITLE_PREFIX = 'capture-html-screenshots-height:'
const HEIGHT_TITLE_PATTERN = new RegExp(`<title>${HEIGHT_TITLE_PREFIX}(\\d+)</title>`)
// --dump-dom の出力は、埋め込んだ mermaid.min.js を含むと数 MB になる
const MAX_DUMP_BUFFER_BYTES = 64 * 1024 * 1024
const SCREENSHOT_DIRECTORY_NAME = 'screenshots'
const WINDOWS_CHROME_RELATIVE_PATH = 'Google/Chrome/Application/chrome.exe'
const USAGE_MESSAGE =
  'HTML のパスを1つ渡してください（例: npm run --silent capture-html-screenshots -- tmp/md-to-html/spec.html）'

try {
  const screenshotPaths = captureHtmlScreenshots(process.argv.slice(2))
  console.log(screenshotPaths.join('\n'))
} catch (error) {
  console.error(error instanceof BusinessError ? `撮れません（${error.message}）` : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数から HTML を読み、幅ごと・区切りごとの PNG を書き出す。
 *
 * @param {string[]} commandLineArguments `node scripts/capture-html-screenshots.mjs` の後ろに渡された引数
 * @returns {string[]} 書き出した PNG のパス
 * @throws {BusinessError} 引数が不正なとき・HTML が無いとき・HTML に </body> が無いとき・Chrome が見つからないとき
 */
function captureHtmlScreenshots(commandLineArguments) {
  const htmlPath = parseHtmlPath(commandLineArguments)
  const htmlText = readFileSync(htmlPath, 'utf8')
  const chromePath = findChromePath()
  const screenshotDirectoryPath = path.join(path.dirname(htmlPath), SCREENSHOT_DIRECTORY_NAME)
  const htmlName = path.basename(htmlPath, path.extname(htmlPath))
  removePreviousScreenshots(screenshotDirectoryPath, htmlName)
  mkdirSync(screenshotDirectoryPath, { recursive: true })
  const workDirectoryPath = mkdtempSync(path.join(os.tmpdir(), 'capture-html-screenshots-'))
  try {
    return VIEWPORT_WIDTHS.flatMap((viewportWidth) =>
      saveScreenshots({
        pngPaths: captureOneWidth({ chromePath, htmlText, viewportWidth, workDirectoryPath }),
        screenshotDirectoryPath,
        screenshotNamePrefix: `${htmlName}-${viewportWidth}`
      })
    )
  } finally {
    rmSync(workDirectoryPath, { recursive: true, force: true })
  }
}

/**
 * @param {string[]} commandLineArguments コマンドラインの引数
 * @returns {string} HTML の絶対パス
 * @throws {BusinessError} パスが1つでないとき・`.html` でないとき・ファイルが無いとき
 */
function parseHtmlPath(commandLineArguments) {
  if (commandLineArguments.length !== 1) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const htmlPath = resolveCommandLinePath({
    npmScriptName: 'capture-html-screenshots',
    argumentPath: commandLineArguments[0]
  })
  if (path.extname(htmlPath).toLowerCase() !== '.html') {
    throw new BusinessError(`.html のファイルを渡してください（${htmlPath}）`)
  }
  if (!existsSync(htmlPath)) {
    throw new BusinessError(`HTML がありません（${htmlPath}）`)
  }
  return htmlPath
}

/**
 * 一時フォルダに撮った PNG を、`<接頭辞>-<番号>.png` の名前で PNG の置き場に写す。番号は上から 01・02… と振る。
 * 名前の形は、removePreviousScreenshots が前回の PNG を探す形と対になっている。
 *
 * @param {{ pngPaths: string[], screenshotDirectoryPath: string, screenshotNamePrefix: string }} screenshots
 *   一時フォルダの PNG（上から順）と、写す先のフォルダと、名前の接頭辞（`<HTML の名前>-<幅>`）
 * @returns {string[]} 写した PNG のパス
 */
function saveScreenshots({ pngPaths, screenshotDirectoryPath, screenshotNamePrefix }) {
  return pngPaths.map((pngPath, segmentIndex) => {
    const segmentNumber = String(segmentIndex + 1).padStart(2, '0')
    const screenshotPath = path.join(
      screenshotDirectoryPath,
      `${screenshotNamePrefix}-${segmentNumber}.png`
    )
    writeFileSync(screenshotPath, readFileSync(pngPath))
    return screenshotPath
  })
}

/**
 * 1つの幅で、ページの高さを測ってから、区切りごとに撮る。
 *
 * @param {{ chromePath: string, htmlText: string, viewportWidth: number, workDirectoryPath: string }} capture 撮る条件
 * @returns {string[]} 一時フォルダに書いた PNG のパス（上から順）
 */
function captureOneWidth({ chromePath, htmlText, viewportWidth, workDirectoryPath }) {
  const pageHeight = measurePageHeight({ chromePath, htmlText, viewportWidth, workDirectoryPath })
  const segmentCount = Math.max(1, Math.ceil(pageHeight / SEGMENT_HEIGHT))
  return Array.from({ length: segmentCount }, (_, segmentIndex) => {
    const probeHtmlPath = writeProbeHtml({
      htmlText,
      scrollOffset: segmentIndex * SEGMENT_HEIGHT,
      workDirectoryPath
    })
    const pngPath = path.join(workDirectoryPath, `${viewportWidth}-${segmentIndex}.png`)
    runChrome({
      chromePath,
      chromeArguments: [
        `--window-size=${viewportWidth},${SEGMENT_HEIGHT}`,
        `--screenshot=${pngPath}`
      ],
      htmlPath: probeHtmlPath
    })
    if (!existsSync(pngPath)) {
      throw new TechnicalError(`Chrome が PNG を書きませんでした（${pngPath}）`)
    }
    return pngPath
  })
}

/**
 * @param {{ chromePath: string, htmlText: string, viewportWidth: number, workDirectoryPath: string }} capture 撮る条件
 * @returns {number} トグルを開いた後のページの高さ（px）
 * @throws {TechnicalError} 高さを読めなかったとき
 */
function measurePageHeight({ chromePath, htmlText, viewportWidth, workDirectoryPath }) {
  const probeHtmlPath = writeProbeHtml({ htmlText, scrollOffset: 0, workDirectoryPath })
  const dumpedDom = runChrome({
    chromePath,
    chromeArguments: [`--window-size=${viewportWidth},${SEGMENT_HEIGHT}`, '--dump-dom'],
    htmlPath: probeHtmlPath
  })
  const heightMatch = dumpedDom.match(HEIGHT_TITLE_PATTERN)
  if (!heightMatch) {
    throw new TechnicalError(
      'ページの高さを読めませんでした。HTML の中のスクリプトが止まっていないか確かめてください'
    )
  }
  return Number(heightMatch[1])
}

/**
 * 撮るための写しを書く。描き終えるのを待ってトグルを開き、高さを題名に入れる。区切りの位置まで、ページを上にずらす。
 *
 * @param {{ htmlText: string, scrollOffset: number, workDirectoryPath: string }} probe 写しの元と、ずらす量（px）
 * @returns {string} 写しのパス
 * @throws {BusinessError} HTML に </body> が無いとき
 */
function writeProbeHtml({ htmlText, scrollOffset, workDirectoryPath }) {
  const probeMarkup = [
    `<style>body{position:relative;top:-${scrollOffset}px}</style>`,
    '<script>',
    'setTimeout(() => {',
    "  document.querySelectorAll('details').forEach((detailsElement) => { detailsElement.open = true })",
    '  setTimeout(() => {',
    `    document.title = '${HEIGHT_TITLE_PREFIX}' + document.documentElement.scrollHeight`,
    // --dump-dom の出力を小さくするため、測り終えたら埋め込みのスクリプトを外す
    "    document.querySelectorAll('script').forEach((scriptElement) => scriptElement.remove())",
    `  }, ${AFTER_OPEN_WAIT_MS})`,
    `}, ${RENDER_WAIT_MS})`,
    '</script>'
  ].join('\n')
  // mermaid.min.js の中にも `</body>` の文字があるので、最後の1つの前に入れる
  const bodyCloseIndex = htmlText.lastIndexOf('</body>')
  if (bodyCloseIndex === -1) {
    throw new BusinessError('HTML に </body> がありません')
  }
  const probeHtmlPath = path.join(workDirectoryPath, `probe-${scrollOffset}.html`)
  writeFileSync(
    probeHtmlPath,
    htmlText.slice(0, bodyCloseIndex) + probeMarkup + htmlText.slice(bodyCloseIndex)
  )
  return probeHtmlPath
}

/**
 * @param {{ chromePath: string, chromeArguments: string[], htmlPath: string }} chromeRun
 *   Chrome の実行ファイルと、窓の大きさ・出力の指定と、開く HTML のパス
 * @returns {string} Chrome の標準出力
 * @throws {TechnicalError} Chrome が失敗したとき
 */
function runChrome({ chromePath, chromeArguments, htmlPath }) {
  try {
    return execFileSync(
      chromePath,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        `--virtual-time-budget=${VIRTUAL_TIME_BUDGET_MS}`,
        ...chromeArguments,
        pathToFileURL(htmlPath).href
      ],
      { encoding: 'utf8', maxBuffer: MAX_DUMP_BUFFER_BYTES, stdio: ['ignore', 'pipe', 'ignore'] }
    )
  } catch (error) {
    throw new TechnicalError(`Chrome が失敗しました（${htmlPath}）`, { cause: error })
  }
}

/**
 * @returns {string} 見つかった Chrome（または Chromium）の実行ファイルのパス
 * @throws {BusinessError} CHROME_PATH が無いファイルを指すとき・どの候補にも無いとき
 */
function findChromePath() {
  const chromePathFromEnvironment = process.env.CHROME_PATH
  if (chromePathFromEnvironment !== undefined && chromePathFromEnvironment !== '') {
    if (!existsSync(chromePathFromEnvironment)) {
      throw new BusinessError(
        `CHROME_PATH の場所に Chrome がありません（${chromePathFromEnvironment}）`
      )
    }
    return chromePathFromEnvironment
  }
  // Windows の置き場は環境変数から作る。無い変数を空文字で埋めると、作業フォルダからの相対パスに化け、
  // 作業フォルダに置かれた同じ名前のファイルを実行しうる
  const windowsCandidatePaths = [
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.LOCALAPPDATA
  ]
    .filter((baseDirectoryPath) => baseDirectoryPath !== undefined && baseDirectoryPath !== '')
    .map((baseDirectoryPath) => path.join(baseDirectoryPath, WINDOWS_CHROME_RELATIVE_PATH))
  const candidatePaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    ...windowsCandidatePaths
  ]
  const chromePath = candidatePaths.find((candidatePath) => existsSync(candidatePath))
  if (chromePath === undefined) {
    throw new BusinessError(
      `Chrome が見つかりません。CHROME_PATH に実行ファイルのパスを入れて打ち直してください（探した場所: ${candidatePaths.join('、')}）`
    )
  }
  return chromePath
}

/**
 * @param {string} screenshotDirectoryPath PNG を置くフォルダ
 * @param {string} htmlName HTML の名前（拡張子なし）
 */
function removePreviousScreenshots(screenshotDirectoryPath, htmlName) {
  if (!existsSync(screenshotDirectoryPath)) {
    return
  }
  const previousPattern = new RegExp(`^${RegExp.escape(htmlName)}-\\d+-\\d+\\.png$`)
  readdirSync(screenshotDirectoryPath)
    .filter((fileName) => previousPattern.test(fileName))
    .forEach((fileName) => rmSync(path.join(screenshotDirectoryPath, fileName)))
}
