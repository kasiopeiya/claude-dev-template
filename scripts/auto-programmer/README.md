# Auto Programmer

ボードの Ready に積んだ Issue を、AI が1件ずつ PR にしていくツール。自分のマシンで動かしたい人が、使い方を知るために読む。

![Auto Programmer とは：Ready に積んだ Issue を、選ぶ・/issue-check・/auto-dev・CI を待つ、の順に1件ずつ PR にして回り続ける](../../docs/guide/img/ai-driven-development-practices-auto-programmer-loop.drawio.png)

## 仕組み

スライド [ai-driven-development-practices.drawio](../../docs/guide/ai-driven-development-practices.drawio) の、名前が `auto-programmer-` で始まるページにまとめている。

GitHub の画面では図として表示されない。clone して、draw.io のデスクトップ版か VS Code の Draw.io Integration 拡張で開く。

## 準備

初めて使うときだけ行う。

1. リポジトリを設定する。ルートの [README](../../README.md) の「セットアップ」を、チームの誰かが1回済ませればよい
2. 自分のマシンで、ボードを操作する権限を `gh` に足す

   ```bash
   gh auth refresh -s project
   ```

## 使い方

### Issue を Ready に積む

ボードで、Issue のカードを `Ready` へ動かす。次をすべて満たす Issue が拾われる。

- `ai-fixable` ラベルが付いている
- 担当者が自分である
- 本文の「ブロッカー」に並ぶ Issue が、すべて閉じている

### 起動する

```bash
npm run auto-programmer
```

あとは放っておいてよい。AI は専用の clone で作業するので、自分の作業フォルダはそのまま使える。

- **止める**：Ctrl+C を押す。作業中の Issue は打ち切られ、`needs-human-check` ラベルが付く。拾える Issue が無い状態が続いたときは、自分で止まる
- **並べて動かす**：別のターミナルで同じコマンドを打つ。同じマシンなら、同じ Issue を取り合わない
- **ノート PC は蓋を開けておく**：閉じるとスリープして、作業が止まることがある

起動できるのは人間だけである。権限の確認を省いて `claude` を動かすので、AI のセッションからは打てない。

### 様子を見る

```bash
npm run auto-programmer:dashboard
```

表示された URL をブラウザで開くと、いま動いている作業と、過去の結果が見られる。

### 結果を受け取る

終わった Issue は、状態を見て次のように扱う。

| Issue の状態 | 起きたこと | 人間がすること |
| --- | --- | --- |
| カードが `In Review` にあり、下のラベルが無い | PR ができた | PR をレビューする |
| `needs-human-check` ラベルが付いた | AI が途中で止まった | 下の手順で引き取る |
| `needs-human-decision` ラベルが付いた | 方針を人間が決める必要があった | Claude Code で `/issue-decide <番号>` を打って決め、カードを `Ready` へ戻す |
| `ready-for-human` ラベルが付いた | 人間にしかできない作業だった | 自分で作業する |

### 止まった Issue を引き取る

1. 止まった Issue を探す

   ```bash
   gh issue list --label needs-human-check
   ```

2. Issue のコメントと、Auto Programmer を動かしたターミナルの表示を読み、止まった理由を確かめる
3. どちらかの方法で片付ける
   - **続きから進める**：Auto Programmer を止め、ターミナルの `続き` の行に出たコマンドを打つ。AI との会話が、止まったところから開く
   - **最初からやり直させる**：前回の PR を閉じてブランチを消し、カードを `Ready` へ戻す
4. 片付いたら、`needs-human-check` ラベルを外す

## 設定を変える

使うモデル・時間の上限・ボードの場所などは [config.mjs](config.mjs) で変える。各項目の意味は、ファイルの中のコメントにある。

自分だけの設定は環境変数で変える。

- **`AUTO_PROGRAMMER_HOME`**：専用の clone と記録の置き場（既定は `~/dev/auto-programmer`）
- **`AUTO_PROGRAMMER_ENABLE_SPEECH`**：`1` にすると、Issue を1件終えるたびに結果を読み上げる（macOS と Windows のみ）
