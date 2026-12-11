# 新規開発ガイド（グリーンフィールドの立ち上げ手順）

## 対象読者

新しいシステム・モジュールを 0 から立ち上げる人 / AIエージェントが、最初の要件定義書（`requirements.md`・`requirements-detail.md`）から起点Issue（要件定義書から最初に作る親Issue。仕様を詰め、sub-issue に割ってから実装する）までを**どの順で・どのスキルで**作るか知りたいとき。

## 目的

立ち上げフェーズ（input資料 → 起点Issue）の手順を、使用スキルとともに一本の流れで示す。

進め方は次の立場に倒す。入口から出口まで動く薄い縦スライス（曳光弾）を最初に1本、本番品質で通す。着手はドメイン／コアからで、FW・DBスキーマ・画面から書き始めない。器そのもの（境界をどこに置くか＝アプリアーキテクチャとディレクトリ構成）だけは、後から変えるほど高くつくため立ち上げ時に先を見越して決める。根拠と例外は [new-development-policy](../policy/new-development-policy.md) にある。

決定そのもの（何を選びなぜそうしたか）は **ADR（`docs/adr/`）＋プロジェクト設計書** に記録する。

> [!IMPORTANT]
> **（AI・必須）** 各スキルの教科書的な使い方の書き写しはしない（限界費用が高く負債になる）。本ガイドは「立ち上げの段取りを一本に通す」ことに絞る。

## 立ち上げの流れ

プロジェクト開始時に1回だけ、上から順に**手動で**実行する（オーケストレーションSkillは無い）。各ステップの output が次の input になる。

```mermaid
stateDiagram-v2
    state "📄 インプット資料（RFC等）" as Input
    state "🗂️ 記載段階ごとの Issue" as Staged
    state "📝 要件定義書 執筆中（記載段階1〜7）" as Writing
    state "🔍 凍結判定（記載段階8・AI）" as Judge
    state "👥 顧客レビュー" as Review
    state "🔒 真の凍結済 要件定義書" as Frozen
    state "⚙️ 技術スタックADR" as Adr
    state "🚩 起点Issue群" as Issues

    [*] --> Input
    Input --> Staged : /elicit-requirements 入力資料
    Staged --> Writing : 記載段階1から始まる
    Writing --> Writing : /elicit-requirements Issue番号（1段階ずつ、PRのマージで次へ）
    Writing --> Judge : 記載段階7のPRがマージされる
    Judge --> Writing : 前の段階の判定を変える指摘は、その段階のIssueを開き直す
    Judge --> Review : 凍結条件を満たす（凍結可）
    Review --> Review : 顧客の指摘を直し、/requirements-reviewを打ち直す
    Review --> Frozen : 顧客が合意する
    Frozen --> Adr : /decide-tech-stack
    Adr --> Issues : /seed-issues
    Issues --> [*] : 各Issue単位の開発フローへ
```

| # | ステップ | input | output | プロンプト例 |
| --- | --- | --- | --- | --- |
| 1 | 記載段階 Issue を起票する | 顧客からのインプット資料（RFC等） | 記載段階ごとの Issue（ルート「要件定義」の下）。記載段階1が始まる | `/elicit-requirements <入力資料>`（パスか要求テキスト） |
| 2 | 記載段階ごとに書く | 記載段階 Issue（記載段階1〜7） | 要件定義書の該当節と仕分け台帳（仮決めがあれば別紙）。段階ごとに PR | `/elicit-requirements <Issue番号>`（その段階の Issue） |
| 3 | 凍結判定を通す | 記載段階8の Issue | 合否判定が凍結可の要件定義書 | `/elicit-requirements <Issue番号>`（記載段階8の Issue） |
| 4 | 顧客レビューで真の凍結 | 凍結可の要件定義書 | 真の凍結済の要件定義書 | 人間の作業（顧客に文書全体をレビューしてもらい、合意を取る） |
| 5 | 基盤技術を決める | 真の凍結済の要件定義書 | 初期技術スタックADR（`docs/adr/NNN-*.md`） | `/decide-tech-stack docs/requirements.md` |
| 6 | 起点Issue を作る | 要件定義書＋技術スタックADR | 起点Issue群（GitHub・依存順つき） | `/seed-issues docs/requirements.md` |

- **ステップ2は記載段階ごとに繰り返す**：1段階は、その段階の項目だけのインタビュー、`/requirements-review --stage` による判定、PR 作成までを同じセッションで進める。PR は自動マージされないので、開発者がレビューしてマージする。マージで Issue が閉じたら、次の段階の Issue 番号で打ち直す。
- **ステップ4は人間の作業**：顧客の指摘は Issue にして PR で直し、凍結可を取り直してから顧客レビューへ戻す。顧客が合意したら、記載段階8の Issue に合意の相手と日付をコメントする。これが真の凍結の記録である。
- **レビューで要修正なら**：記載段階の途中の指摘は、その段階で直す。前の段階で下した判定（制約と前提の判定・スコープ外の区分など）を変える指摘は、前の記載段階の Issue を開き直して直す。凍結可になった後は顧客レビューへ回し、顧客が合意して真の凍結になってから基盤技術の決定へ進む（判定基準は [requirements-doc-review-policy](../policy/requirements-doc-review-policy.md)、顧客レビューの扱いは [requirements-doc-policy](../policy/requirements-doc-policy.md)）。
- **基盤技術を決める／保留する判定基準**：「決めないと足場（静的解析・CI・デプロイ）と最初の曳光弾が組めないか」で決める/保留を分ける。足場に効くもの（言語・クラウド・IaC・CI/CD 等）は決め、曳光弾でスタブできる詳細（FW・ORM・DBスキーマ・外部サービス）はあえて保留する——コアから着手し、詳細は境界の外に置いて決定を遅らせるためである。決める基盤項目の全リストは `/decide-tech-stack` が網羅する。決定は ADR に残す。**境界の置き方（アプリアーキテクチャ・ディレクトリ構成）はここでは決めない**——`/seed-issues` が起票する全体構造設計Issueで決める。
- **実装の置き場**：`app/`・`infra/` は空の状態から始める。構造・命名・テストの粒度は [`samples/`](../../samples/README.md) の参照実装を手本にする（構成そのものの方針は directory-structure-guide が定める）。
- **起点Issue はモデルを最大にして作る**：使用可能な最も性能の良いモデルを選び、effort も最大にして実行する。ここでの切り分けが以降のすべてのIssueの土台になり、誤ると作った Issue が丸ごと作り直しになるからである。フェーズごとのモデルの使い分けは[issue-lifecycle-policy](../policy/issue-lifecycle-policy.md)「フェーズごとにどのモデルで回すか」にある。
