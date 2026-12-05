// 責務: Markdown の表だけを、列を揃えずに詰めた形で出す prettier プラグイン（Issue #2255）。
//   列を揃える空白と `-` は情報を足さず、AI が文書を読むたびに文脈を埋める。
//   全体に `proseWrap: 'never'` を掛けると `> [!NOTE]` の callout が次の行とつながって壊れ、
//   幅に収まる表は揃えたまま残るので、表のときだけ詰めた形を選ぶ。
//
// prettier の内部の作りに頼っている（prettier 3.9 で確かめた）：
//   - 組み込みの markdown プリンタ（astFormat は mdast）は、`proseWrap: 'never'` のときに表を
//     `[breakParent, group(ifBreak(詰めた形, 揃えた形))]` で返す。このうち詰めた形を取り出す
//   - prettier はパーサーを持つプラグインのプリンタを優先するので、組み込みのパーサーもこのプラグインから出し直す
//   prettier の更新でこの作りが変わると、表のある Markdown の整形が、原因を名指しした例外で止まる。
//   揃えた形へ黙って戻すと、`npm run format` や pre-commit の整形で全部の表が揃えた形に戻り、気づけないため。

import { parsers as markdownParsers, printers as markdownPrinters } from 'prettier/plugins/markdown'

const mdastPrinter = markdownPrinters.mdast

/**
 * 表の doc から詰めた形を取り出す。
 *
 * @throws {Error} doc の形が想定と違うとき（prettier の更新で内部の作りが変わり、このプラグインを直す必要がある）
 */
function pickCompactTable(tableDoc) {
  const [breakParentDoc, tableGroup] = Array.isArray(tableDoc) ? tableDoc : []
  const compactTableDoc = tableGroup?.contents?.breakContents
  if (compactTableDoc === undefined) {
    throw new Error(
      'compactMarkdownTables: prettier の表の doc が想定の [breakParent, group(ifBreak(詰めた形, 揃えた形))] ではない。prettier の更新で内部の作りが変わったので、scripts/prettier/compactMarkdownTables.mjs を直す'
    )
  }
  return [breakParentDoc, compactTableDoc]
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
