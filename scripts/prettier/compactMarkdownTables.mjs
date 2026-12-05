// 責務: Markdown の表だけを、列を揃えずに詰めた形で出す prettier プラグイン（Issue #2255）。
//   列を揃える空白と `-` は情報を足さず、AI が文書を読むたびに文脈を埋める。
//   全体に `proseWrap: 'never'` を掛けると `> [!NOTE]` の callout が次の行とつながって壊れ、
//   幅に収まる表は揃えたまま残るので、表のときだけ詰めた形を選ぶ。
//
// prettier の内部の作りに頼っている（prettier 3.9 で確かめた）：
//   - 組み込みの markdown プリンタ（astFormat は mdast）は、`proseWrap: 'never'` のときに表を
//     `[breakParent, group(ifBreak(詰めた形, 揃えた形))]` で返す。このうち詰めた形を取り出す
//   - prettier はパーサーを持つプラグインのプリンタを優先するので、組み込みのパーサーもこのプラグインから出し直す
//   prettier の更新でこの作りが変わると、表は揃えた形に戻り、`npm run format:check` が全部の表で落ちるので気づける。

import { parsers as markdownParsers, printers as markdownPrinters } from 'prettier/plugins/markdown'

const mdastPrinter = markdownPrinters.mdast

/**
 * 表の doc から詰めた形を取り出す。形が想定と違えば、揃えた形のまま返す（整形は止めない）。
 */
function pickCompactTable(tableDoc) {
  if (!Array.isArray(tableDoc)) return tableDoc
  const [breakParentDoc, tableGroup] = tableDoc
  const compactTableDoc = tableGroup?.contents?.breakContents
  return compactTableDoc === undefined ? tableDoc : [breakParentDoc, compactTableDoc]
}

export const parsers = markdownParsers

export const printers = {
  mdast: {
    ...mdastPrinter,
    // 引数の並びは prettier のプリンタの API が決める（path, options, print, args）。options の後ろは手を加えずに渡す
    print(path, options, ...passThroughArgs) {
      if (path.node.type !== 'table') return mdastPrinter.print(path, options, ...passThroughArgs)
      const tableOptions = { ...options, proseWrap: 'never' }
      const tableDoc = mdastPrinter.print(path, tableOptions, ...passThroughArgs)
      return pickCompactTable(tableDoc)
    }
  }
}
