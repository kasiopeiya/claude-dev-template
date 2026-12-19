#!/usr/bin/env node
// 責務: open な週次 /halve-doc 選定 Issue が無いときだけ、その Issue を起票する。
//   週次 Issue は「字数の多いハーネス部品から1つを選び、/halve-doc 用の Issue を1件起票せよ」と頼むだけで、
//   数える・選ぶ・起票するのは、この Issue を処理するローカルの AI である（会話記録は端末にしか無いため）。
//   ラベルの作成から起票まで自分で行い、呼び出し側の GitHub Actions
//   （.github/workflows/halve-doc-weekly.yml）にはこのファイルを1回呼ぶことだけを残す。
//   docs 用の週次 Issue に相乗りしないのは、文書が変わらない週は起票されず、週1回を保てないため。
//
// 使い方:
//   node scripts/ci/halve-doc-weekly-issue.mjs   起票したら、その URL を標準出力に返す。
//                                               open な週次 Issue があるときは起票せず、その理由を標準出力に返す

import {
  AI_FIXABLE_LABEL,
  PARALLEL_FLOW_NOTE,
  createIssue,
  ensureLabelExists,
  hasOpenIssueWithLabel
} from './weekly-issue-filing.mjs'

const WEEKLY_ISSUE_LABEL = 'halve-doc-weekly'

// タイトルに「/halve-doc で」を含めない。scripts/rank-harness-docs.mjs は、それを含むタイトルを
// /halve-doc 用の Issue と見なして対象から外すため、週次 Issue が紛れると見分けが崩れる
const WEEKLY_ISSUE_TITLE = '週次: /halve-doc の対象を1つ選んで起票する'

const RESULT_COMMENT_HEADING = '## 実行結果'

function main() {
  if (hasOpenIssueWithLabel(WEEKLY_ISSUE_LABEL)) {
    console.log('起票しない（open な週次 Issue が既にある）')
    return
  }

  ensureLabelExists({
    name: WEEKLY_ISSUE_LABEL,
    description: '週次の /halve-doc 対象選定 Issue',
    color: '1D76DB'
  })
  ensureLabelExists(AI_FIXABLE_LABEL)

  const issueUrl = createIssue({
    title: WEEKLY_ISSUE_TITLE,
    labelNames: [AI_FIXABLE_LABEL.name, WEEKLY_ISSUE_LABEL],
    body: buildWeeklyIssueBody()
  })
  console.log(issueUrl)
}

/**
 * 週次 Issue の本文を組み立てる。本文は毎週同じで、埋め込むパスも無い。
 *
 * @returns {string} Issue 本文
 */
function buildWeeklyIssueBody() {
  return `## 目的

- AI が毎回読むハーネス部品の記述が毎週少しずつ減り、読む量が増えて性能が落ちるのを防げる

## 対応方針

**採る案**：\`npm run --silent rank-harness-docs\` の上位から削れそうな1つを選び、その文書に \`/halve-doc\` を打つ Issue を \`/quick-issue\` で1件起票する。

**根拠**：このIssueは定期チェックとして自動起票されたものであり、対応方針は起票時点で固定されている。

**却下した案**：なし（自動起票のため、この Issue 自体に案の比較は無い）。

## この変更が必要な理由

ハーネス部品（Skill・SubAgent・Rule・Policy の Markdown）は、足されることはあっても削られにくい。記述が太るほど、AI が毎回読む量が増え、性能が落ちる。
このIssueは、毎週1つずつ削る対象を選ぶために自動起票された定期チェックである。
放置すると、頼まれない週は対象が選ばれず、ハーネスの記載量が減らない。

## タスク一覧

- [ ] \`npm run --silent rank-harness-docs\` を打つ（\`/halve-doc\` 用の Issue がある文書を外した、正味の字数の上位10が出る。ただし、Issue を閉じた後に太った文書は、\`復帰\` の印付きで出る。条件は出力の見出しにある。読み込み回数は、出ていれば参考にする）
- [ ] 候補の見出しと本文の一部を読み、削れそうな1つを選ぶ。候補を全文読まない。SubAgent を起動しない
- [ ] 選んだ文書の \`/halve-doc\` 用 Issue を、下の「起票する Issue の要素」どおりに \`/quick-issue\` で起票する。\`復帰\` の付いた文書は、行に出ている前回の Issue を重複と数えずに起票する
- [ ] 実行結果を \`${RESULT_COMMENT_HEADING}\` から始まるコメントとして残す（順位・選んだ文書・選んだ理由・起票した Issue の番号）
- [ ] この Issue を閉じる（リポジトリに差分が出ない作業である）

## 完了条件

- [ ] \`${RESULT_COMMENT_HEADING}\` から始まるコメントが残っている
- [ ] 選んだ文書の \`/halve-doc\` 用 Issue が1件起票されている

## 現状

- **起票する Issue の要素**（\`<文書のパス>\`・\`<文書の名前>\`・\`<Issue番号>\` は、選んだ文書と起票した番号に置き換える。\`/halve-doc <文書のパス>\` を置き換えないと、次の週の \`rank-harness-docs\` がこの文書を外せない）：
  - タイトル：\`[減量] /halve-doc で <文書の名前> を削る\`
  - ラベル：\`ready-for-human\`・\`human-ai-collaboration\`・\`harness\`
  - 理由：正味の字数・順位・読み込み回数と、削れそうと見た点。見出しと本文の一部を読んだだけの見立ては、推測と書く
  - タスク：
    - （人間）新しいセッションで \`/halve-doc <文書のパス> <Issue番号>\` を打つ
    - （人間）判断が要る項目に答える
    - 表・仕分け・人間の決定を Issue にコメントし、決めた行を削って参照切れを直す
    - 対象が Policy（\`docs/policy/\`）なら、削った節の見出しと削った行の特徴のある文言を \`git grep -n -F\` で引き、その Policy を写し元や節名で名指ししているほかのファイル（観点一覧・agent 定義・Skill 本文・\`.claude/rule-bodies/\` など）を、削った版に合わせて直す（\`docs/policy/policy-driven-development-policy.md\`「判定する Skill・SubAgent」の「Policy を変えたら写しも見直す」。\`/halve-doc\` 手順8が直す参照切れは対象の文書の中だけである）
    - \`/quick-doc-review\` を通し、コミット・push・PR まで進める
- **確認済み**：なし
- **未確認**：なし
- **却下した案**：なし

## 実装フロー（使用するSkill）

${PARALLEL_FLOW_NOTE}

| 順  | 変更種別           | 使用Skill       |
| --- | ------------------ | --------------- |
| 1   | 定期チェックの実行 | \`/quick-issue\` |

## ブロッカー

なし（すぐ着手できる）
`
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
