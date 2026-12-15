#!/usr/bin/env node
// 責務: Markdown の文書1つを、CSS・画像・mermaid を埋め込んだ、フォルダなしで開ける1枚の HTML に書き出すことだけを担う。
//   本文の変換は scripts/lib/markdownRenderer.mjs、mermaid の取得は scripts/lib/mermaidBundle.mjs に任せる。
//
// 設計意図（WHY）:
// - AI に HTML を書かせず、スクリプトで変換する。顧客に配る文書の内容を変えないためである。同じ Markdown からは必ず同じ HTML が出る
//   （docs/policy/refined-engineer-judgment-principles.md「確率論より決定論」）。見た目の手直しは CSS だけで行う。
// - 見た目は2段の CSS で決める。共通の CSS（.claude/skills/md-to-html/markdown.css）の後に、出力と同じ名前の .css があれば足す。
//   文書ごとの手直しを共通の CSS に入れると、ほかの文書の見た目まで変わるためである。
// - 既定の出力先は、元のフォルダ（`git worktree list` の1行目）の tmp/md-to-html/（git 管理外）。
//   .md の横に出すと、VS Code で書き出した同じ名前の HTML を上書きしうる。worktree に出すと、片付けたときに消える。
// - 出力には、このスクリプトが書いた印（generator の meta）と、元の Markdown の印（source の meta）を入れる。
//   印の無い HTML は、人が別の手段で作ったものとみなして上書きしない。元の Markdown の印が違う HTML も上書きしない。
//   既定の出力先は名前だけで決まるので、別のフォルダの同じ名前の文書（README.md など）が同じ出力先と文書ごとの .css を指し、
//   黙って上書きしたり、別の文書の手直しを当てたりしうるためである。
//   元の Markdown の印は、リポジトリの .git の場所と、リポジトリの中でのパスから作る。絶対パスから作ると、
//   同じ文書を別の worktree から変換し直したときに、別の文書とみなして拒んでしまう。
//   ハッシュにするのは、配った先に書き手のユーザー名やフォルダの構成を漏らさないためである。
// - ローカルの画像は data URI で埋め込む。見つからない画像・種類の分からない画像・ローカルの画像を指す srcset が
//   1つでもあれば、何も書かずに終了コード 1 で終える。
//   壊れた1枚を書くと、配った先で崩れて初めて気づくことになるため。
//   前回の出力は、変換を始める前に消す。残すと、直した Markdown と食い違う古い1枚を、それと知らずに配りうる。
// - 中身の決まらない文字列（本文・画像・mermaid.min.js）で置き換えるときは、関数で渡すか連結する。
//   String.prototype.replace は `$&`・`$'` を特殊な意味に読むので、本文の「$10」や mermaid.min.js の中身が壊れる。
//
// 使い方: npm run --silent md-to-html -- <Markdown のパス> [出力先の .html のパス]

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveCommandLinePath } from './lib/commandLinePath.mjs'
import { BusinessError } from './lib/errors.mjs'
import { renderMarkdown } from './lib/markdownRenderer.mjs'
import { loadMermaidBundle } from './lib/mermaidBundle.mjs'
import { runCommand } from './runCommand.mjs'

