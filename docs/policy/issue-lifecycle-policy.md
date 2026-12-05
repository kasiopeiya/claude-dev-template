---
hook:
  applies-to:
    [
      'scripts/auto-programmer/**/*.mjs',
      'scripts/move-issue-card.mjs',
      'scripts/perf-report.mjs',
      'scripts/lib/work-issues.mjs',
      'scripts/auto-programmer/README.md',
      '.claude/skills/to-issues/**/*.md',
      '.claude/skills/issue-check/**/*.md',
      '.claude/skills/issue-split/**/*.md',
      '.claude/skills/issue-decide/**/*.md',
      '.claude/skills/issue-regroup/**/*.md',
      '.claude/skills/auto-dev/**/*.md',
      '.claude/skills/auto-fix-ci/**/*.md',
      '.claude/skills/auto-resolve-conflict/**/*.md',
      '.claude/skills/asap/SKILL.md',
      '.claude/skills/elicit-requirements/SKILL.md',
      'docs/guide/development-flow.md',
      'docs/guide/new-development-guide.md'
    ]
---

# Issue ライフサイクルポリシー（ラベルの移し先・ボード Status）

AIエージェントが、起票した後の Issue のラベルを付け替える・`needs-human-check` を付け外しする・ボードの Status を動かす・`tracking-issue` を付けるときと、それらの規則を説明する文書を書くときに参照する。起票時の規定（付けるラベルと条件・階層・ルート）は [issue-policy](issue-policy.md) が持つ。Issue のラベル・ボード Status・階層の立場は、この2本だけが持ち、同じ規定を両方に書かない（分けた理由は issue-policy の冒頭にある）。「3択」「人間が決めるべき Issue の条件」「人間しかできない作業の条件」「Auto-Programmer」は、issue-policy の同名の節（Auto-Programmer は「3択の例外は…」）で定める。

> [!IMPORTANT]
> **TL;DR（このポリシーの決定事項）**
>
> - **起票した後のラベルの移し先と、ボード Status の意味は、このポリシーだけが持つ。** Skill・SubAgent・Policy は条件の文を書き写さず、このポリシーの節名で参照する
> - **無人実行が予定した終わり方以外で止まったら、`needs-human-check` を重ねる。** 人間が確かめたら外す
> - **`tracking-issue` を第2階層の親に限る理由と、付け外ししない理由は、このポリシーが持つ。** 付ける条件は issue-policy のラベル表が持つ
> - **`In Review` は「PR が出た」で、「CI が通った」ではない。** CI が通らなかった Issue は `needs-human-check` で引く
> - **手順・書式・状態図はこのポリシーに置かない。** 選んだ後の How は各 Skill が持つ

## このポリシーが決めること

| このポリシーが決める                       | 決めない（置き場所）                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------- |
| 起票した後のラベルの移し先                 | ラベルの意味と起票時に付ける条件（issue-policy）                                 |
| `needs-human-check` を付ける条件と外す場面 | 付ける手順（`/auto-dev`・`/auto-fix-ci`・`/auto-resolve-conflict`）              |
| `tracking-issue` を3択に重ねる理由         | `tracking-issue` を付ける条件・Issue の階層の形・親の決め方（issue-policy）      |
| ボードの Status の意味                     | Status を動かす手順と、ボードの表記の設定（`scripts/auto-programmer/README.md`） |

## `tracking-issue` を3択に重ねる理由

`tracking-issue` は「実行タスクか、子をまとめる親か」という、3択と別の軸を表す。親も `ai-fixable` を持つので、GitHub Projects の Dashboard のカードだけでは、親と実行タスクを見分けられない。このラベルで見分ける（#1126）。子が全部 close されても外さないのは、予実管理などで親を分析の単位にするとき、親だった印で引けるようにするためである。

付けるのは第2階層の親に限る。予実管理などの分析の単位になるのは、ルート直下の Issue だけだからである。第3階層以下の親（`/issue-split` や `/to-issues` でさらに分解した親）にも付けると、分析の単位でない親が一覧に混ざり、引くたびに除く手間が要る（#1207）。ボードでラベルで見分けられる親も第2階層だけになる。第3階層以下の親のカードを Ready に動かしても、Auto-Programmer は open な sub-issue を持つ Issue を実装せず、子を Ready に載せて引き継ぐので害は無い。判定は親にした時点で行い、`/issue-regroup` の付け替えで階層が変わっても付け外ししない。一度付けた印を動かさない方が単純だからである。

## 無人実行が止まったら `needs-human-check` を付ける

無人実行（Auto-Programmer と、それが起動する `/auto-dev`・`/auto-fix-ci`・`/auto-resolve-conflict`）が予定した終わり方以外で止まったら、Issue に `needs-human-check` を付ける。止まった Issue を、人間がこのラベル1つで引けるようにするためである。止まり方ごとに印を変えたり、ボードの列で示したりすると、引き漏れる（#1000）。

`needs-human-check` を付けないのは、処理中の例外もセッションの失敗も無く、次の4つの予定した終わり方のどれかで終わったときだけである。付ける例：`/auto-dev`・`/auto-fix-ci` の離脱、上限まで直させても CI が通らない、CI の時間切れ・キャンセル、`/issue-check` の判定が書き戻されない。

- CI が通った
- 差分が出ない Issue を、`/auto-dev` が閉じた
- `/issue-check` の判定（人間判断・人間しかできない作業・close など）で止めた。人間への渡し方は、判定で付いたラベルと close が担う
- 子を1件以上、着手待ちに載せて引き継いだ

