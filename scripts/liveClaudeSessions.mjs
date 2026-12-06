// 責務: Claude Code の内部ファイル（登録ファイルと会話ログ）の読み方を1か所に集めることのみを担う。
//   ここから引くのは、生きているセッションの作業ディレクトリと、それがあるディレクトリの中にあるかの判定、
//   会話ログ（<セッションID>/subagents/ を含む）の1行ごとの時刻・cwd・読み込んだ文書の手がかりである。
//
// 設計意図（WHY）:
// - 登録ファイル（<設定ディレクトリ>/sessions/<pid>.json）と会話ログ（<設定ディレクトリ>/projects/<プロジェクト>/<sessionId>.jsonl）は
//   Claude Code の非公開の内部ファイルで、形式は Claude Code の更新で変わりうる。読み方をここに集め、直す場所を1つにする
// - 中にあるかの判定もここに置く。記録された cwd はシンボリックリンクを含みうるという、cwd の読み方の知識に依存し、
//   呼び出し側がそれぞれ比べると、扱いが食い違うため。確かめられないときの扱いは、呼び出し側が決める
// - 登録ファイルの pid は、中身ではなくファイル名から取る。中身が壊れていても生死を確かめられるようにするため
// - 設定ディレクトリは呼び出し側が決めて渡す。環境変数は入口で1回だけ読む（configuration-policy）
// - 文書の手がかりは、記録の種類ごとに決まった場所からだけ取る。api-request 系の記録は過去の会話とツール定義を丸ごと含むので、
//   文字列で探すと読んでいない文書まで数える。同じ記録は uuid で1回に絞る（再開・分岐したセッションは履歴を別ファイルへ写す）

import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'

import { TechnicalError } from './lib/errors.mjs'
import { isProcessAlive } from './processLiveness.mjs'

const REGISTRATION_FILE_NAME_PATTERN = /^(\d+)\.json$/
// 会話ログの末尾から読む量。cwd は各行に入っているので、直近の数行が入れば足りる
const TRANSCRIPT_TAIL_BYTES = 1024 * 1024
// 文書の手がかりを持ちうる行の目印。JSON として読む前に、これを含まない行を飛ばして速くする。
// 会話ログは1行に空白なしの JSON で書かれるので、値の文字列がそのまま現れる
const DOCUMENT_REFERENCE_LINE_MARKERS = ['"tool_use"', '"nested_memory"', '<command-name>']
const COMMAND_NAME_PATTERN = /<command-name>\/?([^<\s]+)<\/command-name>/g
const SUBAGENT_TOOL_NAME = 'Agent'

/**
 * Claude Code の設定ディレクトリを決める。
 *
 * @param {Record<string, string | undefined>} env 環境変数
 * @returns {string} `CLAUDE_CONFIG_DIR`。無い・空文字のときは `~/.claude`
 */
export function resolveClaudeConfigDirectory(env) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
}

/**
 * pid が生きているセッションの登録ファイルのパスを集める。pid が死んだセッションの登録ファイルは除く。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @returns {string[]} 登録ファイルのパス
 * @throws {Error} 登録ディレクトリ（`<設定ディレクトリ>/sessions`）を読めないとき
 */
export function listLiveSessionRegistrationFilePaths(configDirectory) {
  return listLiveSessionRegistrations(configDirectory).map(
    ({ registrationFilePath }) => registrationFilePath
  )
}

/**
 * pid が生きているセッションの、pid と登録ファイルのパスを集める。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @returns {{ pid: number, registrationFilePath: string }[]} セッションの pid と登録ファイルのパス
 * @throws {Error} 登録ディレクトリ（`<設定ディレクトリ>/sessions`）を読めないとき
 */
function listLiveSessionRegistrations(configDirectory) {
  const registrationDirectory = join(configDirectory, 'sessions')
  return readdirSync(registrationDirectory).flatMap((fileName) => {
    const pidMatch = REGISTRATION_FILE_NAME_PATTERN.exec(fileName)
    if (pidMatch === null) return []
    const pid = Number(pidMatch[1])
    if (!isProcessAlive(pid)) return []
    return [{ pid, registrationFilePath: join(registrationDirectory, fileName) }]
  })
}

/**
 * 生きている Claude Code セッションそれぞれの、pid といまの作業ディレクトリを集める。
 * 作業ディレクトリは会話ログの最後に記録された cwd を使い、会話ログがまだ無いセッションは登録ファイルの cwd（起動したフォルダ）を使う。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @returns {{ pid: number, workingDirectory: string }[]} セッションの pid と作業ディレクトリ
 * @throws {TechnicalError} 登録ファイルを読めない・sessionId か cwd が無い・会話ログの末尾に cwd を持つ行が無いとき
 * @throws {Error} 会話ログのディレクトリ・ファイルを読めないとき（fs のエラーをそのまま通す）
 */