const REPOSITORY_ROOT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SHARED_STYLESHEET_PATH = path.join(
  REPOSITORY_ROOT_PATH,
  '.claude/skills/md-to-html/markdown.css'
)
const OUTPUT_DIRECTORY_IN_ORIGINAL_FOLDER = path.join('tmp', 'md-to-html')
const MERMAID_CACHE_DIRECTORY_NAME = '.cache'
const NPM_SCRIPT_NAME = 'md-to-html'
const GENERATOR_META_TAG = '<meta name="generator" content="md-to-html">'
const SOURCE_META_NAME = 'md-to-html-source'
const SOURCE_META_PATTERN = new RegExp(`<meta name="${SOURCE_META_NAME}" content="([^"]*)">`)
// 元の Markdown の印の長さ（16進の桁数）。文書を見分けられれば足りる
const SOURCE_ID_LENGTH = 16
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])
const IMAGE_MIME_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp']
])
// 画像を参照するタグの全体。属性の値の中の `>`（例：alt="a > b"）では終わらせない
const IMAGE_TAG_PATTERN = /<(?:img|source)\b(?:"[^"]*"|'[^']*'|[^"'>])*>/gi
// タグの中の、値のある属性1つ。値は " と ' で囲んだものと、囲まないものを受ける。
// src だけを探さずに属性を順に読むのは、alt の文の中の `src=foo.png` を属性と取り違えないためである
const TAG_ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
// ローカルのファイルでない参照。ほかのスキーム（file: など）は、配った先で開けないのでローカルとみなす
const NON_LOCAL_REFERENCE_PATTERN = /^(?:https?:|data:|\/\/)/i
// 図は、見えているものだけを描き、閉じたトグルの中の図はトグルを開いたときに描く。
// 隠れたまま描くと大きさを測れず、mermaid 12.4.1 では状態遷移図がトグルの外の図に重なって描かれた
const MERMAID_INITIALIZE_SCRIPT = `
mermaid.initialize({ startOnLoad: false, theme: 'neutral' })
function renderVisibleDiagrams() {
  const diagramElements = [...document.querySelectorAll('pre.mermaid:not([data-processed])')]
    .filter((diagramElement) => diagramElement.closest('details:not([open])') === null)
  if (diagramElements.length > 0) {
    mermaid.run({ nodes: diagramElements })
  }
}
document.addEventListener('toggle', renderVisibleDiagrams, true)
renderVisibleDiagrams()
`
// worktree list --porcelain で、作業フォルダのパスを書く行の頭
const WORKTREE_PATH_LINE_PREFIX = 'worktree '
const USAGE_MESSAGE =
  'Markdown のパスを渡してください（例: npm run --silent md-to-html -- docs/spec.md [出力先の .html]）'

try {
  const { htmlPath, byteLength } = await convertMarkdownToHtml(process.argv.slice(2))
  console.log(
    `書き出しました: ${htmlPath}（${Math.ceil(byteLength / 1024).toLocaleString('en-US')} KB）`
  )
} catch (error) {
  console.error(error instanceof BusinessError ? `書き出せません（${error.message}）` : error.stack)
  process.exitCode = 1
}

/**
 * コマンドラインの引数から Markdown を読み、埋め込みを済ませた1枚の HTML を書き出す。
 *
 * @param {string[]} commandLineArguments `node scripts/md-to-html.mjs` の後ろに渡された引数
 * @returns {Promise<{ htmlPath: string, byteLength: number }>} 書き出した HTML のパスと大きさ
 * @throws {BusinessError} 引数・Markdown・画像・CSS・出力先が不正なとき
 */
async function convertMarkdownToHtml(commandLineArguments) {
  const { markdownPath, htmlPath } = parseArguments(commandLineArguments)
  const markdownText = readMarkdown(markdownPath)
  const sourceId = buildSourceId(markdownPath)
  removePreviousOutput({ htmlPath, sourceId })
  const { bodyHtml, title, hasMermaid } = renderMarkdown(markdownText)
  const htmlText = buildHtmlDocument({
    sourceId,
    title: title ?? path.basename(markdownPath, path.extname(markdownPath)),
    bodyHtml: embedLocalImages(bodyHtml, path.dirname(markdownPath)),
    stylesheetText: readStylesheets(htmlPath),
    mermaidScriptText: hasMermaid
      ? await loadMermaidBundle(resolveMermaidCacheDirectory())
      : undefined
  })
  mkdirSync(path.dirname(htmlPath), { recursive: true })
  writeFileSync(htmlPath, htmlText)
  return { htmlPath, byteLength: Buffer.byteLength(htmlText) }
}

