// 責務: draw.io デスクトップ版の実行ファイルを探すことと、その CLI で書き出して成否を決めることだけを担う。
//
// 設計意図（WHY）:
// - drawio を書き出すスクリプトが実行ファイルの探し方と CLI の呼び出しを写さずに使えるよう、ここに1か所だけ置く。
//   各スクリプトに写すと、実行ファイルの場所が変わったときに片方だけ直し漏れ、その OS で動かなくなる（Issue #2644）。
// - 実行ファイルの場所は OS ごとに違う（Windows も含む）ので、OS ごとに候補を並べて探す。
// - 前回の出力は、書き出す前に消す。CLI が失敗しても終了コード 0 で終わることがあるので、書き出した後に出力があるかで成否を決める。
//   古い出力が残ると、失敗を成功と取り違える。

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { BusinessError, TechnicalError } from './errors.mjs'

// デスクトップ版が応答しないときに、呼び出し元ごと止めないための上限。1ページは約4秒で書き出せる
const EXPORT_TIMEOUT_MS = 120_000

/**
 * いまの OS で draw.io デスクトップ版の実行ファイルを探す。
 *
 * @returns {string} 見つかった実行ファイルのパス
 * @throws {BusinessError} どの場所にも無いとき
 */
export function findDrawioExecutable() {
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
 * draw.io の CLI で drawio を書き出し、出力ができたかで成否を決める。
 * 出力形式は outputPath の拡張子で決める。outputPath に既にあるファイルは書き出す前に消し、親ディレクトリが無ければ作る。
 *
 * @param {{ drawioExecutablePath: string, drawioPath: string, outputPath: string, exportOptions: string[] }} params
 *   exportOptions は、出力形式と出力先のほかに CLI へ渡す引数（例: `['--page-index', '1']`）
 * @throws {TechnicalError} CLI が終了コード 0 で終わったのに出力が無いとき
 */
export function runDrawioExport({ drawioExecutablePath, drawioPath, outputPath, exportOptions }) {
  const outputFormat = path.extname(outputPath).slice(1).toLowerCase()
  rmSync(outputPath, { force: true })
  mkdirSync(path.dirname(outputPath), { recursive: true })
  execFileSync(
    drawioExecutablePath,
    ['--export', '--format', outputFormat, ...exportOptions, '--output', outputPath, drawioPath],
    { stdio: ['ignore', 'ignore', 'inherit'], timeout: EXPORT_TIMEOUT_MS }
  )
  if (!existsSync(outputPath)) {
    throw new TechnicalError(
      `draw.io が終了コード 0 で終わったのに ${outputFormat.toUpperCase()} がありません（${outputPath}）`
    )
  }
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
