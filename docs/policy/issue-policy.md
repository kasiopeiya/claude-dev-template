---
hook:
  applies-to:
    [
      'scripts/setup-labels.sh',
      'scripts/auto-programmer/**/*.mjs',
      'scripts/decide-issue-start.mjs',
      'scripts/perf-report.mjs',
      'scripts/perf-report-html.mjs',
      'scripts/progress-report.mjs',
      'scripts/lib/work-issues.mjs',
      'scripts/auto-programmer/README.md',
      'scripts/ci/doc-audit-weekly-issue.mjs',
      'scripts/ci/code-policy-weekly-issue.mjs',
      'scripts/ci/halve-doc-weekly-issue.mjs',
      '.github/workflows/pr-ai-triage.yml',
      '.github/workflows/deploy-dev.yml',
      '.github/workflows/close-human-review-issue.yml',
      '.github/workflows/add-opus-label.yml',
      '.claude/agents/issue-auditor-agent/*.md',
      '.claude/skills/quick-issue/**/*.md',
      '.claude/skills/broken-window-issue/**/*.md',
      '.claude/skills/file-broken-window-issue/**/*.md',
      '.claude/skills/link-root-issue/**/*.md',
      'docs/project-context/issue-destinations.md',
      '.claude/skills/to-issues/**/*.md',
      '.claude/skills/issue-check/**/*.md',
      '.claude/skills/issue-split/**/*.md',
      '.claude/skills/issue-decide/**/*.md',
      '.claude/skills/issue-regroup/**/*.md',
      '.claude/skills/issue-deps/**/*.md',
      '.claude/skills/doc-consistency/**/*.md',
      '.claude/skills/slim-always-loaded-docs/**/*.md',
      '.claude/skills/sre-prr/**/*.md',
      '.claude/hooks/label-ai-filed-issue.mjs',
      '.claude/skills/perf-report/assets/report-template.html',
      '.claude/skills/auto-fix-ci/**/*.md',
      '.claude/skills/design/SKILL.md',
      '.claude/skills/asap/SKILL.md',
      '.claude/skills/code-review/**/*.md',
      '.claude/skills/doc-review/**/*.md',
      '.claude/skills/cdk-review/**/*.md',
      '.claude/skills/arch-review/**/*.md',
      '.claude/skills/actions-review/**/*.md',
      '.claude/skills/requirements-review/**/*.md',
      '.claude/skills/elicit-requirements/SKILL.md',
      '.claude/skills/seed-issues/**/*.md',
      'docs/policy/review-subagent-lens-policy.md',
      'docs/guide/development-flow.md'
    ]
---

# Issue ポリシー（起票時のラベル・階層・ルート）

AIエージェントが、Issue を起票する・Issue の親を決める・ラベルや Issue の親子の規則を説明する文書を書くときに参照する。Issue のラベル・ボード Status・階層の立場は、このポリシーと [issue-lifecycle-policy](issue-lifecycle-policy.md) の2本だけが持ち、同じ規定を両方に書かない。起票で使う規定（付けるラベルと条件・階層・ルート）はこちらが、起票した後に使う規定（ラベルの移し先・`needs-human-check`・ボードの Status・`tracking-issue` を重ねる理由）は issue-lifecycle-policy が持つ。Skill・SubAgent・Policy は条件の文を書き写さず、条件の名前（例：「不可逆・外部に出る」）とこのポリシーの節名で参照する。

置き場が Skill やガイドに散ると、変えるたびにどこを直せば全体が変わるのか分からなくなり、直し漏れで判断が食い違う（#996）。一方、起票は Issue を作るたびに走り、そのたびにこのポリシーを全文で読む。起票で使わない規定まで読ませないために、使う時点で2本に分けた（#2211）。#996 が防いだのは Skill やガイドへの散らばりで、2本のポリシーに重ならず分けることはその理由を崩さない。階層の立場は #1055 の決定どおり、このポリシーに残す。

## Issue に付けるラベル

