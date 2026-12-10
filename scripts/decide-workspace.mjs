#!/usr/bin/env node
// 責務: 着手する AI が、固定の worktree（使い回す追加の作業フォルダ）を取るか、取れなければ元のフォルダで進むかを決め、
//   1行目の先頭の語と、続けて従う手順で返すことのみを担う。CLAUDE.md が着手時に打たせる。
//
// 設計意図（WHY）:
// - 元のフォルダから打ったときは、空いている固定の worktree を先に取る。取れなければ（終了コード 3）、元のフォルダで進む。
//   人間が、元のフォルダより固定の worktree を先に使うよう求めた（Issue #2378。優先順位は #2137・#2320・#2378 で往復している。
//   経緯は ADR-015）。claude セッションの数は見ない。別のセッションが元のフォルダに居ても、空きが無ければ元のフォルダへ移る。
//   別セッションの `git switch` で自分のコミットが別ブランチに乗ることがあるが、人間はそのリスクを示されたうえで、この優先順位での実装を指示した
// - 固定の worktree の中から打ったときは、取るコマンドに任せる。中で取れなければ止まり、元のフォルダへは移らない。
//   取るコマンドが、作業ブランチも揃える
// - 取るコマンドはフォアグラウンドで打ち、依存の導入（install-worktree-dependencies）は入った後にバックグラウンドで打って、
//   終了を待たずに作業させる。npm ci に約20分かかる PC があり、導入の終了を待つと着手のたびにその間止まる（Issue #2457）。
//   Bash ツールのバックグラウンドで打てば、終了・失敗の通知で AI が起き直す。打ち忘れ・失敗は、ターン末ゲートが未導入として差し戻す
// - 中かは claim-worktree-slot と同じ findSlotContainingDirectory で引く。自前で比べると、シンボリックリンクや大文字・小文字の扱いが
//   claim-worktree-slot と食い違う（Issue #2077）
// - 元のフォルダへ移ってよいのは、取るコマンドが終了コード 3（取れる番号が無い）で終わったときだけ。作業ブランチをほかの場所が
//   使っているとき（終了コード 2）は、git は1つのブランチを2か所で開かないので、元のフォルダへ移っても作業できない。
//   そのほかの失敗（終了コード 1）も、原因が分からないので止める
// - 空きが無いときの固定の worktree の作り足しは、しない（1〜4番は取るときに作る）。元のフォルダへ移れるので、作り足して
//   着手の停止を防ぐ必要が無い
// - AI が別の方法で作業場を作ることは禁じる。作業ブランチと依存が揃わず、掃除スクリプトの保護の外になるため
// - 元のフォルダで進むときの作業ブランチへの切り替えは、claim-worktree-slot の switchToWorkBranch と同じ3つの場合に分ける
// - 判定の語（`固定の worktree を取る：`）はここだけが持ち、CLAUDE.md には写さない
// - 手順は出力に載せる。`EnterWorktree` は AI のツールで、スクリプトから呼べない
// - 判定できないときは、取る側に倒す。出力はそのまま従える指示なので、終了コードは常に 0 にする
// - 判定できない理由も標準エラーに分けず、1行目に入れる。Bash は標準エラーもまとめて返すので、
//   先に出ると1行目が指示でなくなる
//
// 使い方: npm run --silent decide-workspace
//   `--silent` が無いと、npm が先に `> root@1.0.0 …` の見出し行を出し、1行目が判定の語にならない

import { runCommand } from './runCommand.mjs'
import {
  findSlotContainingDirectory,
  listWorktreeSlots,
  NO_FREE_SLOT_EXIT_CODE
} from './worktreeSlots.mjs'

/**
 * @typedef {{ headline: string, guidanceLines: string[] }} DecisionOutput
 *   1行目（先頭が判定の語）と、続けて出す案内の行
 */

const CLAIM_GUIDANCE_LINES = [
  '起動済みの subagent は起動時の作業フォルダで動き続け、途中で worktree に入ると、その Bash が隔離ガードに拒まれます。subagent を起動する前に、worktree に入るところまでを終えてください',
  '次の取るコマンドを、Bash ツールでフォアグラウンドで打ってください。空きの確認と作業ブランチの切り替えを行い、すぐ worktree のパスを返します。依存は入れません',
  '  npm run -s claim-worktree-slot -- <作業ブランチ名>',
  '取るコマンドが成功した（終了コード 0）：出力の最後の行が worktree のパスです。次の順に進めてください',
  '  1. そのパスに EnterWorktree（path 指定）で入ります。もとから中に居るなら、入り直しません。cd ではセッションが移らず、ターン末ゲートも worktree を見ません',
  '  2. 入った worktree で、次の導入コマンドを、Bash ツールに run_in_background: true と timeout: 7200000 を指定して打ちます（npm ci に約20分かかる PC があり、timeout を省いたバックグラウンドの上限（10分）に収まりません）。通知を待たずに、読む・編集するなどの作業を進めてください',
  '     npm run -s install-worktree-dependencies',
  '  3. npm script・テスト・コミット・push は、導入コマンドの終了の通知を受けてから打ちます。依存が要る作業しか残っていなければ、ターンを終えて通知を待ちます',
  '  4. 導入コマンドが失敗した（終了コード 0 以外）：出力された理由を人間に知らせ、依存が要る操作をせずに止まってください'
]

