#!/usr/bin/env node
// 責務: 渡されたパスに当たるポリシーの目次（見出しと行番号）を出すことのみを担う。
//   AI が、書き始める前に、読む節を選ぶために打つ。
//
// 設計意図（WHY）:
// - 全文でなく目次を出すのは、その作業に関係の無い節まで読ませないため。
// - ディレクトリのパスは止める（終了コード 1）。applies-to はファイルのパスに当てる glob なので、
//   ディレクトリを渡すと「当たるポリシーはありません」と誤って答えるため。
//
// 使い方: npm run --silent policy-loader -- <変えるパス>...

import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

import { collectMatchingPolicies } from '../.claude/hooks/policyMatcher.mjs'
import { resolveCommandLinePath } from './lib/commandLinePath.mjs'
import { BusinessError } from './lib/errors.mjs'

const NPM_SCRIPT_NAME = 'policy-loader'
const USAGE_MESSAGE =
  '変えるファイルのパスを渡してください（例: npm run --silent policy-loader -- scripts/close-issues.mjs package.json）'
const NO_MATCH_MESSAGE = '当たるポリシーはありません'

const projectRoot = path.resolve(import.meta.dirname, '..')
const POLICY_RELATIVE_DIR = 'docs/policy'

function main() {
  const inputPaths = process.argv.slice(2)
  if (inputPaths.length === 0) throw new BusinessError(USAGE_MESSAGE)

  const policyNames = collectPolicyNames(inputPaths.map(convertToProjectRelativePath))
  console.log(
    policyNames.length === 0
      ? NO_MATCH_MESSAGE
      : policyNames.map(formatTableOfContents).join('\n\n')
  )
}

/**
 * パスのどれかに当たるポリシーを、重複なしで集める。
 *
 * @param {string[]} targetRelativePaths プロジェクトルートからの相対パス
 * @returns {string[]} 名前順に並べたポリシーのファイル名
 */
function collectPolicyNames(targetRelativePaths) {
  const policyDir = path.join(projectRoot, POLICY_RELATIVE_DIR)
  const matchedPolicyNames = targetRelativePaths.flatMap((targetRelativePath) =>
    collectMatchingPolicies(targetRelativePath, policyDir)
  )
  return [...new Set(matchedPolicyNames)].sort()
}

/**
 * ポリシー1本の目次を、パスの行と `<行番号>: <見出し>` の行で作る。
 *
 * @param {string} policyName ポリシーのファイル名
 * @returns {string} 目次
 */
function formatTableOfContents(policyName) {
  const policyRelativePath = `${POLICY_RELATIVE_DIR}/${policyName}`
  const policyText = readFileSync(path.join(projectRoot, policyRelativePath), 'utf8')
  const headingLines = extractHeadings(policyText).map(
    ({ lineNumber, headingText }) => `  ${lineNumber}: ${headingText}`
  )
  return [policyRelativePath, ...headingLines].join('\n')
}

/**
 * `##` と `###` の見出しを取り出す。コードブロックの中の例は見出しに数えない。
 *
 * @param {string} markdownText Markdown の全文
 * @returns {{ lineNumber: number, headingText: string }[]} 1始まりの行番号と、`#` を含む見出し
 */
function extractHeadings(markdownText) {
  const headings = []
  let isInsideCodeBlock = false
  for (const [index, line] of markdownText.split('\n').entries()) {
    if (line.trimStart().startsWith('```')) isInsideCodeBlock = !isInsideCodeBlock
    if (!isInsideCodeBlock && /^#{2,3} /.test(line)) {
      headings.push({ lineNumber: index + 1, headingText: line.trimEnd() })
    }
  }
  return headings
}

/**
 * @param {string} inputPath 引数で渡されたファイルのパス。まだ無いファイルでもよい
 * @returns {string} プロジェクトルートからの、スラッシュ区切りの相対パス
 * @throws {BusinessError} ディレクトリを指すとき
 */
function convertToProjectRelativePath(inputPath) {
  const absolutePath = resolveCommandLinePath({
    npmScriptName: NPM_SCRIPT_NAME,
    argumentPath: inputPath
  })
  const isDirectory =
    inputPath.endsWith('/') ||
    statSync(absolutePath, { throwIfNoEntry: false })?.isDirectory() === true
  if (isDirectory) {
    throw new BusinessError(
      `ディレクトリではなく、変えるファイルのパスを渡してください: ${inputPath}`
    )
  }
  return path.relative(projectRoot, absolutePath).replaceAll('\\', '/')
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