| ラベル | 意味 | 付ける条件 |
| --- | --- | --- |
| `ai-fixable` | 中身を見ずに AI が直せる。AI が単独で着手してよい対象を選ぶ印 | 人間が決めるべき Issue の条件に当たらず、AI が実行できる作業が残るとき（既定）。当たっても人間が方針を決めたなら、`issue:decided` と一緒に付ける |
| `needs-human-decision` | 中身を見ずには直せない。人間が1件ずつ方針を決める対象を選ぶ印 | 人間が決めるべき Issue の条件のどれかに当たり、人間がまだ方針を決めていないとき |
| `ready-for-human` | 方針は決まっているが、残る作業を AI が実行する手段を持たないか、無人実行に載せない。人間が作業する対象を選ぶ印 | 方針が決まっていて、残る作業がすべて下の「人間しかできない作業の条件」に当たるとき |
| `issue:decided` | 人間が決めるべき Issue について、人間が方針を決めた | 下の「人間が方針を決めたら `issue:decided` を付ける」の条件を満たすとき。`ai-fixable` か `ready-for-human` にだけ重ねる |
| `human-ai-collaboration` | 人間と AI が対話しながら成果物を作る Issue | 人間と AI が対話しながら成果物を作るとき、`ready-for-human` にだけ重ねる（例：`/elicit-requirements` で要件定義書を書く Issue）。実機確認や新しいセッションでの確認のような「確かめる」作業には付けない。起票する Skill が付ける（#1586） |
| `issue:checked` | `/issue-check` が一度監査した。いま妥当である保証ではない | `/issue-check` が判定を出した Issue に、判定が何であれ貼る。監査できなかった・飛ばした Issue には貼らない |
| `broken-window` | AI が作業中に見つけ、その場で直さずに起票した問題 | AI が本筋外の問題を見つけて起票するとき（CLAUDE.md「本筋外の課題は起票する」と、それを引いて確認なしに起票するレビュー系 Skill）。人間が依頼した要望には付けない。`harness` も付くなら、起票するかは下の「ハーネスの割れ窓を通す条件」に従う |
| `ai-filed-issue` | AI の Bash から起票された Issue | `label-ai-filed-issue.mjs` が付ける。印が無いことを、人間が起票したとは読まない |
| `human-correction` | 人間が AI の誤りを指摘して起票した Issue。件数の増減は AI の誤りの増減を表さない | CLAUDE.md「本筋外の課題は起票する」の人間からの指摘を起票するとき。`broken-window` に重ねる |
| `harness` | ハーネスを変える Issue。ハーネスの手直しをプロダクト開発と分けて一覧する印 | 下の「`harness` を付ける条件」に当たるとき。起票する Skill が付ける |
| `opus` | 実行セッション全体を最上位モデルで回す Issue。モデルを選ぶ人間が見る印 | 下の「`opus` を付ける条件」に当たるとき。3択に重ねる |
| `tracking-issue` | ルート Issue の直下（第2階層）で子を持つ親 Issue。自分では実装せず、子に分けて進める単位 | 子を紐づけて親にした Skill が、親にした Issue の親が `phase` のときだけ付ける。判定は親にした時点で行い、あとで階層が変わっても付け外ししない。3択に重ねる。子が全部 close されても外さない。人間が GitHub の画面で子を紐づけたときは、人間が同じ条件で付ける（#1126、#1207） |
| `customer-question` | 顧客・プロダクトオーナー（PO）への確認事項を含む Issue。未回答のものは `needs-human-decision` との AND で引く | 「人間に決めてほしいこと」の論点に答えられるのが顧客・PO で、開発側の人間だけでは決められないとき、`needs-human-decision` に重ねる。顧客がその場で合意した内容を起票するときは、`ai-fixable` と `issue:decided` に重ねる。方針が決まっても外さない（誰と合意した決定かを後から引くため）。起票する Skill と `/issue-decide` が付ける |
| `needs-human-check` | 無人実行が問題で止まった。人間に確かめてほしい | issue-lifecycle-policy「無人実行が止まったら `needs-human-check` を付ける」の条件に当たるとき |
| `phase` | Issue 階層の最上位の常設 Issue（ルート Issue） | ルート Issue にだけ付ける（3択の例外） |
| `requirement` | 要件定義書のレビュー指摘に起因する Issue | `/requirements-review` が起票するとき、ほかのラベルに重ねる |
| `doc-audit-weekly`・`code-policy-weekly`・`halve-doc-weekly` | 週次ワークフローが起票した Issue を見分ける専用の印 | 週次スクリプトが `ai-fixable` と一緒に付ける |
| `dev-deploy-failure` | dev への deploy が失敗した通知の Issue | `deploy-dev.yml` が起票するとき（3択の例外） |

