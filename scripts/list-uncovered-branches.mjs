#!/usr/bin/env node
// 責務: istanbul のカバレッジレポート（coverage-final.json）から、実装ファイルごとに未実行の関数・分岐・文を挙げる。
//   code-reviewer-agent のテストレンズが、未実行の分岐を機械で漏れなく挙げるために打つ。
//
// 使い方:
//   node scripts/list-uncovered-branches.mjs <ワークスペース>/coverage/coverage-final.json <実装ファイル...>
//
// 出力: 実装ファイル1つにつき1行。項目は ` / ` で区切る。
//   samples/app/backend/main.ts: 関数 L15-19（buildRegisterUserController）
//   samples/app/backend/presentation/registerUserController.ts: 分岐 L51（cond-expr の2番目の経路）
//   未実行が無ければ `<パス>: 未実行なし`、レポートに無ければ `<パス>: レポートに無い`。文は `文 L…` と出す
//
// 設計意図（WHY）:
// - 未実行の関数の中にある分岐・文と、未実行の分岐の中にある文は出さない。外側の1項目を通せば中も通るので、
//   同じ原因を何項目にも分けて数えない
// - 間に実行された文を挟まない未実行の文は、まとめて1項目にする。try の成功側のように istanbul が分岐として
//   数えない経路を、1つの経路として挙げるため

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

printUncovered(process.argv.slice(2))

/**
 * カバレッジレポートを読み、実装ファイルごとに未実行の項目を1行で出す。
 *
 * @param {string[]} commandLineArguments 先頭がレポートのパス、残りが実装ファイルのパス
 */
function printUncovered([coverageReportPath, ...targetFilePaths]) {
  const coverage = JSON.parse(readFileSync(resolve(coverageReportPath), 'utf8'))
  for (const targetFilePath of targetFilePaths) {
    const fileCoverage = coverage[resolve(targetFilePath)]
    if (!fileCoverage) {
      console.log(`${targetFilePath}: レポートに無い`)
      continue
    }
    console.log(`${targetFilePath}: ${describeUncovered(fileCoverage).join(' / ') || '未実行なし'}`)
  }
}

/**
 * ファイル1つ分のカバレッジから、出力する項目を挙げる。
 *
 * @param {object} fileCoverage istanbul のファイル1つ分のカバレッジ
 * @returns {string[]} 出力する項目
 */
function describeUncovered(fileCoverage) {
  const uncalledFunctions = listUncalledFunctions(fileCoverage)
  const functionRanges = uncalledFunctions.map((uncalledFunction) => uncalledFunction.loc)
  const branchPaths = listUncoveredBranchPaths(fileCoverage, functionRanges)
  const hiddenRanges = [
    ...functionRanges,
    ...branchPaths.flatMap(({ ownRange }) => (ownRange ? [ownRange] : []))
  ]
  const statementRuns = listUncoveredStatementRuns(fileCoverage, hiddenRanges)
  return [
    ...uncalledFunctions.map(
      (uncalledFunction) => `関数 ${lineRange(uncalledFunction.loc)}（${uncalledFunction.name}）`
    ),
    ...branchPaths.map(
      ({ type, pathIndex, loc }) => `分岐 ${lineRange(loc)}（${type} の${pathIndex + 1}番目の経路）`
    ),
    ...statementRuns.map((range) => `文 ${lineRange(range)}`)
  ]
}

/**
 * どのテストも呼ばない関数を挙げる。
 *
 * @param {object} fileCoverage istanbul のファイル1つ分のカバレッジ
 * @returns {Array<{ name: string, loc: object }>} 呼ばれなかった関数
 */
function listUncalledFunctions({ f, fnMap }) {
  return Object.keys(f)
    .filter((id) => f[id] === 0)
    .map((id) => fnMap[id])
}

/**
 * 未実行の分岐の経路を挙げる。未実行の関数の中にあるものは除く。
 *
 * @param {object} fileCoverage istanbul のファイル1つ分のカバレッジ
 * @param {Array<object>} functionRanges 未実行の関数の範囲
 * @returns {Array<{ type: string, pathIndex: number, ownRange: object | null, loc: object }>} 未実行の経路。
 *   `ownRange` は経路そのものの範囲（無ければ null）、`loc` は出力に使う範囲
 */
function listUncoveredBranchPaths({ b, branchMap }, functionRanges) {
  return Object.keys(b)
    .flatMap((id) =>
      b[id].flatMap((count, pathIndex) => {
        const branch = branchMap[id]
        // else を書かない if の暗黙の経路は、位置に行番号を持たない。そのときは if 文全体の範囲で場所を示すが、
        // 隠す範囲には入れない（入れると、通った側の中にある未実行の文まで消える）
        const ownRange = branch.locations[pathIndex]?.start?.line
          ? branch.locations[pathIndex]
          : null
        return count === 0
          ? [{ type: branch.type, pathIndex, ownRange, loc: ownRange ?? branch.loc }]
          : []
      })
    )
    .filter(({ loc }) => !isInside(loc.start.line, functionRanges))
}

/**
 * 未実行の文を、間に実行された文を挟まないまとまりごとに挙げる。隠す範囲の中にある文は除く。
 *
 * @param {object} fileCoverage istanbul のファイル1つ分のカバレッジ
 * @param {Array<object>} hiddenRanges 未実行の関数・分岐の範囲
 * @returns {Array<{ start: object, end: object }>} 未実行の文のまとまり
 */
function listUncoveredStatementRuns({ s, statementMap }, hiddenRanges) {
  const statements = Object.keys(s)
    .map((id) => ({ count: s[id], loc: statementMap[id] }))
    .sort(
      (earlier, later) =>
        earlier.loc.start.line - later.loc.start.line ||
        earlier.loc.start.column - later.loc.start.column
    )
  const statementRuns = []
  let run = null
  for (const { count, loc } of statements) {
    if (count > 0) {
      run = null
      continue
    }
    if (isInside(loc.start.line, hiddenRanges)) continue
    if (run) run.end = loc.end
    else statementRuns.push((run = { start: loc.start, end: loc.end }))
  }
  return statementRuns
}

/**
 * 行が、範囲のどれかに含まれるかを返す。
 *
 * @param {number} line 行番号
 * @param {Array<{ start: { line: number }, end: { line: number } }>} ranges 範囲
 * @returns {boolean} 含まれれば true
 */
function isInside(line, ranges) {
  return ranges.some((range) => range.start.line <= line && line <= range.end.line)
}

/**
 * 位置を `L12` か `L12-16` の形にする。
 *
 * @param {{ start: { line: number }, end: { line: number } }} loc istanbul の位置
 * @returns {string} 行の範囲
 */
function lineRange(loc) {
  return loc.start.line === loc.end.line
    ? `L${loc.start.line}`
    : `L${loc.start.line}-${loc.end.line}`
}
