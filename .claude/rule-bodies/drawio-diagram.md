# draw.io で図を描く

文書の図を draw.io で描く・直すときの手順（How）。Mermaid と draw.io のどちらで描くかは、documentation-policy「Mermaid か draw.io かは、読む人と図種で決める」が決める。ここでは、draw.io に決まった後の描き方だけを定める。

## 置き場を選んだ理由

この手順を使うのは draw.io で描くときだけである。[documentation-policy](../../docs/policy/documentation-policy.md) の「記述は、要る人だけが開く場所に置く」に従い、draw.io で描かない編集でも読まれる Rule `document-writing.md` には、本体を指す1行だけを置き、手順はここに置く。`paths` で絞る Rule にもしない。下書きはリポジトリの外に書くので、`paths` が発火しない。

## 対象読者

文書の図を draw.io で描く・直す AI エージェント。形式・書き出しのコマンド・図の置き場・確かめ方に迷ったとき。

## 形式は非圧縮の `.drawio.svg` にし、コマンドで書き出す

図は `.drawio.svg` の1ファイルにする。draw.io で開ける XML と、表示用の SVG を1つに持つので、2つがずれない。

- **背景色は XML で付ける**：`mxGraphModel` の `background` 属性に色を書く（例：`background="#F5F5F5"`）。背景が透けたままだと、ダークテーマの GitHub で線が見えない
- **書き出しはコマンドに任せる**：`npm run --silent export-drawio-svg -- <下書き.drawio> <出力先.drawio.svg>`。XML を圧縮せずに埋め込み、明るいテーマで書き出す
- **本文には画像で埋め込む**：`![図の説明](img/名前.drawio.svg)`

> [!IMPORTANT]
> **（AI・必須）** 表示用の SVG を手で書かない・直さない。AWS アイコンなどの絵は draw.io の図形データから描かれ、手で書いた SVG では出せない。XML だけを書き、SVG はコマンドで作る。

## 新しく描くときも直すときも、下書きの `.drawio` を通す

| 場面 | 手順 |
| --- | --- |
| 新しく描く | 下書きの `.drawio` に XML を書き、`.drawio.svg` に書き出す |
| 直す | `npm run --silent export-drawio-svg -- <図.drawio.svg> <下書き.drawio>` で XML を取り出し、下書きを直して、同じ `.drawio.svg` に書き出し直す |

- **下書きはリポジトリの外に置く**：セッションのスクラッチパッドに置き、コミットしない。リポジトリに残すのは `.drawio.svg` だけである
- **`content` 属性を手で直さない**：`.drawio.svg` の XML はエスケープされて `content` 属性に入っている。手で直すと読み違えて壊しやすい

## 書き出したら、PNG にして目で確かめる

Read は図を XML の文字として返すので、重なり・はみ出し・混み具合は画像にしないと分からない。

```bash
npm run --silent export-drawio-page -- <下書き.drawio> <ページ名> <スクラッチパッド>/page.png
```

ページ名は、下書きの `<diagram name="...">` の値である。書き出した PNG を Read で開き、ラベルの重なりや線の交差が無いかを見る。

## 図の置き場は、文書と同じディレクトリの `img/`

例：`docs/design/cicd-design.md` の図は `docs/design/img/` に置く。要件定義書（`docs/requirements.md`・`docs/requirements-detail.md`）だけは `docs/requirements-img/` に置く。

## Mermaid の書き方の決まりのうち、記法に依らないものは守る

`/design-doc-mermaid` の図種ごとのガイド（`flowchart` なら `references/guides/diagrams/activity-diagrams.md`）は Mermaid 向けに書かれているが、図の読みやすさの決まり（分岐の書き方・凡例の添え方など）は記法を問わない。draw.io の図でも守る。記法そのもの（構文・`classDef`）は当たらない。

## draw.io デスクトップ版が無ければ、Mermaid に切り替えずに止まる

書き出しコマンドは draw.io デスクトップ版の CLI を使う。無いと「draw.io デスクトップ版が要ります。<入手先の URL> から入れてください」で止まる。

> [!IMPORTANT]
> **（AI・必須）** このときは図を Mermaid で描き直して続けない。コマンドが出した入手先を添えて、デスクトップ版を入れるよう人間に示し、図を描く作業を止める。無人実行（`/auto-dev`）では、離脱手順の Issue コメントにこれを書く。Mermaid に逃げると、draw.io で描くと決めた図が、デスクトップ版の無い PC で Mermaid のまま残る。