PR に付く `needs-human-review` などのラベルの意味は `pr-review-policy.md` が持つ。このポリシーが扱うのは、そのラベルを付けて起票される通知の Issue（下の「3択の例外」）だけである。

## `harness` を付ける条件

次のどれかを変える Issue に `harness` を付ける。

- Policy（`docs/policy/`）
- Rule（`.claude/rules/`・`.claude/rule-bodies/`）
- Skill（`.claude/skills/`）
- SubAgent（`.claude/agents/`）
- hooks（`.claude/hooks/`）
- `CLAUDE.md`
- `scripts/`
- `samples/`

`.github/`・`eslint-rules/`・ルート直下の設定ファイル（`eslint.config.mjs`・`package.json` など）だけを変える Issue には付けない。対象は、人間が名指しした範囲に絞っている（#999、#2204）。`scripts/` は、CI が実行する `scripts/ci/` も含む。

## ハーネスの割れ窓を通す条件

`broken-window` と `harness` の両方が付く Issue は、既定を「対応しない」にする（起票済みの Issue に当てるのは `/issue-check`）。次の通す条件のどれかに当たることを、根拠の事実（Issue 番号・コマンドの出力・2つの原文など）の引用で示せるときだけ通す（#2167）。

| 条件の名前 | 当たるとき |
| --- | --- |
| 再発した | 人間の指摘（`human-correction`）で、`/quick-issue`「人間の指摘を過去の指摘と照合する」が同じ種類の過去の Issue か、起票を取りやめた人間の指摘のログ（`npm run human-correction-log`）の行を見つけた。人間が「やらない」と決めて閉じた Issue は、見つけたものに数えない。AI が自分で見つけた問題には当てない |
| 気づけない害が出た | 誤った成果物が、人間の指摘も機械の検査も受けずに main に入った。または、CI・hook が止めると定めた入力を止めずに通すことを、再現出力で示せる。ハーネスの記述そのものの不備（図・一覧・用語の抜け、読み方が割れうる文）は数えない |
| 無人実行に響いた | 無人実行が予定した終わり方以外で止まった。または、定期実行が同じ誤りを毎回繰り返す |
| 記述が増えない | 直し方が次のどれかである。記述の削除／食い違う2つの記述（両方の原文を引用できる）を一方に合わせる訂正／既存のスクリプト・hook が宣言どおりに動かない不具合の修正 |
| 規定か検査に反している | 次のどちらかを引用できる。既存の規定（CLAUDE.md・Policy・Rule）の原文と、成果物がそれに反していることを示すコマンドの出力／既存の検査（CI・npm script・`npm audit` などの検査コマンド）が失敗か警告を返す出力。直し方は、成果物を規定・検査に合わせる修正に限る。規定・手順・検査の側に書き足す直し方は数えない |

通す条件に当たらないときは、起票を取りやめる。人間の指摘（`human-correction` が付く）でも同じだが、取りやめた人間の指摘は、Issue にせずこの端末のログに1行残す（手順は `/quick-issue`「人間の指摘を過去の指摘と照合する」）。

人間が依頼した要望（`broken-window` が付かない）と、`harness` が付かない割れ窓（`app/`・`infra/` のコードなど）は対象外で、いまのまま起票する。

**理由**：ハーネス（記述・スクリプト・手本）は足すほど、AI が読む量と、保守する量が増える。小さな改善を毎回足すと、直さないより高くつく。ただ「放置すると大きな損害になるか」のような予測を条件にすると、AI はどの問題にも損害を書けるので、落ちる Issue が無い。そこで条件は、もう起きた事実で書く（refined-engineer-judgment-principles「判断軸は『既定値＋反転条件』で与える」）。「再発した」を人間の指摘に限るのは、AI が見つけた問題では、過去の多数の Issue のどれかを「同じ種類」と挙げられてしまうからである。当たらない人間の指摘を Issue にしないのは、指摘のたびに Issue ができると、通す条件が起票を絞らないからである（#2316）。代わりにローカルのログへ残すのは、記録が無いと2回目も初回として落ち、人間が毎回依頼し直すことになるからである（#2330）。「規定か検査に反している」を通すのは、規定の原文とコマンドの出力が、作文でなく外から確かめられる事実だからである。

## `opus` を付ける条件

`opus` の無い Issue は既定のモデルで回す。印は1つで足りるので、`sonnet`・`haiku` のラベルは作らない。人間はこのラベルを見て、セッションのモデルを選ぶ（選び方は [development-flow](../guide/development-flow.md)「フェーズごとにどのモデルで回すか」）。

