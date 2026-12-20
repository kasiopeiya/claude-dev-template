// 責務: 顧客に配る文書向けに、Markdown の本文を HTML の断片に変換することだけを担う。ページの外枠・CSS・画像の埋め込みは呼び出し側が行う。
//
// 設計意図（WHY）:
// - 構文の解釈は markdown-it に任せる。VS Code の Markdown プレビューも markdown-it で描くので、書き手がプレビューで見た構造と揃う。
// - html: true にする。トグル（<details>）を文書に生の HTML で書くため。false だと文字として出る。
// - 次の4つは markdown-it が既定で扱わないので、ここで足す。どれも数十行で書けるので依存にしない
//   （docs/policy/dependency-policy.md「② 自分で書く方が簡単か」。admonition の拡張パッケージは 5KB ほどで、メンテナが1人だった）。
//   - GitHub 形式の admonition（`> [!NOTE]` など5種）
//   - ```mermaid のコードブロック。図にするのはブラウザの mermaid.js なので、ここでは <pre class="mermaid"> に入れるだけにする
//   - 見出しの id。目次の `[1. 概要](#1-概要)` を飛べるようにする。GitHub 上でも同じ目次が飛べるよう、GitHub と同じ規則で作る
//   - チェックリスト（`- [ ]`・`- [x]`）
// - 先頭の front matter（`---` で挟んだメタデータ）は描かない。VS Code のプレビューも描かず、残すと区切り線と見出しに化ける。

import MarkdownIt from 'markdown-it'

const ALERT_TITLES = new Map([
  ['note', 'Note'],
  ['tip', 'Tip'],
  ['important', 'Important'],
  ['warning', 'Warning'],
  ['caution', 'Caution']
])
// GitHub は、引用の1行目に目印だけが書かれたときに admonition として描く。種類の一覧は ALERT_TITLES だけに置く
const ALERT_MARKER_PATTERN = new RegExp(
  String.raw`^\[!(${[...ALERT_TITLES.keys()].join('|')})\][ \t]*(?:\n|$)`,
  'i'
)
const TASK_MARKER_PATTERN = /^\[([ xX])\][ \t]+/
const FRONT_MATTER_PATTERN = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/
// GitHub の見出しの id は、文字・結合文字・数字・連結子・空白・ハイフン以外を消し、空白をハイフンにして作る
const HEADING_ID_REMOVED_CHARACTERS_PATTERN = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu
const MERMAID_FENCE_LANGUAGE = 'mermaid'

/**
 * Markdown の本文を HTML の断片に変換する。
 *
 * @param {string} markdownText Markdown の本文
 * @returns {{ bodyHtml: string, title: string | undefined, hasMermaid: boolean }}
 *   bodyHtml は <body> の中に置く HTML。title は最初の h1 の文字（無いか空なら undefined）。
 *   hasMermaid は mermaid のコードブロックが1つでもあれば true
 */
export function renderMarkdown(markdownText) {
  const markdownIt = createMarkdownIt()
  const environment = {}
  const tokens = markdownIt.parse(markdownText.replace(FRONT_MATTER_PATTERN, ''), environment)
  return {
    bodyHtml: markdownIt.renderer.render(tokens, markdownIt.options, environment),
    title: findFirstLevelOneHeadingText(tokens),
    hasMermaid: tokens.some(isMermaidFence)
  }
}

/**
 * @returns {MarkdownIt} admonition・mermaid・見出しの id・チェックリストを足した markdown-it
 */
function createMarkdownIt() {
  const markdownIt = new MarkdownIt({ html: true })
  // admonition は、目印の行を本文から外してから行内の解釈をさせたいので、ブロックの解釈の直後に置く
  markdownIt.core.ruler.after('block', 'github_alerts', convertAlerts)
  // 見出しの id とチェックリストは、行内の解釈で分かれた文字を見るので、最後に置く
  markdownIt.core.ruler.push('heading_ids', addHeadingIds)
  markdownIt.core.ruler.push('task_list_items', convertTaskListItems)
  const renderDefaultFence = markdownIt.renderer.rules.fence
  // 引数の並びは markdown-it が決めている（tokens, index, options, env, renderer）。使うのは前の2つだけなので、まとめて受けて渡し直す
  markdownIt.renderer.rules.fence = (...fenceRuleArguments) => {
    const [tokens, index] = fenceRuleArguments
    const fenceToken = tokens[index]
    if (isMermaidFence(fenceToken)) {
      return `<pre class="mermaid">${markdownIt.utils.escapeHtml(fenceToken.content)}</pre>\n`
    }
    return renderDefaultFence(...fenceRuleArguments)
  }
  return markdownIt
}

/**
 * @param {import('markdown-it').Token} token 調べるトークン
 * @returns {boolean} mermaid のコードブロックなら true。図として描くかと、mermaid.js を埋め込むかを、この1つの判定で決める
 */
function isMermaidFence(token) {
  return token.type === 'fence' && token.info.trim() === MERMAID_FENCE_LANGUAGE
}

/**
 * 1行目が `[!NOTE]` などの引用を、種類の名前を見出しにした <div class="markdown-alert"> に変える。
 *
 * @param {import('markdown-it/lib/rules_core/state_core.mjs').default} state markdown-it の解釈の途中の状態
 */