/**
 * @param {string[]} commandLineArguments コマンドラインの引数
 * @returns {{ markdownPath: string, htmlPath: string }} どちらも絶対パス
 * @throws {BusinessError} 引数の数が違うとき・拡張子が違うとき
 */
function parseArguments(commandLineArguments) {
  if (commandLineArguments.length < 1 || commandLineArguments.length > 2) {
    throw new BusinessError(USAGE_MESSAGE)
  }
  const markdownPath = resolveCommandLinePath({
    npmScriptName: NPM_SCRIPT_NAME,
    argumentPath: commandLineArguments[0]
  })
  if (!MARKDOWN_EXTENSIONS.has(path.extname(markdownPath).toLowerCase())) {
    throw new BusinessError(`.md のファイルを渡してください（${markdownPath}）`)
  }
  const htmlPath =
    commandLineArguments[1] === undefined
      ? path.join(
          resolveOriginalFolderPath(),
          OUTPUT_DIRECTORY_IN_ORIGINAL_FOLDER,
          `${path.basename(markdownPath, path.extname(markdownPath))}.html`
        )
      : resolveCommandLinePath({
          npmScriptName: NPM_SCRIPT_NAME,
          argumentPath: commandLineArguments[1]
        })
  if (path.extname(htmlPath).toLowerCase() !== '.html') {
    throw new BusinessError(`出力先は .html にしてください（${htmlPath}）`)
  }
  return { markdownPath, htmlPath }
}

/**
 * @param {string} markdownPath Markdown の絶対パス
 * @returns {string} Markdown の本文
 * @throws {BusinessError} ファイルが無いとき
 */
function readMarkdown(markdownPath) {
  if (!existsSync(markdownPath)) {
    throw new BusinessError(`Markdown がありません（${markdownPath}）`)
  }
  return readFileSync(markdownPath, 'utf8')
}

/**
 * @param {string} markdownPath Markdown の絶対パス
 * @returns {string} 元の Markdown の印。同じ文書なら、どの worktree から変換しても同じになる
 */
function buildSourceId(markdownPath) {
  return createHash('sha256')
    .update(describeSourceLocation(markdownPath))
    .digest('hex')
    .slice(0, SOURCE_ID_LENGTH)
}

/**
 * @param {string} markdownPath Markdown の絶対パス
 * @returns {string} 文書の居場所。リポジトリの中なら、worktree が共有する .git の場所とリポジトリの中でのパス、外なら絶対パス
 */
function describeSourceLocation(markdownPath) {
  try {
    const repositoryLocation = runCommand('git', [
      '-C',
      path.dirname(markdownPath),
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--show-prefix'
    ])
    return `${repositoryLocation}\n${path.basename(markdownPath)}`
  } catch {
    // git リポジトリの外にある文書（worktree が無いので、絶対パスで見分けられる）
    return markdownPath
  }
}

/**
 * 前回この Markdown から書いた HTML を消す。人が作った HTML と、別の Markdown から書いた HTML は残し、止まる。
 *
 * @param {{ htmlPath: string, sourceId: string }} output 出力先の絶対パスと、元の Markdown の印
 * @throws {BusinessError} 出力先に、このスクリプトが書いたのではない HTML か、別の Markdown から書いた HTML があるとき
 */
function removePreviousOutput({ htmlPath, sourceId }) {
  if (!existsSync(htmlPath)) {
    return
  }
  const previousHtmlText = readFileSync(htmlPath, 'utf8')
  if (!previousHtmlText.includes(GENERATOR_META_TAG)) {
    throw new BusinessError(
      `出力先に、md-to-html が書いたのではない HTML があります。上書きしないので、別の出力先を渡してください（${htmlPath}）`
    )
  }
  if (previousHtmlText.match(SOURCE_META_PATTERN)?.[1] !== sourceId) {
    throw new BusinessError(
      `出力先の HTML は、別の Markdown から書き出したものです。上書きしないので、別の出力先を渡してください（${htmlPath}）`
    )
  }
  rmSync(htmlPath)
}