次のどれかに当たる Issue に付ける。

- **条件A（`add-opus-label.yml` が付ける）**：実装フローのどこかに、仕様を決める Skill が入っている。位置は問わない。どの Skill が当たるかは `add-opus-label.yml` が持つ。`/create-adr` は当たらない。`/design` は、新しい設計書を作るときだけ当たる（既存の設計書の更新・加筆は当たらない）。作るのか直すのかは、`/design` を書いた行の変更種別で見分ける（見分け方も `add-opus-label.yml` が持つ）
- **条件B（起票する Skill が付ける）**：`app/` と `infra/` を別々に判定する。コードを入れる先のディレクトリに、起票時に追跡されたファイルが1つも無く（`git ls-files <ディレクトリ>` が空）、その Issue が最初のコードを入れる。かつ、その Issue のブロッカー（ブロッカーのブロッカーも含む）に、同じディレクトリへコードを入れる Issue が無い
- **条件C（起票する Skill が付ける）**：`.github/workflows/` に新しい workflow ファイルを作る、または `docs/policy/` に新しいポリシーを作る。既存ファイルの変更は当たらない

条件Bの例：`app/` が空で、#30（API を実装する）のブロッカーが #20（設計書を書く）だけなら、#30 に付ける。#20 のブロッカーに #10（`app/` に雛形を置く）があれば、#30 には付けず、#10 に付ける。

**根拠**（条件と、ラベルを `opus` 1つにすることは、#1198 で人間が決めた）：

- **条件Bは最初のコードに限る**：新しいファイルを作るたびに付けると、`opus` だらけになる。`app/` のコアドメイン（`domain/`）は条件にしない。機能1つでファイルが何個もでき、機能の Issue のほとんどに付いてしまう
- **条件Cは新設に限る**：既存の workflow やポリシーの手直しは、置き場の判断が要らない。`.claude/` の Skill・SubAgent の新設は当たらない
- **レビューは条件にしない**：判定型の SubAgent は定義でモデルを固定しており、メインセッションのモデルでは判定が変わらない

## `human-ai-collaboration` を `ready-for-human` に重ねる理由

`human-ai-collaboration` は「作業の進め方」という、3択と別の軸を表す。要件定義書づくりのような対話の作業は、AI が自分では着手しない点で `ready-for-human` のままでよい。ただ `ready-for-human` だけでは、人間が単独で進める作業と見分けられず、パフォーマンスレポートが共同作業を人間単独と数えてしまう。このラベルで見分ける（#1586）。

`ai-fixable` には重ねない。`ai-fixable` は AI が単独で対応する分類なので、重ねると分類が食い違う。

## 人間が決めるべき Issue の条件

次のどれかに当たる Issue は、AI が方針を決めず、人間が決める。

迷ったら `needs-human-decision` にする。ただし最後の「外部依存の制約を受けて…」だけは、確実と言い切れないなら当たらない扱いにする。

- **不可逆・外部に出る**：ファイル削除・公開・本番操作・外部サービス設定
- **要件／プロダクト方針が変わる**：「何を作るか」に触れる
- **ポリシー同士が正面衝突している**：どちらを優先するかの裁定が要る
- **比較に実測が要り、その手段が今ない**：性能・コストのトレードオフ
- **恒久的に保守が要る資産を新設する**：新規スクリプト・hook・CI ジョブ・外部依存の追加
- **書くべき設計書がまだ無い**：内容の書き先のどれにも当たらない。書き先の一覧と、上から当てる手順は、`/quick-issue` の `destination-rules` が持つ
- **着手前に仕様を詰める対話が要る**：`/grill-me` で詰めてから sub-issue に割る親Issue（`/seed-issues` が作る起点Issue）
- **割り方が決まらない**：見込み行数が MUST の線（[pr-review-policy](pr-review-policy.md)「見積もりで割る線」）以上で、割らない例外に当たらず、単体で検証できる片に割れない Issue。割らずに実装すると最終防衛ラインを超えやすく、割り方を人間が決める方が、大きい PR を読むより安い
- **理由の書かれた過去の決定を覆すかを決める**：対応方針が、理由の書かれた過去の決定を本文で触れずに覆す Issue のうち、`/issue-check` が理由の前提は崩れたと示せず、決定を守る案にも差し替えなかったもの。決定が定めた値や結果を変えず、書き方だけを変える直しは、覆すに当たらない。AI が覆すと、理由を持って決めたことが誰にも向き合われないまま捨てられる。見分け方（手順）は、`/issue-check` の規約照合レンズの当て方（`.claude/skills/issue-check/references/lens-policy.md`）の「過去の決定との整合の当て方」が持つ
- **外部依存の制約を受けて、計画や対応方針を見直すかを決める**：`/issue-check` が、本文にまだ示していない外部の製品・サービスの制約のうち、対応方針を確実に実行できなくするものを、一次資料で見つけた Issue。確実かどうかの見分け方（手順）は、`/issue-check` の「外部依存の前提の報告を判定に変える」が持つ