function convertAlerts(state) {
  const tokens = state.tokens
  for (let index = 0; index < tokens.length; index += 1) {
    const markerMatch = matchAlertMarker(tokens, index)
    if (markerMatch === undefined) {
      continue
    }
    const alertType = markerMatch[1].toLowerCase()
    const openToken = tokens[index]
    const closeToken = findClosingToken(tokens, index)
    openToken.tag = 'div'
    closeToken.tag = 'div'
    openToken.attrSet('class', `markdown-alert markdown-alert-${alertType}`)
    const titleToken = new state.Token('html_block', '', 0)
    titleToken.content = `<p class="markdown-alert-title">${ALERT_TITLES.get(alertType)}</p>\n`
    const firstLineToken = tokens[index + 2]
    firstLineToken.content = firstLineToken.content.slice(markerMatch[0].length)
    // 目印だけの段落は、外すと空になるので段落ごと見出しに置き換える
    const replacedTokenCount = firstLineToken.content === '' ? 3 : 0
    tokens.splice(index + 1, replacedTokenCount, titleToken)
  }
}

/**
 * @param {import('markdown-it').Token[]} tokens ブロックの解釈を終えたトークンの列
 * @param {number} index 調べるトークンの位置
 * @returns {RegExpMatchArray | undefined} そこが admonition の引用の始まりなら、1行目の目印に当たった結果
 */
function matchAlertMarker(tokens, index) {
  const isQuoteStartingWithParagraph =
    tokens[index].type === 'blockquote_open' &&
    tokens[index + 1]?.type === 'paragraph_open' &&
    tokens[index + 2]?.type === 'inline'
  if (!isQuoteStartingWithParagraph) {
    return undefined
  }
  return tokens[index + 2].content.match(ALERT_MARKER_PATTERN) ?? undefined
}

/**
 * @param {import('markdown-it').Token[]} tokens トークンの列
 * @param {number} openIndex 開きのトークンの位置
 * @returns {import('markdown-it').Token} 同じ深さで対になる閉じのトークン
 */
function findClosingToken(tokens, openIndex) {
  const openToken = tokens[openIndex]
  const closeType = openToken.type.replace(/_open$/, '_close')
  return tokens.find(
    (token, index) =>
      index > openIndex && token.type === closeType && token.level === openToken.level
  )
}

/**
 * 見出しに、GitHub と同じ規則の id を付ける。作った id が使用済みなら、元の id に `-1`・`-2` と番号を進めて付け直す
 * （GitHub が使う github-slugger と同じ手順。`# A`・`## A`・`## A-1` は `a`・`a-1`・`a-1-1` になる）。
 *
 * @param {import('markdown-it/lib/rules_core/state_core.mjs').default} state markdown-it の解釈の途中の状態
 */
function addHeadingIds(state) {
  const occurrenceCounts = new Map()
  state.tokens.forEach((token, index) => {
    if (token.type !== 'heading_open') {
      return
    }
    const baseHeadingId = readInlineText(state.tokens[index + 1])
      .trim()
      .toLowerCase()
      .replace(HEADING_ID_REMOVED_CHARACTERS_PATTERN, '')
      .replaceAll(' ', '-')
    // 画像だけの見出しなど。空の id は HTML として不正で、リンク先にもならない
    if (baseHeadingId === '') {
      return
    }
    let headingId = baseHeadingId
    while (occurrenceCounts.has(headingId)) {
      occurrenceCounts.set(baseHeadingId, occurrenceCounts.get(baseHeadingId) + 1)
      headingId = `${baseHeadingId}-${occurrenceCounts.get(baseHeadingId)}`
    }
    occurrenceCounts.set(headingId, 0)
    token.attrSet('id', headingId)
  })
}

/**
 * 先頭が `[ ]`・`[x]` のリスト項目を、チェックボックス付きの項目に変える。
 *
 * @param {import('markdown-it/lib/rules_core/state_core.mjs').default} state markdown-it の解釈の途中の状態
 */
function convertTaskListItems(state) {
  const tokens = state.tokens
  tokens.forEach((token, index) => {
    // 元の文でも確かめる。`\[ ]` とエスケープした項目は、行内の解釈の後は `[ ]` と区別がつかない
    const isFirstLineOfListItem =
      token.type === 'inline' &&
      tokens[index - 1]?.type === 'paragraph_open' &&
      tokens[index - 2]?.type === 'list_item_open' &&
      TASK_MARKER_PATTERN.test(token.content)
    const firstTextToken = isFirstLineOfListItem ? token.children[0] : undefined
    const markerMatch =
      firstTextToken?.type === 'text' ? firstTextToken.content.match(TASK_MARKER_PATTERN) : null
    if (!markerMatch) {
      return
    }
    firstTextToken.content = firstTextToken.content.slice(markerMatch[0].length)
    const checkboxToken = new state.Token('html_inline', '', 0)
    checkboxToken.content = `<input type="checkbox" disabled${markerMatch[1] === ' ' ? '' : ' checked'}> `
    token.children.unshift(checkboxToken)
    tokens[index - 2].attrJoin('class', 'task-list-item')
  })
}

/**
 * @param {import('markdown-it').Token[]} tokens 文書全体のトークンの列
 * @returns {string | undefined} 最初の h1 の文字。h1 が無いか、画像だけなどで文字が無ければ undefined
 */
function findFirstLevelOneHeadingText(tokens) {
  const headingIndex = tokens.findIndex(
    (token) => token.type === 'heading_open' && token.tag === 'h1'
  )
  const headingText = headingIndex === -1 ? '' : readInlineText(tokens[headingIndex + 1]).trim()
  return headingText === '' ? undefined : headingText
}

/**
 * @param {import('markdown-it').Token} inlineToken 行内のトークン
 * @returns {string} 書式・リンクの記号を除いた、画面に出る文字
 */
function readInlineText(inlineToken) {
  return inlineToken.children
    .filter((childToken) => childToken.type === 'text' || childToken.type === 'code_inline')
    .map((childToken) => childToken.content)
    .join('')
}
