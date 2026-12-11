# ポリシー駆動開発テンプレート

AI が主体で開発を進めるためのリポジトリテンプレート。このテンプレートを自分のプロジェクトの土台にしようとしている人が、考え方と始め方を掴むために読む。

![ポリシー駆動開発とは：Policy を中心に、Rule・ガードレール・hooks・Skill・SubAgent・CLAUDE.md でハーネスを組む](docs/guide/img/policy-driven-development-pdd.drawio.png)

## ポリシー駆動開発とハーネスの設計思想

スライド [policy-driven-development.drawio](docs/guide/policy-driven-development.drawio) にまとめている。上の図はその1ページである。

## ハーネスの工夫点

スライド [ai-driven-development-practices.drawio](docs/guide/ai-driven-development-practices.drawio) にまとめている。

スライド（`.drawio`）は、GitHub の画面では図として表示されない。clone して、draw.io のデスクトップ版か VS Code の Draw.io Integration 拡張で開く。

## 前提と制約

- **GitHub**：Issue・PR・GitHub Projects のボード・GitHub Actions を使う。リポジトリの管理者権限を持つアカウントと、`gh` CLI が要る
- **Claude Code**：開発は Claude Code のセッションで進める。GitHub Actions からも Claude を呼ぶので、Claude サブスクリプションの OAuth トークンか Amazon Bedrock が要る
- **Node.js 24**：スクリプト・hook・静的解析が Node.js で動く
- **TypeScript と AWS CDK**：コーディング規約・静的解析・参照実装が、TypeScript のアプリと AWS CDK のインフラを前提にしている
- **GitHub のプラン**：private リポジトリは、GitHub Free プランだとデフォルトブランチのルールセットを作れず、CI が落ちた PR のマージを止められない。public にするか、有料プランを使う

## セットアップ

1. このリポジトリを clone し、GitHub に作った自分のリポジトリを `origin` にする
2. `gh auth login` で GitHub にログインする
3. リポジトリのルートで Claude Code を起動し、`/setup` を実行する

`/setup` が、ラベル・リポジトリ設定・ボード・Claude の認証までを順に進め、人間の手作業が要るところを案内する。

## ガイド

- [開発フローのスライド](docs/guide/development-flow.drawio)：計画からマージまで、開発をどう進めるか
- [Auto Programmer](scripts/auto-programmer/README.md)：ボードに積んだ Issue を、AI に無人で PR にさせるツールの使い方
- [新規開発ガイド](docs/guide/new-development-guide.md)：新しいシステムを、要件定義書からどの順で作り始めるか
- [Policy Hub](docs/policy-hub.md)：判断の種類ごとに、どの Policy があるか