「恒久的に保守が要る資産を新設する」は**新設**にだけ当たる。新しいスクリプト・hook・CI ジョブ・外部依存を足すなら、既存の `package.json` やワークフローへの追記でも当たる。新しい資産を増やさない変更（既存ファイルの編集・ドキュメント／ポリシーの改訂・既存設定へのルール追加）は当たらない。足した仕組みは以後ずっと保守が要るので、増やすかどうかは人間が決める（[refined-engineer-judgment-principles](refined-engineer-judgment-principles.md)「YAGNI——必要になるまで作らない」のコードは負債）。

**「案が2つ以上ある」ことは `needs-human-decision` の理由にならない。** 推奨案が立つなら、その根拠と却下案を「対応方針」に書いて `ai-fixable` を付ける。ポリシーが裁定できる問いを人間に戻すと、AI に判断を委譲する仕組みが成立しない（CLAUDE.md「原則から明確に答えが出るなら AI が自分で決めてよい」）。

| 例 | ラベル | なぜ |
| --- | --- | --- |
| 新しい判断基準をどの文書に置くか | `ai-fixable` | 案は複数だがポリシーが裁定できる |
| 既存の静的解析設定にルールを1つ足す | `ai-fixable` | 既存の仕組みの手直しで、新設ではない |
| 内部の関数を、振る舞いを変えずに分割する | `ai-fixable` | 何を作るかは変わらない |
| 参照先の実在を検証するスクリプトと CI ジョブの新設を、スクリプト名とジョブ名を示して人間が承認した | `ai-fixable`＋`issue:decided` | 人間が方針を決めている |

## 人間しかできない作業の条件

次のどれかに当たる作業は、AI が実行する手段を持たないか、無人実行に載せない。方針が決まっていて、残る作業がすべてこれに当たる Issue には `ready-for-human` を付ける。方針がまだ決まっていなければ、先に方針を決めるので `needs-human-decision` にする。

- **人間専用の Skill や Auto-Programmer の起動**：モデルから呼べない Skill（frontmatter に `disable-model-invocation: true` を持つ）や `npm run auto-programmer` を、人間が打って結果を見る
- **新しいセッションでの確認**：CLAUDE.md・Skill・hook の変更が、新しく起動したセッションで効くかを見る。変更を読み込み済みのいまのセッションでは確かめられない
- **手元に無い環境での確認**：AI が動いている端末に無い OS・実機・アカウントで動かして見る
- **AI が権限を持たない画面での設定**：AI が使えるトークンやコマンドでは変えられない設定画面で、人間が設定する
- **全件を1件ずつ SubAgent に渡す実行**：対象の全件（全文書・全 Issue など）を、1件につき1回 SubAgent を起動して処理する Skill やモード（Skill の「全体モード」「全件」の実行など）を走らせる。無人実行に載せると、利用枠の使用制限に達するまで消費が止まらず、ほかの無人実行も止まる（#2190）。人間が対話セッションで打ち、消費を見ながら止められるようにする

**AI に実行手段がある作業は当たらない。** ただし「全件を1件ずつ SubAgent に渡す実行」は、手段があっても当たる。不可逆な操作も、人間が方針を決めたら `ai-fixable` と `issue:decided` にして AI が実行する。人間の確認・検収が要るというだけでも当たらない。当たる扱いにすると、AI に任せられる作業まで無人実行から外れる。

**AI の作業と人間しかできない作業が1件に混ざるなら、人間の作業を別 Issue に切り出す。** 元の Issue には AI の作業だけを残して `ai-fixable` を付け、切り出した Issue に `ready-for-human` を付ける。混ざったまま `ready-for-human` を付けると、AI ができる部分まで止まる。例：スクリプトを直し、直した後に Windows 実機で動くか確かめる Issue は、2件に分ける。

