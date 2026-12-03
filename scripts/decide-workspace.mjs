#!/usr/bin/env node
// 責務: 着手する AI に、固定の worktree（使い回す追加の作業フォルダ）を取る手順と、取れなかったときの手順を、
//   1行目の先頭の語に続けて返すことのみを担う。CLAUDE.md が着手時に打たせる。
//
// 設計意図（WHY）:
// - 元のフォルダで単独で動くときも、まず固定の worktree を取らせる。元のフォルダは人間と後から来るセッションに空けておき、
//   作業ブランチに切り替わったまま残らないようにする（Issue #2137）
// - 取れなかったときだけ、元のフォルダの claude セッションが自分1つなら元のフォルダで進ませる。空きが無いときは
//   claim-worktree-slot が番号を作り足して取るので、取れないのは、作り足しても解けない失敗（作り足す番号の作成・
//   ブランチの切り替え・npm ci の失敗・作業ブランチをほかの場所が使っていることなど）に限る。作業ブランチをほかの場所が
//   使っているとき以外は、単独なら別セッションの `git switch` に巻き込まれないので、止めて人間の手間を増やすより進む方がよい
// - ただし、終了コード 2（作業ブランチをほかの場所が使っている）なら、元のフォルダへ移らず止める。git は1つのブランチを
//   2か所で開かないので、元のフォルダへ移っても同じブランチで作業できない。数える手順に回すと、自分1つの結果が出て
//   進んでしまう。判定は文面でなく終了コードで行う（理由は claim-worktree-slot.mjs の WHY）
// - AI が別の方法で作業場を作ることは禁じる。作業ブランチと依存が揃わず、掃除スクリプトの保護の外になるため。
//   作り足した旨は取るコマンドが出力に出すので、AI から人間へ一行で伝えさせる。取るコマンドはバックグラウンドで
//   打たれ、人間は出力を見ないため
// - 固定の worktree の中から打ったときは、取れなくても元のフォルダへ移らせず止める。中で数えると中のセッションしか
//   数えず、元のフォルダの並行セッションを見落とす
// - 中かは claim-worktree-slot と同じ findSlotContainingDirectory で引く。自前で比べると、シンボリックリンクや大文字・小文字の扱いが
//   claim-worktree-slot と食い違う（Issue #2077）
// - 判定の語（`固定の worktree を取る：`）はここだけが持ち、CLAUDE.md には写さない
// - 手順は出力に載せる。`EnterWorktree` は AI のツールで、スクリプトから呼べない
// - 中かを判定できないときも、元のフォルダから打った扱いにはせず、止まる側の手順を出す。出力はそのまま従える指示なので、
//   終了コードは常に 0 にする
// - 判定できない理由も標準エラーに分けず、1行目に入れる。Bash は標準エラーもまとめて返すので、
//   先に出ると1行目が指示でなくなる
//
// 使い方: npm run --silent decide-workspace
//   `--silent` が無いと、npm が先に `> root@1.0.0 …` の見出し行を出し、1行目が判定の語にならない

import { runCommand } from './runCommand.mjs'
import {
  CREATED_SLOT_NOTICE_HEADLINE,
  findSlotContainingDirectory,
  listWorktreeSlots,
  WORK_BRANCH_HELD_EXIT_CODE
} from './worktreeSlots.mjs'

/**
 * @typedef {{ headline: string, guidanceLines: string[] }} DecisionOutput
 *   1行目（先頭が判定の語）と、続けて出す案内の行
 */

const CLAIM_GUIDANCE_LINES = [
  '起動済みの subagent は起動時の作業フォルダで動き続け、途中で worktree に入ると、その Bash が隔離ガードに拒まれます。subagent を起動する前に、次の手順を終えてください',
  '次のコマンドを、Bash ツールに run_in_background: true と timeout: 7200000 を指定して打ち、終了の通知を待ってください（npm ci に約20分かかる PC があり、フォアグラウンドの上限（10分）にも、timeout を省いたバックグラウンドの上限（10分）にも収まりません）。空きの確認、作業ブランチの切り替え、依存の導入は、このコマンドが行います',
  '  npm run -s claim-worktree-slot -- <作業ブランチ名>',
  '成功した（終了コード 0）：出力の最後の行が worktree のパスです。そのパスに EnterWorktree（path 指定）で入って作業してください。もとから中に居るなら、入り直しません。cd ではセッションが移らず、ターン末ゲートも worktree を見ません',
  `成功したときの出力に「${CREATED_SLOT_NOTICE_HEADLINE}」の行があれば、空いた番号が無く、番号を作り足して取ったということです。作った番号と、既存の番号が使えなかった理由を、人間に一行で伝えてください（作り足した worktree は消えずに残るので、人間が気づけるようにするためです）`
]