export function readLiveSessions(configDirectory) {
  const projectsDirectory = join(configDirectory, 'projects')
  return listLiveSessionRegistrations(configDirectory).map(({ pid, registrationFilePath }) => {
    const { sessionId, cwd } = readSessionRegistration(registrationFilePath)
    const workingDirectory =
      readLastTranscriptWorkingDirectory({ projectsDirectory, sessionId }) ?? cwd
    return { pid, workingDirectory }
  })
}

/**
 * 生きている Claude Code セッションそれぞれの、いまの作業ディレクトリを集める。引き方は readLiveSessions と同じ。
 *
 * @param {string} configDirectory Claude Code の設定ディレクトリ
 * @returns {string[]} 作業ディレクトリ
 * @throws {TechnicalError} readLiveSessions と同じ
 * @throws {Error} readLiveSessions と同じ
 */
export function readLiveSessionWorkingDirectories(configDirectory) {
  return readLiveSessions(configDirectory).map(({ workingDirectory }) => workingDirectory)
}

/**
 * セッションの作業ディレクトリが、基準のディレクトリそのものか、その中にあるかを返す。
 * 作業ディレクトリのシンボリックリンクは解いてから比べる。解けなければ、記録されたままのパスで比べる。
 *
 * @param {{ workingDirectory: string, directoryPath: string }} params
 *   workingDirectory: セッションに記録された作業ディレクトリ（実在しなくてもよい） /
 *   directoryPath: 基準のディレクトリ。リンクは解かないので、要るなら解いて渡す
 * @returns {boolean} 同じか中にあれば true
 */
export function isWorkingDirectoryInside({ workingDirectory, directoryPath }) {
  // relative は、Windows では大文字・小文字の違いを同じとみなす
  const relativePath = relative(directoryPath, resolveRecordedWorkingDirectory(workingDirectory))
  return relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
}

/**
 * 記録された作業ディレクトリの、シンボリックリンクを解いたパスを返す。
 *
 * @param {string} workingDirectory 記録された作業ディレクトリ
 * @returns {string} 解いたパス。パスが無いなどで解けなければ workingDirectory
 */
function resolveRecordedWorkingDirectory(workingDirectory) {
  try {
    return realpathSync(workingDirectory)
  } catch {
    // 消えたフォルダを作業中のフォルダに持つセッションもあるので、記録されたままのパスで比べる
    return workingDirectory
  }
}

/**
 * 登録ファイルから、そのセッションの起動したフォルダを読む。
 *
 * @param {string} registrationFilePath 登録ファイルのパス
 * @returns {string | undefined} 起動したフォルダ。読めない・JSON が壊れている・cwd が無い・空文字なら undefined
 */
export function readRegisteredWorkingDirectory(registrationFilePath) {
  try {
    return parseSessionRegistration(registrationFilePath).cwd
  } catch {
    return undefined
  }
}

/**
 * 登録ファイルから、セッションの ID と起動したフォルダを読む。
 *
 * @param {string} registrationFilePath 登録ファイルのパス
 * @returns {{ sessionId: string, cwd: string }} セッションの ID と、登録時の作業ディレクトリ
 * @throws {TechnicalError} 読めない・JSON が壊れている・sessionId か cwd が無い（文字列でない・cwd が空文字）とき。メッセージはファイルのパスを含む
 */
function readSessionRegistration(registrationFilePath) {
  let registration
  try {
    registration = parseSessionRegistration(registrationFilePath)
  } catch (error) {
    throw new TechnicalError(
      `登録ファイルを読めません: ${registrationFilePath}: ${error.message}`,
      {
        cause: error
      }
    )
  }
  const { sessionId, cwd } = registration
  if (sessionId === undefined || cwd === undefined) {
    throw new TechnicalError(
      `登録ファイルに sessionId か cwd がありません: ${registrationFilePath}`
    )
  }
  return { sessionId, cwd }
}

/**
 * 登録ファイルを読み、セッションの ID と起動したフォルダを取り出す。
 *
 * @param {string} registrationFilePath 登録ファイルのパス
 * @returns {{ sessionId: string | undefined, cwd: string | undefined }}
 *   セッションの ID と登録時の作業ディレクトリ。無い・文字列でない・cwd が空文字のものは undefined
 * @throws {Error} 読めない・JSON が壊れているとき
 */
