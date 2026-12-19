# ポリシー駆動開発テンプレート

AI が主体で開発を進めるためのリポジトリテンプレート。このテンプレートを自分のプロジェクトの土台にしようとしている人が、考え方と始め方を掴むために読む。

![ポリシー駆動開発とは：Policy を中心に、Rule・ガードレール・hooks・Skill・SubAgent・CLAUDE.md でハーネスを組む](docs/guide/img/policy-driven-development-guide-pdd.drawio.png)

## ガイド

- [ポリシー駆動開発とハーネスの設計思想](docs/guide/policy-driven-development-guide.drawio)： 今に至る経緯、AI駆動開発のレビューボトルネック問題とその対策
- [ハーネスの考え方とプラクティス集](docs/guide/aidd-practices-guide.drawio)：うまくいったハーネスの仕組みや考え方を紹介
- [開発ガイド](docs/guide/development-guide.drawio)：立ち上げからマージまで、開発をどう進めるか
- [Auto Programmer README](scripts/auto-programmer/README.md)：ボードに積んだ Issue を、AI に無人で PR にさせるツールの使い方

## 前提と制約

- **GitHub**：Issue・PR・GitHub Projects のボード・GitHub Actions を使う。リポジトリの管理者権限を持つアカウントと、`gh` CLI が要る
- **Claude Code**：開発は Claude Code のセッションで進める。GitHub Actions からも Claude を呼ぶので、Claude サブスクリプションの OAuth トークンか Amazon Bedrock が要る
- **Node.js 24**：スクリプト・hook・静的解析が Node.js で動く
- **TypeScript と AWS CDK**：コーディング規約・静的解析・参照実装が、TypeScript のアプリと AWS CDK のインフラを前提にしている
- **draw.io デスクトップ版**：AI が文書の図を `.drawio.svg` に書き出し、画像にして確かめるのに使う。無いと、図を描く作業が止まる。[配布ページ](https://github.com/jgraph/drawio-desktop/releases)から入れる
- **GitHub のプラン**：private リポジトリは、GitHub Free プランだとデフォルトブランチのルールセットを作れず、CI が落ちた PR のマージを止められない。public にするか、有料プランを使う

## セットアップ

1. このリポジトリを clone し、GitHub に作った自分のリポジトリを `origin` にする
2. `gh auth login` で GitHub にログインする
3. リポジトリのルートで Claude Code を起動し、`/setup` を実行する

`/setup` が、ラベル・リポジトリ設定・ボード・Claude の認証までを順に進め、人間の手作業が要るところを案内する。