/**
 * 本文の <img>・<source> のうち、ローカルのファイルを指す src を data URI に置き換える。
 *
 * @param {string} bodyHtml 本文の HTML
 * @param {string} markdownDirectoryPath 画像の相対パスの基準にする、Markdown のあるフォルダ
 * @returns {string} 画像を埋め込んだ本文の HTML
 * @throws {BusinessError} 画像が見つからないとき・種類が分からないとき・srcset がローカルの画像を指すとき
 */
function embedLocalImages(bodyHtml, markdownDirectoryPath) {
  const unembeddableImageDescriptions = []
  const embeddedBodyHtml = bodyHtml.replace(IMAGE_TAG_PATTERN, (tagText) =>
    // 引数の並びは String.prototype.replace が決めている（一致した全体の後に、グループが順に続く）
    tagText.replace(TAG_ATTRIBUTE_PATTERN, (wholeMatch, ...capturedGroups) => {
      const [attributeName, doubleQuotedText, singleQuotedText, unquotedText] = capturedGroups
      const attributeText = doubleQuotedText ?? singleQuotedText ?? unquotedText
      if (!pointsToLocalImage(attributeName, attributeText)) {
        return wholeMatch
      }
      const { imageDataUri, unembeddableReason } =
        attributeName.toLowerCase() === 'src'
          ? readImageAsDataUri(attributeText, markdownDirectoryPath)
          : { unembeddableReason: 'srcset は埋め込めない。src に書く' }
      if (imageDataUri === undefined) {
        unembeddableImageDescriptions.push(`${attributeText}（${unembeddableReason}）`)
        return wholeMatch
      }
      return `${attributeName}="${imageDataUri}"`
    })
  )
  if (unembeddableImageDescriptions.length > 0) {
    throw new BusinessError(
      `埋め込めない画像があります: ${unembeddableImageDescriptions.join('、')}`
    )
  }
  return embeddedBodyHtml
}

/**
 * @param {string} attributeName タグの属性の名前
 * @param {string} attributeText 属性の値。src なら参照1つ、srcset なら「参照 倍率」をカンマで並べたもの
 * @returns {boolean} 属性が src か srcset で、ローカルのファイルを指していれば true
 */
function pointsToLocalImage(attributeName, attributeText) {
  switch (attributeName.toLowerCase()) {
    case 'src':
      return !NON_LOCAL_REFERENCE_PATTERN.test(attributeText.trim())
    case 'srcset':
      // カンマの直後に空白があるところだけで分ける。data URI の中のカンマの後には空白が無い
      return attributeText
        .split(/,\s+/)
        .some((candidate) => !NON_LOCAL_REFERENCE_PATTERN.test(candidate.trim()))
    default:
      return false
  }
}

/**
 * @param {string} imageSource src に書かれた参照
 * @param {string} markdownDirectoryPath 画像の相対パスの基準にする、Markdown のあるフォルダ
 * @returns {{ imageDataUri?: string, unembeddableReason?: string }} 画像の data URI。埋め込めなければ、その理由
 */
function readImageAsDataUri(imageSource, markdownDirectoryPath) {
  const imagePath = path.resolve(markdownDirectoryPath, decodeImageSource(imageSource.trim()))
  const mimeType = IMAGE_MIME_TYPES.get(path.extname(imagePath).toLowerCase())
  if (mimeType === undefined) {
    return { unembeddableReason: '種類が分からない' }
  }
  if (!existsSync(imagePath)) {
    return { unembeddableReason: '見つからない' }
  }
  return {
    imageDataUri: `data:${mimeType};base64,${readFileSync(imagePath).toString('base64')}`
  }
}

/**
 * markdown-it は `![](画像.png)` のパスを % で符号化し、`&` を `&amp;` にして出す。生の <img> はそのまま出る。
 * どちらもファイルのパスに戻す。クエリとフラグメントは外す。
 *
 * @param {string} imageSource <img> の src 属性の値
 * @returns {string} ファイルのパス
 */