function parseSessionRegistration(registrationFilePath) {
  const { sessionId, cwd } = JSON.parse(readFileSync(registrationFilePath, 'utf8')) ?? {}
  return {
    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
    cwd: typeof cwd === 'string' && cwd !== '' ? cwd : undefined
  }
}

/**
 * セッションの会話ログから、最後に記録された作業ディレクトリを読む。
 *
 * @param {{ projectsDirectory: string, sessionId: string }} params
 *   projectsDirectory: 会話ログを置く `<設定ディレクトリ>/projects` / sessionId: 調べるセッションの ID
 * @returns {string | undefined} 作業ディレクトリ。会話ログがまだ無ければ undefined
 * @throws {TechnicalError} 会話ログの末尾に cwd を持つ行が無いとき
 */
function readLastTranscriptWorkingDirectory({ projectsDirectory, sessionId }) {
  const transcriptPath = readdirSync(projectsDirectory)
    .map((projectName) => join(projectsDirectory, projectName, `${sessionId}.jsonl`))
    .find((path) => existsSync(path))
  if (transcriptPath === undefined) return undefined
  const lines = readFileTail(transcriptPath, TRANSCRIPT_TAIL_BYTES).split('\n').reverse()
  for (const line of lines) {
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue // 途中から読んだ先頭の行と、書きかけの行
    }
    if (typeof record?.cwd === 'string' && record.cwd !== '') return record.cwd
  }
  throw new TechnicalError(`会話ログの末尾に cwd がありません: ${transcriptPath}`)
}

/**
 * ファイルの末尾を読む。
 *
 * @param {string} path 読むファイル
 * @param {number} byteCount 末尾から読むバイト数の上限
 * @returns {string} 読んだ内容。先頭は行の途中から始まりうる
 */