## 人間が方針を決めたら `issue:decided` を付ける

人間が決めるべき Issue でも、人間が方針を決めたら、`needs-human-decision` ではなく `ai-fixable`（残る作業がすべて人間しかできない作業の条件に当たるなら `ready-for-human`）と `issue:decided` を付ける。その方針どおりに進めてよい。

「人間が決めた」と言えるのは、当たる条件の**すべて**について、人間が決めた発言を会話から引用できるときだけである。1つでも引用できなければ `needs-human-decision` にする。引用できる発言は、条件が人間に何を問うかで違う。

- **するかしないかを問う条件**（例：不可逆・外部に出る、恒久的に保守が要る資産を新設する）：対象を具体名で示し（例：`scripts/x.mjs` の新設、`docs/old/` の削除）、人間が承認した発言。具体名で示していない物は、決めていない扱いにする。人間が見ていない物まで通さないためである
- **裁定や中身を問う条件**（例：ポリシー同士が正面衝突している、書くべき設計書がまだ無い）：人間が裁定や中身そのものを述べた発言。「進めてよい」だけでは足りない

人間が決めた条件は、「対応方針」に「人間が決めたこと」として1条件1行で書く（行の形は `/quick-issue`）。`needs-human-decision` に戻されずに済むのは、この行に書いた条件だけである。`/issue-check` がどの条件を差し戻しの理由から外すかの細部は、`/issue-check` の監査基準が持つ。

**`ai-fixable` か `issue:decided` の Issue のタスク一覧に、「人間に確かめる」「人間に聞く」タスクを入れない。** 未決の判断は、起票するセッションで人間に聞いて決めるか、推奨案として「対応方針」に書く（上の「案が2つ以上ある」の扱い）。人間が決める判断が残り、それが「人間が決めるべき Issue の条件」に当たるなら `needs-human-decision` にする。`ready-for-human` の「（人間）」タスクは当たらない。決定済みの印と未決の判断が同じ Issue に同居すると、着手した AI が人間に同じ判断を二度求め、無人実行も止まるからである（#1808）。

## 3択の例外は、専用のラベルで扱いが決まっている Issue に限る

**3択**とは、`ai-fixable`・`needs-human-decision`・`ready-for-human` の3つをいう。起票する Issue には、このうちどれか1つだけを必ず付ける（AI が本筋外の問題を見つけて起票するときは、加えて `broken-window` を付ける）。どれも付かない Issue は、AI の着手からも、人間の判断や作業からも漏れて、誰の目にも触れなくなる。

3択は「誰が何をするか」を表す。3択と別の軸を表すラベル（何を変えるか・どのモデルで回すか・実行タスクか親か・作業の進め方）は、3択を外さずに重ねる。軸が違えば、両方の答えが同時に成り立つからである。重ねる先を3択の一部に限るラベルは、「Issue に付けるラベル」の表の付ける条件に書く。

例外は、3択のどれも（`broken-window` も）付けない Issue で、**専用のラベルで扱いが決まっているものだけ**である。

- **ルート Issue**（`phase`）：常設で close しない
- **ワークフローが起票する通知の Issue**：`dev-deploy-failure`（`deploy-dev.yml`）と、`pr-ai-triage.yml` が `needs-human-review` で起票する「PR #N の人間レビュー」

これらは専用の経路（常設・自動 close・人間の確認）で扱う。3択を付けると、`/issue-check` や Auto-Programmer（ボードの `Ready` の Issue を1件ずつ拾い、AI に実装させるツール。`scripts/auto-programmer/`）が拾って空回りし、専用の経路と二重に扱われる（#996）。

**umbrella の親は3択の例外にしない。** `/issue-regroup` が立てる子への入口の親も、`/to-issues` のまとめ用の親と同じく `ai-fixable` を付ける。子が open な間は `/issue-check` が飛ばし、子が全部 close されたら完了条件を見て閉じるので、空回りしない（#996）。親から `ai-fixable` を外さないのは、Auto-Programmer が `ai-fixable` のカードだけを拾い、拾った親の子を Ready に載せて引き継ぐからである。外すと親が拾われず、引き継ぎが止まる。

## Issue の階層の形

Issue は GitHub のネイティブ sub-issue で階層にする。sub-issue の親は1件しか持てないので、階層は分解の関係を表すことに使う。例外は最上位のルート Issue だけで、ここだけは分類である。