function decodeImageSource(imageSource) {
  const pathPart = imageSource.replaceAll('&amp;', '&').replace(/[?#].*$/s, '')
  try {
    return decodeURIComponent(pathPart)
  } catch {
    // 生の <img> に、符号化されていない % を含むパスが書かれたとき。書かれたままがファイル名である
    return pathPart
  }
}

/**
 * @param {string} htmlPath 出力先の絶対パス
 * @returns {string} 共通の CSS と、あれば出力と同じ名前の .css を続けた CSS
 * @throws {BusinessError} CSS に `</style` が入っているとき（埋め込むと <style> が途中で閉じる）
 */
function readStylesheets(htmlPath) {
  const documentStylesheetPath = htmlPath.replace(/\.html$/i, '.css')
  const stylesheetPaths = [SHARED_STYLESHEET_PATH, documentStylesheetPath].filter(
    (stylesheetPath) => existsSync(stylesheetPath)
  )
  const stylesheetTexts = stylesheetPaths.map((stylesheetPath) =>
    readFileSync(stylesheetPath, 'utf8')
  )
  const brokenStylesheetPath = stylesheetPaths.find((_, index) =>
    /<\/style/i.test(stylesheetTexts[index])
  )
  if (brokenStylesheetPath !== undefined) {
    throw new BusinessError(`CSS に </style が入っています（${brokenStylesheetPath}）`)
  }
  return stylesheetTexts.join('\n')
}

/**
 * @param {{ sourceId: string, title: string, bodyHtml: string, stylesheetText: string, mermaidScriptText: string | undefined }} parts
 *   HTML を組む部品。sourceId は元の Markdown の印。mermaidScriptText は、mermaid の図が無い文書では undefined
 * @returns {string} 1枚の HTML
 */
function buildHtmlDocument({ sourceId, title, bodyHtml, stylesheetText, mermaidScriptText }) {
  const mermaidScriptLines =
    mermaidScriptText === undefined
      ? []
      : [
          // 中身に `</script` があると、そこで <script> が閉じてしまう
          `<script>${mermaidScriptText.replace(/<\/script/gi, () => '<\\/script')}</script>`,
          `<script>${MERMAID_INITIALIZE_SCRIPT}</script>`
        ]
  return [
    '<!DOCTYPE html>',
    '<html lang="ja">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    GENERATOR_META_TAG,
    `<meta name="${SOURCE_META_NAME}" content="${sourceId}">`,
    `<title>${escapeHtmlText(title)}</title>`,
    `<style>\n${stylesheetText}\n</style>`,
    '</head>',
    '<body>',
    '<main class="markdown-body">',
    bodyHtml,
    '</main>',
    ...mermaidScriptLines,
    '</body>',
    '</html>',
    ''
  ].join('\n')
}

/**
 * @param {string} text HTML の文字として出す文字列
 * @returns {string} `&`・`<`・`>` を文字参照にした文字列
 */
function escapeHtmlText(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * @returns {string} 元のフォルダ（`git worktree list` の1行目）の絶対パス
 */
function resolveOriginalFolderPath() {
  const firstLine = runCommand('git', [
    '-C',
    REPOSITORY_ROOT_PATH,
    'worktree',
    'list',
    '--porcelain'
  ]).split('\n')[0]
  return firstLine.slice(WORKTREE_PATH_LINE_PREFIX.length)
}

/**
 * @returns {string} 取った mermaid を置くフォルダ。worktree ごとに取り直さないよう、元のフォルダに置く
 */
function resolveMermaidCacheDirectory() {
  return path.join(
    resolveOriginalFolderPath(),
    OUTPUT_DIRECTORY_IN_ORIGINAL_FOLDER,
    MERMAID_CACHE_DIRECTORY_NAME
  )
}