const FALLBACK_TO_ORIGINAL_FOLDER_LINES = [
  `止まった（終了コード ${WORK_BRANCH_HELD_EXIT_CODE}）：作業ブランチをほかの場所（別のセッションが作業中の番号など）が使っています。元のフォルダへ移らず、出力の理由を人間に知らせ、編集せずに止まってください。元のフォルダへ移っても、同じブランチは開けません`,
  `止まった（終了コード 0 と ${WORK_BRANCH_HELD_EXIT_CODE} 以外）：\`npm run -s count-claude-sessions-in-worktree\` を打ってください。出力が 1 なら、元のフォルダで動く claude は自分だけなので、いまの作業フォルダ（元のフォルダ）で編集してください。1 以外か、コマンドが失敗したら、claim-worktree-slot が出した理由を人間に知らせ、編集せずに止まってください`,
  'どの止まり方でも、ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）。空きが無いときの番号の作り足しは、取るコマンドが行います',
  '固定の worktree は、マージの後も消さずに使い回します'
]

const STOP_LINES = [
  '止まった（終了コード 0 以外）：出力された理由を人間に知らせ、編集せずに止まってください。ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）。空きが無いときの番号の作り足しは、取るコマンドが行います',
  '固定の worktree は、マージの後も消さずに使い回します'
]

let decisionOutput
try {
  decisionOutput = decideWorkspace()
} catch (error) {
  const reason = error.message.replace(/\s*\n\s*/g, ' ').trim()
  decisionOutput = buildClaimOutput({
    reason: `固定の worktree の中かを判定できません（${reason}）`,
    failureLines: STOP_LINES
  })
}
console.log([decisionOutput.headline, ...decisionOutput.guidanceLines].join('\n'))

/**
 * 固定の worktree を取らせる出力を、いまの作業フォルダに合わせて組む。
 *
 * @returns {DecisionOutput} 判定の出力
 * @throws {TechnicalError} git が失敗したとき
 */
function decideWorkspace() {
  const occupiedSlot = findOccupiedSlot()
  if (occupiedSlot !== undefined) {
    return buildClaimOutput({
      reason: `${occupiedSlot.slotNumber}番の固定の worktree の中に居ます（中でも、作業ブランチと依存を揃えるために取ります）`,
      failureLines: STOP_LINES
    })
  }
  return buildClaimOutput({
    reason: '元のフォルダより先に、固定の worktree を使います',
    failureLines: FALLBACK_TO_ORIGINAL_FOLDER_LINES
  })
}

/**
 * いまの作業ディレクトリが中にある固定の worktree を引く。
 *
 * @returns {ReturnType<typeof listWorktreeSlots>[number] | undefined} 中に居る固定の worktree。どれの外でもあれば undefined
 * @throws {TechnicalError} git が失敗したとき
 */
function findOccupiedSlot() {
  const gitCommonDirectory = runCommand('git', [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir'
  ])
  return findSlotContainingDirectory({
    slots: listWorktreeSlots(gitCommonDirectory),
    workingDirectory: process.cwd()
  })
}

/**
 * 固定の worktree を取らせるときの出力を組む。
 *
 * @param {{ reason: string, failureLines: string[] }} params reason: 1行目に載せる理由 / failureLines: 取れなかったときの手順の行
 * @returns {DecisionOutput} 判定の出力
 */
function buildClaimOutput({ reason, failureLines }) {
  return {
    headline: `固定の worktree を取る：${reason}。続く行の手順に従ってください`,
    guidanceLines: [...CLAIM_GUIDANCE_LINES, ...failureLines]
  }
}