一度張った親子は原則として動かさない。動かしてよいのは1つの場合だけである。**親の open な子が全部ブロッカー待ちになったら**、その子をブロッカーが属する親へ移し、元の親を close する（`/issue-regroup` が行う）。ただし親がルート Issue なら動かさない（ルート Issue は close しないため）。子1件の待ちで親が長く open に残ると、open な Issue の件数が残作業を表さなくなるためである。付け替えると要件へ戻る線が切れる。移す前に子へ「トレース（要件定義書との対応）」節を書き足し、書けない子は移さない。

## ルート Issue

ルート Issue は、Issue 階層の最上位に置く少数の常設 Issue である。**分解元の親が無い Issue は、すべてルート Issue の sub-issue にする。** 親の無い Issue がボードのトップ階層に並ぶと、Issue が増えるほど一覧が読めなくなるためである。

- **少数の常設 Issue にする**：数を増やすと、トップ階層が読めなくなる元の問題に戻る
- **`phase` ラベルを付けて、探すときもこのラベルを使う**：Issue 番号は使わない（番号はプロジェクトごとに変わるため）
- **close しない**
- **使うルートと振り分け条件は、起票先ファイル（`docs/project-context/issue-destinations.md`）が決める**：プロジェクトごとに起票先が違う（テンプレートには開発準備・結合テストが無い）うえ、プロジェクト固有の値は同期されない場所に置くためである
- **紐付けの手順は `/link-root-issue` が持つ**：ルートの作成・紐付け・世代交代の手順である

振り分け条件は、ラベルや触るパスのように、外から見て分かる事実で書く。「関係がありそう」で選ばせると、AI の判定は必ず甘くなるためである。

### 標準のルート（フェーズ）

製品開発では、開発フローのフェーズを標準のルートとして使える。起票先ファイルに「issue-policy の標準のルートを使う」と書く。名前は次の4つに固定する。

- **要件定義**：要件定義書に関するタスク。未決事項の解消
- **開発準備**：環境構築・技術スタック選定・全体構造設計（アプリアーキテクチャ・ディレクトリ構成）・CI／デプロイ経路の整備
- **設計・実装**：開発系のタスク全般
- **結合テスト**：結合テスト・E2Eテスト

標準のルートを使うときの振り分け条件は、**主に触るもの**で決める。上の行から当て、最初に当たった行で決める。

- `docs/requirements.md`・`docs/requirements-detail.md`：要件定義
- **開発環境・技術スタック・アプリアーキテクチャ・ディレクトリ構成・`.github/workflows/`**：開発準備
- **`app/`・`infra/` のコードと、その単体テスト**：設計・実装
- **結合テスト・E2Eテストのコードと、その実行環境**：結合テスト
- 上のどれにも当たらない（`.claude/` 配下・`docs/policy/`・`docs/design/`・`docs/guide/` など）：**設計・実装**

判定を**触るもの**で書くのは、触るか触らないかで決まり、重要度の評価を挟まないからである。設計書やポリシーの中でアプリアーキテクチャや結合テストを扱っても、ハーネス・ポリシー・設計書の手直しであることは変わらないので、触るものは `app/`・`infra/` などの実体で見る。

## 親の決め方

次の優先順位で、最初に決まったものを使う。

1. **分解元の Issue があるなら、それが親である。** スライス Issue（`/to-issues` 産）は起点 Issue の子にする。起点 Issue が無いまま `/to-issues` が2件以上を割ったときは、まとめ用の親 Issue を作ってスライス Issue の親にする（作り方は `/to-issues` が持つ）
2. **起点 Issue は、種別でルートが決まる**（`/seed-issues`「起点Issueの種別」の表）
3. **分解元の無い Issue——まとめ用の親 Issue、起点 Issue が無い1件だけのスライス Issue、単発 Issue（`/quick-issue` 産）——は、起票先ファイルの条件でルートを決める**

2と3で決まったルートへの紐付けは、`/link-root-issue` が行う。

## 適用範囲

起票時のラベルを説明・付与する、または Issue の親子・段番号・ルートを説明するファイルを新しく作ったら、そのパスを `applies-to` に足す。起票した後のラベルの付け替え・`needs-human-check`・ボードの Status・`tracking-issue` も扱うなら、issue-lifecycle-policy の `applies-to` にも足す。
