// 責務: 版を固定した mermaid のブラウザ用の1ファイル（mermaid.min.js）を、ハッシュで照合したうえで返すことだけを担う。
//   手元に無ければ CDN から取り、渡されたフォルダに保存する。
//
// 設計意図（WHY）:
// - npm の依存にしない。mermaid は推移的な依存を100個以上連れてきて、CI と、このテンプレートから作る全プロジェクトの
//   npm ci を重くする（docs/policy/dependency-policy.md「③ ジャングルを買っていないか」）。使うのはブラウザ用に束ねた1ファイルだけである。
// - 版とハッシュを定数で固定し、読むたびに照合する。同じ版なら同じ中身が埋め込まれ、CDN や手元の写しの中身が変わっても気づける。
//   照合に合わないものは保存も埋め込みもしない。
// - 版を上げるときは、MERMAID_VERSION と MERMAID_SHA384 を一緒に変える。ハッシュは、取ったファイルに対する
//   `openssl dgst -sha384 -binary mermaid.min.js | openssl base64 -A` の出力である（SRI の integrity 属性と同じ値）。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { TechnicalError } from './errors.mjs'

const MERMAID_VERSION = '12.4.1'
const MERMAID_SHA384 = 'z0cuOi4jvuyyFKlaE/uufTDT1IuX+FasUgwIYWcQpTQbzihEruzZs4waB7YMxREO'
const MERMAID_URL = `https://cdn.jsdelivr.net/npm/mermaid@${MERMAID_VERSION}/dist/mermaid.min.js`
// CDN が応答しないまま待ち続けて、変換が終わらなくならないための上限
const DOWNLOAD_TIMEOUT_MS = 60_000

/**
 * 版を固定した mermaid.min.js の中身を返す。保存先に照合の合う写しがあればそれを使い、無ければ CDN から取って保存する。
 *
 * @param {string} cacheDirectoryPath 取ったファイルを置くフォルダの絶対パス
 * @returns {Promise<string>} mermaid.min.js の中身
 * @throws {TechnicalError} CDN から取れないとき・取った中身が固定したハッシュと合わないとき
 */
export async function loadMermaidBundle(cacheDirectoryPath) {
  const cachedFilePath = path.join(cacheDirectoryPath, `mermaid-${MERMAID_VERSION}.min.js`)
  if (existsSync(cachedFilePath)) {
    const cachedBytes = readFileSync(cachedFilePath)
    if (matchesPinnedHash(cachedBytes)) {
      return cachedBytes.toString('utf8')
    }
  }
  const downloadedBytes = await download()
  if (!matchesPinnedHash(downloadedBytes)) {
    throw new TechnicalError(
      `取った mermaid の中身が、固定したハッシュと合いません（${MERMAID_URL}）。版とハッシュの定数を確かめてください`
    )
  }
  mkdirSync(cacheDirectoryPath, { recursive: true })
  writeFileSync(cachedFilePath, downloadedBytes)
  return downloadedBytes.toString('utf8')
}

/**
 * @returns {Promise<Buffer>} CDN から取った mermaid.min.js の中身
 * @throws {TechnicalError} 通信に失敗したとき・上限の時間内に取れなかったとき・成功以外の応答のとき
 */
async function download() {
  let response
  let downloadedBytes
  try {
    response = await fetch(MERMAID_URL, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    downloadedBytes = Buffer.from(await response.arrayBuffer())
  } catch (error) {
    throw new TechnicalError(
      `mermaid を取れません（${MERMAID_URL}）。初回だけネットにつながっている必要があります`,
      { cause: error }
    )
  }
  if (!response.ok) {
    throw new TechnicalError(
      `mermaid を取れません（${MERMAID_URL} が ${response.status} を返しました）`
    )
  }
  return downloadedBytes
}

/**
 * @param {Buffer} bytes 照合するファイルの中身
 * @returns {boolean} 固定したハッシュと合えば true
 */
function matchesPinnedHash(bytes) {
  return createHash('sha384').update(bytes).digest('base64') === MERMAID_SHA384
}
