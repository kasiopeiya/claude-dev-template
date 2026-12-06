#!/usr/bin/env node
// 責務: 着手する AI が、いまの作業フォルダで進むか、固定の worktree（使い回す追加の作業フォルダ）を取るかを決め、
//   1行目の先頭の語と、続けて従う手順で返すことのみを担う。CLAUDE.md が着手時に打たせる。
//
// 設計意図（WHY）:
// - 元のフォルダで動く claude が自分1つなら、元のフォルダで進む。別セッションの `git switch` に巻き込まれないので、
//   固定の worktree を取る手間（npm ci に約20分）を払わずに済む。固定の worktree は、元のフォルダに別のセッションが
//   居るときのために空けておく（ADR-015）
// - 2つ以上、または数えられないときは、固定の worktree を取る。別セッションの `git switch` で自分のコミットが
//   別ブランチに乗る方が、worktree を余分に取るより害が大きい
// - 固定の worktree の中から打ったときは、数えずに取らせる。中で数えると中のセッションしか数えず、元のフォルダの並行セッションを
//   見落とす。取るコマンドが、作業ブランチと依存も揃える
// - 中かは claim-worktree-slot と同じ findSlotContainingDirectory で引く。自前で比べると、シンボリックリンクや大文字・小文字の扱いが
//   claim-worktree-slot と食い違う（Issue #2077）
// - 取る手順が止まったら、元のフォルダへ移らず止める。取る手順に回るのは、元のフォルダに別の claude が居る（または数えられない）
//   ときだけで、移ると別セッションの `git switch` に巻き込まれる。作業ブランチをほかの場所が使っているとき（終了コード 2）も、
//   git は1つのブランチを2か所で開かないので、元のフォルダへ移っても作業できない
// - 空きが無いときは claim-worktree-slot が番号を作り足して取るので、止まるのは、作り足しても解けない失敗に限る
// - AI が別の方法で作業場を作ることは禁じる。作業ブランチと依存が揃わず、掃除スクリプトの保護の外になるため。
//   作り足した旨は取るコマンドが出力に出すので、AI から人間へ一行で伝えさせる。取るコマンドはバックグラウンドで
//   打たれ、人間は出力を見ない
// - 元のフォルダで進むときの作業ブランチへの切り替えは、claim-worktree-slot の switchToWorkBranch と同じ3つの場合に分ける。
//   ほかの固定の worktree が作業ブランチを開いていて切り替えが失敗したら、その固定の worktree を取る手順に回す
// - 判定の語（`元のフォルダで進む：`・`固定の worktree を取る：`）はここだけが持ち、CLAUDE.md には写さない
// - 手順は出力に載せる。`EnterWorktree` は AI のツールで、スクリプトから呼べない
// - 数えられない・判定できないときは、取る側に倒す。出力はそのまま従える指示なので、終了コードは常に 0 にする
// - 判定できない理由も標準エラーに分けず、1行目に入れる。Bash は標準エラーもまとめて返すので、
//   先に出ると1行目が指示でなくなる
//
// 使い方: npm run --silent decide-workspace
//   `--silent` が無いと、npm が先に `> root@1.0.0 …` の見出し行を出し、1行目が判定の語にならない

import { countClaudeSessionsInWorktree } from './count-claude-sessions-in-worktree.mjs'
import { resolveClaudeConfigDirectory } from './liveClaudeSessions.mjs'
import { runCommand } from './runCommand.mjs'
import {
  CREATED_SLOT_NOTICE_HEADLINE,
  findSlotContainingDirectory,
  listWorktreeSlots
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

const STOP_LINES = [
  '止まった（終了コード 0 以外）：出力された理由を人間に知らせ、編集せずに止まってください。元のフォルダでも編集しません（別の claude が居るか数えられず、作業ブランチをほかの場所が使っているときは同じブランチを開けないためです）。ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）。空きが無いときの番号の作り足しは、取るコマンドが行います',
  '固定の worktree は、マージの後も消さずに使い回します'
]

const SWITCH_TO_WORK_BRANCH_LINES = [
  '編集の前に、作業ブランチ（<作業ブランチ名>）へ切り替えてください。次の3つの場合のうち、当たるものを1つ打ちます',
  '  同名のローカルブランチがある（`git branch --list <作業ブランチ名>` に出る）：`git switch <作業ブランチ名>`',
  '  origin にだけある（`git ls-remote origin refs/heads/<作業ブランチ名>` に出る）：`git fetch origin <作業ブランチ名>` のあと、`git switch --track -c <作業ブランチ名> refs/remotes/origin/<作業ブランチ名>`',
  '  どちらにも無い：`git fetch origin <デフォルトブランチ名>` のあと、`git switch --no-track -c <作業ブランチ名> refs/remotes/origin/<デフォルトブランチ名>`。デフォルトブランチ名は `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name` で引きます',
  'ほかの固定の worktree がその作業ブランチを開いていて、切り替えが失敗したら、元のフォルダでは作業できません。編集せずに、次の手順でその固定の worktree を取ってください'
]

let decisionOutput
try {
  decisionOutput = decideWorkspace({
    configDirectory: resolveClaudeConfigDirectory(process.env)
  })
} catch (error) {
  const reason = error.message.replace(/\s*\n\s*/g, ' ').trim()
  decisionOutput = buildClaimOutput(`判定できません（${reason}）`)
}
console.log([decisionOutput.headline, ...decisionOutput.guidanceLines].join('\n'))

/**
 * いまの作業フォルダで進むか、固定の worktree を取るかを決める。
 *
 * @param {{ configDirectory: string }} params configDirectory: Claude Code の設定ディレクトリ
 * @returns {DecisionOutput} 判定の出力
 * @throws {TechnicalError} git が失敗したとき・セッションを数える途中で失敗したとき
 * @throws {Error} 登録ディレクトリを読めないとき・ps が失敗したとき
 */
function decideWorkspace({ configDirectory }) {
  const occupiedSlot = findOccupiedSlot()
  if (occupiedSlot !== undefined) {
    return buildClaimOutput(
      `${occupiedSlot.slotNumber}番の固定の worktree の中に居ます（中でも、作業ブランチと依存を揃えるために取ります）`
    )
  }
  const sessionCount = countClaudeSessionsInWorktree({ configDirectory })
  if (sessionCount === 1) {
    return {
      headline:
        '元のフォルダで進む：同じ作業ツリーの claude セッションは1つなので、いまの作業フォルダで編集してください',
      guidanceLines: [...SWITCH_TO_WORK_BRANCH_LINES, ...CLAIM_GUIDANCE_LINES, ...STOP_LINES]
    }
  }
  // 数えている自分が居るので、正しく数えれば 1 以上になる。0 は数えられていない
  return buildClaimOutput(
    sessionCount === 0
      ? '同じ作業ツリーの claude セッションを数えられません'
      : `同じ作業ツリーで claude セッションが ${sessionCount} 個動いています`
  )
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
 * @param {string} reason 取る理由
 * @returns {DecisionOutput} 判定の出力
 */
function buildClaimOutput(reason) {
  return {
    headline: `固定の worktree を取る：${reason}。続く行の手順に従ってください`,
    guidanceLines: [...CLAIM_GUIDANCE_LINES, ...STOP_LINES]
  }
}
