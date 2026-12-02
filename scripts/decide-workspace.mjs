#!/usr/bin/env node
// 責務: 着手する AI が、いまの作業フォルダで進むか、固定の worktree（使い回す追加の作業フォルダ）を取るかを決め、
//   1行目の先頭の語と、取るときの手順で返すことのみを担う。CLAUDE.md が着手時に打たせる。
//
// 設計意図（WHY）:
// - 判定は、セッションの数と作業フォルダの場所で一意に決まるので、文章で読ませずコードに置く。
//   1行目の先頭の語（`元のフォルダで進む：`・`固定の worktree を取る：`）はここだけが持ち、CLAUDE.md には写さない
// - worktree を取る手順は出力に載せる。`EnterWorktree` は AI のツールで、スクリプトから呼べない
// - 固定の worktree の中かを先に確かめ、中なら数えずに取らせる。中で数えると、自分だけなら `元のフォルダで進む：` になり、
//   claim-worktree-slot が打たれず、作業ブランチと依存が揃わない
// - 中かは claim-worktree-slot と同じ findSlotContainingDirectory で引く。自前で比べると、シンボリックリンクや大文字・小文字の扱いが
//   claim-worktree-slot と食い違う（Issue #2077）
// - 数えられない・判定できないときは、取る側に倒す。別セッションの `git switch` で自分のコミットが別ブランチに乗る方が、
//   worktree を余分に取るより害が大きい。出力はそのまま従える指示なので、終了コードは常に 0 にする
// - 判定できない理由も標準エラーに分けず、1行目に入れる。Bash は標準エラーもまとめて返すので、
//   先に出ると1行目が指示でなくなる
//
// 使い方: npm run --silent decide-workspace
//   `--silent` が無いと、npm が先に `> root@1.0.0 …` の見出し行を出し、1行目が判定の語にならない

import { countClaudeSessionsInWorktree } from './count-claude-sessions-in-worktree.mjs'
import { resolveClaudeConfigDirectory } from './liveClaudeSessions.mjs'
import { runCommand } from './runCommand.mjs'
import { findSlotContainingDirectory, listWorktreeSlots } from './worktreeSlots.mjs'

/**
 * @typedef {{ headline: string, guidanceLines: string[] }} DecisionOutput
 *   1行目（先頭が判定の語）と、続けて出す案内の行
 */

const CLAIM_GUIDANCE_LINES = [
  '起動済みの subagent は起動時の作業フォルダで動き続け、途中で worktree に入ると、その Bash が隔離ガードに拒まれます。subagent を起動する前に、次の手順を終えてください',
  '次のコマンドを、Bash ツールに run_in_background: true と timeout: 7200000 を指定して打ち、終了の通知を待ってください（npm ci に約20分かかる PC があり、フォアグラウンドの上限（10分）にも、timeout を省いたバックグラウンドの上限（10分）にも収まりません）。空きの確認、作業ブランチの切り替え、依存の導入は、このコマンドが行います',
  '  npm run -s claim-worktree-slot -- <作業ブランチ名>',
  '成功した（終了コード 0）：出力の最後の行が worktree のパスです。そのパスに EnterWorktree（path 指定）で入って作業してください。もとから中に居るなら、入り直しません。cd ではセッションが移らず、ターン末ゲートも worktree を見ません',
  '止まった（終了コード 0 以外）：出力された理由を人間に知らせ、編集せずに止まってください。ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）',
  '固定の worktree は、マージの後も消さずに使い回します'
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
      guidanceLines: []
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
    guidanceLines: CLAIM_GUIDANCE_LINES
  }
}
