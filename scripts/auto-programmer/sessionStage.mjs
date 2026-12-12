// 責務: claude セッション1つの中で、いま何の段（どの Skill を進めているところか）かを決め、段ごとの開始・終了の時刻を持つ。
//
// 設計意図（WHY）:
// - 段の区切りの規則を1か所に置く。段を表示する側が別々に規則を持つと、片方だけ直したときに段の名前や長さが食い違う。
// - 段はセッションのコマンドで始め、`Skill` の `tool_use` が来るたびに切り替える。Skill の終わりはイベントに出ない
//   （Skill の手順は同じ会話の中で進む）ので、次の Skill が来るまで同じ段に居るとみなす。
// - 表に無い名前は、名前のまま段にする。Skill が増えても段が欠けず、表を直すまでの間も何の段かは読める。
// - import を持たない。時刻は呼び出し側が渡すので、時計にもプロセスにも触れずに確かめられる。

// セッションのコマンドと Skill の名前（先頭の `/` を除く）から、画面に出す段の名前を引く表。
// 載せるのは、無人セッションのコマンドと、`/auto-dev` と Issue の「実装フロー（使用するSkill）」が起動する Skill である
const SESSION_STAGE_NAMES = new Map([
  ['issue-check', 'Issue の監査中'],
  ['auto-dev', '実装中'],
  ['auto-fix-ci', 'CI の修正中'],
  ['auto-resolve-conflict', '衝突の解消中'],
  ['issue-split', 'Issue の分割中'],
  ['code-dev', 'アプリの実装中'],
  ['cdk-dev', 'CDK の実装中'],
  ['design', '設計書の更新中'],
  ['create-adr', 'ADR の作成中'],
  ['code-review', 'コードのレビュー中'],
  ['quick-code-review', 'コードの軽いレビュー中'],
  ['cdk-review', 'CDK のレビュー中'],
  ['arch-review', '設計のレビュー中'],
  ['actions-review', 'workflow のレビュー中'],
  ['doc-review', '文書のレビュー中'],
  ['quick-doc-review', '文書の軽いレビュー中'],
  ['prune-slide', 'スライドの削り込み中'],
  ['skill-review', 'Skill の設計のレビュー中'],
  ['requirements-review', '要件定義書のレビュー中'],
  ['code-ci', '実装後のテスト中'],
  ['cdk-ci', 'CDK の実装後のテスト中'],
  ['git-commit', 'コミット中'],
  ['pr-body', 'PR 本文の差し替え中']
])

/** @typedef {{ stageName: string, startedAtMs: number, finishedAtMs: number }} SessionStage 終わった段1つ。時刻は UNIX エポックからのミリ秒 */

/**
 * セッションのコマンドか Skill の名前から、画面に出す段の名前を引く。
 *
 * @param {string} commandOrSkillName スラッシュコマンド（引数を含んでよい。例 `/auto-dev 12`）か Skill の名前（例 `code-ci`）
 * @returns {string} 表にあれば日本語の段の名前、無ければ引数を除いた入力のまま（先頭の `/` も残す。例 `/hello 1` → `/hello`、`hello` → `hello`）
 */
function lookUpSessionStageName(commandOrSkillName) {
  const [commandName = ''] = commandOrSkillName.trim().split(/\s+/)
  return SESSION_STAGE_NAMES.get(commandName.replace(/^\//, '')) ?? commandName
}

/**
 * イベントから、起動された Skill の名前を取り出す。subagent の中のイベント（`parent_tool_use_id` が入る）は見ない。
 * 段は本体の会話が進めている作業で区切るため。
 *
 * @param {Record<string, unknown>} sessionEvent stream-json の1行を読んだイベント
 * @returns {string | null} `Skill` の `tool_use` の `input.skill`（1つのイベントに複数あれば最後のもの）。無ければ null
 */
export function pickInvokedSkillName(sessionEvent) {
  if (sessionEvent.type !== 'assistant' || typeof sessionEvent.parent_tool_use_id === 'string')
    return null
  const messageContent = /** @type {{ content?: unknown } | undefined} */ (sessionEvent.message)
    ?.content
  if (!Array.isArray(messageContent)) return null
  const skillNames = messageContent
    .filter((contentBlock) => contentBlock?.type === 'tool_use' && contentBlock.name === 'Skill')
    .map((contentBlock) => contentBlock.input?.skill)
    .filter((skillName) => typeof skillName === 'string' && skillName !== '')
  return skillNames.at(-1) ?? null
}

/**
 * セッション1つぶんの段の移り変わりを記録する入れ物を作る。最初の段はセッションのコマンドで決まる。
 *
 * @param {{ slashCommand: string, startedAtMs: number }} params セッションのスラッシュコマンド（引数を含む）・セッションを始めた時刻（ミリ秒）
 * @returns {{ recordSessionEvent: (sessionEvent: Record<string, unknown>, atMs: number) => void, recordInvokedSkillName: (skillName: string, atMs: number) => void, readCurrentStage: () => { stageName: string, startedAtMs: number }, finish: (atMs: number) => SessionStage[] }} イベントを受けて段を切り替える関数・起動された Skill の名前（pickInvokedSkillName で取り出したもの）を受けて段を切り替える関数・いまの段を返す関数・いまの段を閉じて、終わった段を古い順に返す関数
 */
export function createSessionStageTimeline({ slashCommand, startedAtMs }) {
  /** @type {SessionStage[]} */
  const finishedStages = []
  let currentStage = { stageName: lookUpSessionStageName(slashCommand), startedAtMs }

  const closeCurrentStage = (atMs) => {
    finishedStages.push({ ...currentStage, finishedAtMs: atMs })
  }
  const recordInvokedSkillName = (skillName, atMs) => {
    const stageName = lookUpSessionStageName(skillName)
    // 同じ Skill を続けて起動しても、段は1つのまま伸ばす
    if (stageName === currentStage.stageName) return
    closeCurrentStage(atMs)
    currentStage = { stageName, startedAtMs: atMs }
  }

  return {
    recordSessionEvent: (sessionEvent, atMs) => {
      const skillName = pickInvokedSkillName(sessionEvent)
      if (skillName !== null) recordInvokedSkillName(skillName, atMs)
    },
    // 記録を読み直す側（sessionEventLog.mjs）は、イベントを全部持たずに Skill の名前と時刻だけを持つので、名前で受ける入口を分ける
    recordInvokedSkillName,
    readCurrentStage: () => ({ ...currentStage }),
    finish: (atMs) => {
      closeCurrentStage(atMs)
      return [...finishedStages]
    }
  }
}

/**
 * 終わった段を、段の名前ごとの合計時間にまとめる。同じ名前の段が離れて何度か現れたら、足し合わせる。
 *
 * @param {SessionStage[]} sessionStages 終わった段（古い順）
 * @returns {{ stageName: string, totalMs: number }[]} 段の名前ごとの合計時間（ミリ秒）。並びは、その名前が初めて現れた順
 */
export function sumStageDurations(sessionStages) {
  /** @type {Map<string, number>} */
  const totalMsByStageName = new Map()
  for (const { stageName, startedAtMs, finishedAtMs } of sessionStages) {
    const stageMs = Math.max(0, finishedAtMs - startedAtMs)
    totalMsByStageName.set(stageName, (totalMsByStageName.get(stageName) ?? 0) + stageMs)
  }
  return [...totalMsByStageName].map(([stageName, totalMs]) => ({ stageName, totalMs }))
}