function readFileTail(path, byteCount) {
  const fileDescriptor = openSync(path, 'r')
  try {
    const { size } = fstatSync(fileDescriptor)
    const length = Math.min(size, byteCount)
    const buffer = Buffer.alloc(length)
    readSync(fileDescriptor, buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    closeSync(fileDescriptor)
  }
}

/**
 * @typedef {object} TranscriptDocumentReference 会話ログの1行から取り出した、文書の読み込みの手がかり
 * @property {number} timestamp 記録の時刻（エポックミリ秒）
 * @property {string} cwd 記録したときの作業ディレクトリ
 * @property {'skill' | 'subagent' | 'nestedMemory' | 'read'} kind 手がかりの種類。
 *   skill: Skill ツールの呼び出しか、人間が打った `/コマンド` / subagent: SubAgent の起動 /
 *   nestedMemory: Rule の読み込み / read: Read ツールの呼び出し
 * @property {string} target skill は Skill 名、subagent は種類名、nestedMemory と read はファイルの絶対パス
 */

/**
 * 会話ログ（`<設定ディレクトリ>/projects/<プロジェクト>/` 直下と、その `<セッションID>/subagents/`）から、
 * 文書の読み込みの手がかりを取り出す。読めないファイル・壊れた行は飛ばす。
 *
 * @param {{ configDirectory: string, since: number }} params
 *   configDirectory: Claude Code の設定ディレクトリ /
 *   since: この時刻（エポックミリ秒）以後の記録だけを返す。これより前に更新が止まったファイルは読まずに飛ばす
 * @returns {TranscriptDocumentReference[] | undefined} 手がかり。`<設定ディレクトリ>/projects` を読めなければ undefined
 */
export function readTranscriptDocumentReferences({ configDirectory, since }) {
  const projectsDirectory = join(configDirectory, 'projects')
  const projectDirectories = listChildPaths(projectsDirectory)
  if (projectDirectories === undefined) return undefined
  const seenRecordIds = new Set()
  return projectDirectories
    .flatMap(listTranscriptPaths)
    .filter((path) => isModifiedSince(path, since))
    .flatMap((path) => readDocumentReferencesFromTranscript(path, seenRecordIds))
    .filter(({ timestamp }) => timestamp >= since)
}

/**
 * @param {string} directoryPath 読むディレクトリ
 * @returns {string[] | undefined} 直下の項目のパス。読めなければ undefined
 */
function listChildPaths(directoryPath) {
  try {
    return readdirSync(directoryPath).map((name) => join(directoryPath, name))
  } catch {
    return undefined
  }
}

/**
 * @param {string} projectDirectory `<設定ディレクトリ>/projects/<プロジェクト>`
 * @returns {string[]} 直下の会話ログと、`<セッションID>/subagents/` の会話ログのパス
 */
function listTranscriptPaths(projectDirectory) {
  const childPaths = listChildPaths(projectDirectory) ?? []
  const isTranscript = (path) => path.endsWith('.jsonl')
  const subagentTranscriptPaths = childPaths
    .filter((path) => !isTranscript(path))
    .flatMap((path) => listChildPaths(join(path, 'subagents')) ?? [])
    .filter(isTranscript)
  return [...childPaths.filter(isTranscript), ...subagentTranscriptPaths]
}

/**
 * @param {string} path 調べるファイル
 * @param {number} modifiedSince 基準の時刻（エポックミリ秒）
 * @returns {boolean} 基準の時刻以後に更新されていれば true。調べられなければ false
 */
function isModifiedSince(path, modifiedSince) {
  try {
    return statSync(path).mtimeMs >= modifiedSince
  } catch {
    return false
  }
}

/**
 * 会話ログ1つから、文書の読み込みの手がかりを取り出す。
 *
 * @param {string} transcriptPath 会話ログのパス
 * @param {Set<string>} seenRecordIds 取り出し済みの記録の uuid。取り出した記録の uuid を足す
 * @returns {TranscriptDocumentReference[]} 手がかり。ファイルを読めなければ空
 */
function readDocumentReferencesFromTranscript(transcriptPath, seenRecordIds) {
  let text
  try {
    text = readFileSync(transcriptPath, 'utf8')
  } catch {
    return []
  }
  return text.split('\n').flatMap((line) => {
    if (!DOCUMENT_REFERENCE_LINE_MARKERS.some((marker) => line.includes(marker))) return []
    let record
    try {
      record = JSON.parse(line)
    } catch {
      return [] // 書きかけの行と、壊れた行
    }
    if (typeof record?.uuid === 'string') {
      if (seenRecordIds.has(record.uuid)) return []
      seenRecordIds.add(record.uuid)
    }
    const timestamp = Date.parse(record?.timestamp)
    const { cwd } = record ?? {}
    if (Number.isNaN(timestamp) || typeof cwd !== 'string' || cwd === '') return []
    return extractDocumentReferenceTargets(record).map(({ kind, target }) => ({
      timestamp,
      cwd,
      kind,
      target
    }))
  })
}

/**
 * 記録の種類ごとに決まった場所から、文書の手がかりを取り出す。
 *
 * @param {Record<string, unknown>} record 会話ログの1行
 * @returns {Array<{ kind: TranscriptDocumentReference['kind'], target: string }>} 手がかり
 */
function extractDocumentReferenceTargets(record) {
  if (record.type === 'attachment') {
    const { attachment } = record
    return attachment?.type === 'nested_memory' && typeof attachment.path === 'string'
      ? [{ kind: 'nestedMemory', target: attachment.path }]
      : []
  }
  const content = record.message?.content
  if (record.type === 'assistant' && Array.isArray(content)) {
    return content.flatMap(extractToolUseReferenceTarget)
  }
  if (record.type === 'user') {
    return readUserMessageTexts(content)
      .filter((text) => typeof text === 'string')
      .flatMap((text) => [...text.matchAll(COMMAND_NAME_PATTERN)])
      .map((match) => ({ kind: 'skill', target: match[1] }))
  }
  return []
}

/**
 * @param {unknown} contentBlock アシスタントの発言の要素
 * @returns {Array<{ kind: TranscriptDocumentReference['kind'], target: string }>} ツール呼び出しの手がかり。無ければ空
 */
function extractToolUseReferenceTarget(contentBlock) {
  if (contentBlock?.type !== 'tool_use') return []
  const input = contentBlock.input ?? {}
  if (contentBlock.name === 'Skill' && typeof input.skill === 'string') {
    return [{ kind: 'skill', target: input.skill }]
  }
  if (contentBlock.name === SUBAGENT_TOOL_NAME && typeof input.subagent_type === 'string') {
    return [{ kind: 'subagent', target: input.subagent_type }]
  }
  if (contentBlock.name === 'Read' && typeof input.file_path === 'string') {
    return [{ kind: 'read', target: input.file_path }]
  }
  return []
}

/**
 * @param {unknown} content 人間の発言の message.content
 * @returns {string[]} 本文。文字列か text 要素の配列でなければ空。tool_result 要素は含めない
 */
function readUserMessageTexts(content) {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  return content
    .filter((contentBlock) => contentBlock?.type === 'text')
    .map((contentBlock) => contentBlock.text)
}
