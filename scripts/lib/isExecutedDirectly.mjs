// 責務: モジュールが、import されたのではなく node で直接打たれたかを判定することのみを担う。

import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * モジュールが node で直接打たれたかを返す。起動に使ったパスのシンボリックリンクは解いてから比べる。
 *
 * @param {string} moduleUrl 調べるモジュールの `import.meta.url`
 * @returns {boolean} 直接打たれていれば true
 * @throws {Error} 起動に使ったパスが無いとき
 */
export function isExecutedDirectly(moduleUrl) {
  return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(moduleUrl)
}