const SWITCH_TO_WORK_BRANCH_LINES = [
  `取るコマンドが、空きが無くて終わった（終了コード ${NO_FREE_SLOT_EXIT_CODE}）：固定の worktree がどれも空いていないので、元のフォルダで進みます。取るコマンドの出力にある、空かない理由を、人間に一行で伝えてください。編集の前に、作業ブランチ（<作業ブランチ名>）へ切り替えます。次の3つの場合のうち、当たるものを1つ打ちます`,
  '  同名のローカルブランチがある（`git branch --list <作業ブランチ名>` に出る）：`git switch <作業ブランチ名>`',
  '  origin にだけある（`git ls-remote origin refs/heads/<作業ブランチ名>` に出る）：`git fetch origin <作業ブランチ名>` のあと、`git switch --track -c <作業ブランチ名> refs/remotes/origin/<作業ブランチ名>`',
  '  どちらにも無い：`git fetch origin <デフォルトブランチ名>` のあと、`git switch --no-track -c <作業ブランチ名> refs/remotes/origin/<デフォルトブランチ名>`。デフォルトブランチ名は `gh repo view --json defaultBranchRef --jq .defaultBranchRef.name` で引きます',
  '切り替えが失敗したら、編集せずに止まり、理由を人間に知らせてください'
]

const STOP_LINES_AFTER_FALLBACK = [
  `取るコマンドが止まった（終了コード 0 と ${NO_FREE_SLOT_EXIT_CODE} 以外）：出力された理由を人間に知らせ、編集せずに止まってください。元のフォルダでも編集しません（作業ブランチをほかの場所が使っているときは同じブランチを開けず、そのほかの失敗は原因が分からないためです）。ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）`,
  '固定の worktree は、マージの後も消さずに使い回します'
]

const STOP_LINES_WITHOUT_FALLBACK = [
  '取るコマンドが止まった（終了コード 0 以外）：出力された理由を人間に知らせ、編集せずに止まってください。元のフォルダでも編集しません（いまの場所から別の場所へ移ると、ブランチを2つの worktree で開けない・元の番号のロックが残るためです）。ほかの方法で作業場を作らないでください（例：その場で別の worktree を作る、EnterWorktree を path なしで呼ぶ）',
  '固定の worktree は、マージの後も消さずに使い回します'
]

let decisionOutput
try {
  decisionOutput = decideWorkspace()
} catch (error) {
  const reason = error.message.replace(/\s*\n\s*/g, ' ').trim()
  decisionOutput = buildClaimOutput({
    reason: `判定できません（${reason}）`,
    canFallBackToOriginalFolder: false
  })
}
console.log([decisionOutput.headline, ...decisionOutput.guidanceLines].join('\n'))

/**
 * 固定の worktree を取らせる。元のフォルダから打ったときは、取れなければ元のフォルダで進む手順も添える。
 *
 * @returns {DecisionOutput} 判定の出力
 * @throws {TechnicalError} git が失敗したとき
 */
function decideWorkspace() {
  const occupiedSlot = findOccupiedSlot()
  if (occupiedSlot !== undefined) {
    return buildClaimOutput({
      reason: `${occupiedSlot.slotNumber}番の固定の worktree の中に居ます（中でも、作業ブランチを揃えるために取ります）`,
      canFallBackToOriginalFolder: false
    })
  }
  return buildClaimOutput({
    reason: '空いている固定の worktree を先に取ります（空きが無ければ、元のフォルダで進みます）',
    canFallBackToOriginalFolder: true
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
 * @param {{ reason: string, canFallBackToOriginalFolder: boolean }} params
 *   reason: 取る理由 / canFallBackToOriginalFolder: 取れなかったとき（終了コード 3）に、元のフォルダで進む手順を添えるか
 * @returns {DecisionOutput} 判定の出力
 */
function buildClaimOutput({ reason, canFallBackToOriginalFolder }) {
  const headline = `固定の worktree を取る：${reason}。続く行の手順に従ってください`
  if (!canFallBackToOriginalFolder) {
    return { headline, guidanceLines: [...CLAIM_GUIDANCE_LINES, ...STOP_LINES_WITHOUT_FALLBACK] }
  }
  return {
    headline,
    guidanceLines: [
      ...CLAIM_GUIDANCE_LINES,
      ...SWITCH_TO_WORK_BRANCH_LINES,
      ...STOP_LINES_AFTER_FALLBACK
    ]
  }
}