対話セッションでは付けない。対話で hook に起こされて動かした `/auto-fix-ci` も同じである。人間がその場に居るので、止まったことを知らせる印が要らない。3択は外さずに重ねる。止まっても、方針と作業の担い手は変わらないからである。外す場面は「ラベルの移し先」にある。

## ラベルの移し先

| 場面                                                                                                                                                                                     | 移し先                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/issue-decide` で、人間が方針を決めた                                                                                                                                                   | `needs-human-decision` を外し、issue-policy「人間が方針を決めたら `issue:decided` を付ける」のとおりに付ける                                                                                                                 |
| `/issue-check` が、`ai-fixable` か `ready-for-human` の Issue は人間が決めるべき条件に当たると判定した（`issue:decided` 付きなら、「人間が決めたこと」の行に無い条件に当たると判定した） | `needs-human-decision` に貼り替える。`issue:decided` が付いていれば外す                                                                                                                                                      |
| `/issue-check` が、`needs-human-decision` の Issue はどの条件にも当たらないと判定した                                                                                                    | `ai-fixable` に貼り替える。残る作業がすべて人間しかできない作業の条件に当たるなら `ready-for-human` に貼り替える                                                                                                             |
| `/issue-check` が、`ai-fixable` の Issue は残る作業がすべて人間しかできない作業の条件に当たると判定した                                                                                  | `ready-for-human` に貼り替える                                                                                                                                                                                               |
| `/issue-check` が、`ready-for-human` の Issue に、人間しかできない作業の条件に当たらない作業が残ると判定した                                                                             | `ai-fixable` に貼り替える                                                                                                                                                                                                    |
| `/issue-check` が、`issue:decided` の Issue を「方針差し替え」または判定不能と判定した                                                                                                   | `issue:decided` を外す。判定不能なら `needs-human-decision` に移す                                                                                                                                                           |
| AI が `/issue-check` の外で、open Issue の対応方針・前提・AI の実行手段の変化を知った                                                                                                    | 人間が決めるべき Issue の条件と人間しかできない作業の条件に当て直し、結果が変われば3択を貼り替える。`issue:decided` は issue-policy「人間が方針を決めたら `issue:decided` を付ける」に従って付け外しする                     |
| 人間が、割り方の人間判断で止まった Issue を `/issue-split` で割った                                                                                                                      | `needs-human-decision` を外し、`ai-fixable` に戻す。`issue:decided` は重ねない。割った後の親は open な子を持つので `/issue-check` が飛ばし、同じ条件で戻されないためである（issue-policy「3択の例外は…」の umbrella の段落） |
| 人間が、`needs-human-check` の Issue を確かめた                                                                                                                                          | `needs-human-check` を外す                                                                                                                                                                                                   |
| Auto-Programmer が、同じ Issue をもう一度 `/auto-dev` に回す                                                                                                                             | 回す直前に `needs-human-check` を外す。前回の印を消しておけば、CI を待つ前に付いている印を今回の離脱と読める                                                                                                                 |

## ボードの Status の意味

| Status        | 意味                                                         | 誰が動かすか                                                    |
| ------------- | ------------------------------------------------------------ | --------------------------------------------------------------- |
| `Todo`        | ボードに積まれただけで、まだ着手待ちにしていない             | 組み込みワークフロー「Item added to project」                   |
| `Ready`       | 着手してよい。Auto-Programmer はこの Status のカードから拾う | 人間。親から子へ引き継ぐときは Auto-Programmer                  |
| `In progress` | AI か人間が着手した                                          | Auto-Programmer と、AI が着手時に打つ `npm run move-issue-card` |
| `In Review`   | PR が出た（Issue に紐づいた）                                | 組み込みワークフロー「Pull request linked to issue」            |
| `Done`        | 完了した                                                     | 組み込みワークフロー「Item closed」                             |

`In Review` の意味は「CI が通った」ではない。CI の結果でカードを動かす手は2つしかなく、どちらも割に合わないためである（#995）。1つは GitHub Actions に classic の個人アクセストークンを持たせる手、もう1つは AI が CI の結果を見届けてカードを動かす手である。対話では hook が CI を見張るが、起こすのは落ちたときだけで、通った結果は AI に届かない。通ったときも起こすと、通るたびに寝ているセッションを起こすことになり、人間が push した分は見られない。CI が通らなかった Issue は、列ではなく `needs-human-check` で引く（#1000）。

## 適用範囲

このポリシーは、frontmatter 冒頭の `hook.applies-to` が指すファイル（起票した後にラベルを付け替えるもの、`needs-human-check` を付け外しするもの、ボードの Status を動かすもの、`tracking-issue` を付けるもの）を編集する前に自動で差し込まれる。

そうしたファイルを新しく作ったら、そのパスを `applies-to` に足す。起票時のラベル・階層・ルートも扱うファイルなら、issue-policy の `applies-to` にも足す。

## 上位原則との関係

このポリシーは横断原則の具体化である。判断に迷ったら `refined-engineer-judgment-principles` に立ち返る。

- **振り分け順**（policy-driven-development-policy「Policy と Rule を分ける線」）：ラベルの移し先・印を付ける条件・Status の意味は「どれを選ぶか」の立場なので Policy に置く。選んだ後の手順・書式は Skill に置く
