// 責務: コマンドラインで渡された相対パスを、打った場所を基準に絶対パスへ解くことだけを担う。
//
// 設計意図（WHY）:
// - npm run は cwd をパッケージ直下に変えるので、npm script から打たれたときは、打った場所（INIT_CWD）を基準にする。
// - INIT_CWD は親の npm run から受け継がれて残ることがあるので、渡された npm script から起動されたときだけ使う。
//   残った値を使うと、別の作業フォルダを基準にパスを解いてしまう。
// - INIT_CWD が無ければ cwd を基準にする。npm 以外のランナーが npm_lifecycle_event だけを入れたときに、
//   path.resolve が原因の分からない TypeError で落ちないようにするためである。

import path from 'node:path'

/**
 * コマンドラインで渡されたパスを、打った場所を基準に絶対パスへ解く。
 *
 * @param {{ npmScriptName: string, argumentPath: string }} commandLinePath
 *   npmScriptName は、このパスを受け取るスクリプトを起動する npm script の名前。argumentPath は渡されたパス
 * @returns {string} 絶対パス
 */
export function resolveCommandLinePath({ npmScriptName, argumentPath }) {
  const isLaunchedByThisNpmScript = process.env.npm_lifecycle_event === npmScriptName
  const launchDirectoryPath = isLaunchedByThisNpmScript ? process.env.INIT_CWD : undefined
  return path.resolve(launchDirectoryPath ?? process.cwd(), argumentPath)
}
