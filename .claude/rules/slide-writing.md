---
paths:
  - 'docs/guide/*.drawio'
---

# スライドの描き方

網羅より読まれることを優先する立場は [documentation-policy.md](../../docs/policy/documentation-policy.md) が定める。ここでは、それをスライドに当てる**描き方（How）**だけを定める。

## 対象読者

AI がスライド（`docs/guide/*.drawio`）のページを作る・足す・直すとき。

## 1ページで伝えるメッセージは1つに絞る

1枚は drawio の1ページ（`<diagram>` 1つ）を指す。

1枚1メッセージ。メッセージに要らない要素・説明文は図から省く。

AI は文章と同じく、網羅性と具体性を求めて細かい記載を足しがちである。図は網羅する場ではないので、足す前に「この要素があると、メッセージが伝わりにくくならないか」を問う。メッセージを具体で示す例と、メッセージを言い直して締める結びの文は、伝わりやすくするので足してよい。

- ✅ 1ページの主張を1文で言え、各要素がその1文を支えている
- ❌ 主張に関わらない注記・補足の説明文を、余白に書き足す（例：補足を書き足した結果、本文が1ページ455〜549字になった）

## 描く前に、掴むことを書き出し、構図を選ぶ

掴むことの書き出し方と構図の選び方は、[drawio-diagram.md](drawio-diagram.md)「描く前に、読み手が掴むことを1文で書き出す」「描く前に、伝えたい関係から構図を選ぶ」に従う。スライドでは、掴むことの材料はそのページの主題で、掴むことは1ページに1つのメッセージである。

帯の文（タイトルの下に置く、ページの主張の1文）は、読み手が得るもの（何が楽になるか・何を意識しなくてよいか）にする。仕組みの数や理由は、脇に小さく置く（例：❌「5つの Skill が順に動く」→ ✅「Issue 番号を渡すだけで、PR まで進む」）。

対話で進むページを磨くときは、比喩に替えない。台詞を保って場面ごとにコマへ割り、人物に表情を付け、各コマの下に、その場面が示す問題を短い見出しで置く。

## 描く前に、載せる中身を選ぶ

描く前に `samples/slides/` の見本を、ページごとの PNG（`title.png` など）で見る。要素の量は、見本のうち役割の近いページ（表紙なら `title`）を上限の目安にする。

- **一般知識**：読者が知っていること（ウォーターフォールなど）の説明図は描かず、このプロジェクト固有の形に面積を使う
- **単位の語**（「機能ごと」など）：全部の作業を覆うかを確かめる。「非機能は？」と問われない語にする
- **工程に添える文**：操作の事実ではなく、人間がその工程に注釈するなら書くことにする（例：入力資料の工程に「RFC・議事録など。AIコンテキストの整備は人間の重要な仕事」）。工程の重み（図での大きさと、添える文の量）はそろえる（❌ 要件定義とレビューの工程だけが大きい）
- **例**：規定の原文どおりより、一目で分かる方を選ぶ。1つの例に2つの主張を背負わせない。ただし、仕組みそのものを説明するページは事実どおりに描く

## 描く前に、カードの語を読み手が一度で取れるか確かめる

カードの語は、出典を知らない読み手が一度で意味を取れるか確かめる。取れなければ、何が起きるかを言う文に言い換える（例：「開発の摩擦↓」→「作業のつまずき↓」）。出典の英語を直訳した語は、定着した専門用語に数えない（[document-writing.md](document-writing.md)「専門用語は使ってよいが、文章はシンプルで短くする」）。

## 図は、そのページの内容のために描き起こす

図は、標準の図形の組み合わせか、自作のステンシル（座標を XML で書いた図形）で描き起こす。既存ページと見本から流用してよいのは、次だけである。配置と図の形は写さない。写すと、内容に合わない構図になるためである。

- 色・字の大きさ・帯
- 役者（AI・人・スクリプト）のアイコン

比喩の図形は、drawio-diagram.md「描く前に、比喩の図形に何を指すかを付ける」に従う。登場する役者は、同じ大きさ・同じ様式で並べる（例：スクリプトは、黒い角丸の中に白い歯車と `>_` を描き、「スクリプト」の文字を添える）。

### ステンシルの書き方

線と色は、`samples/slides/slide-sample.drawio` のページ `icons` に揃える。`style` の `shape=stencil(…)` の中に `<shape>` を書く。属性の中なので、`<` は `&lt;`、`>` は `&gt;`、`"` は `&quot;` と書く。

```xml
<mxCell id="window-1" parent="1" vertex="1" value="画面" style="shape=stencil(
  &lt;shape w=&quot;100&quot; h=&quot;80&quot; aspect=&quot;fixed&quot; strokewidth=&quot;inherit&quot;&gt;
    &lt;background&gt;&lt;rect x=&quot;0&quot; y=&quot;0&quot; w=&quot;100&quot; h=&quot;80&quot;/&gt;&lt;/background&gt;
    &lt;foreground&gt;
      &lt;fillstroke/&gt;
      &lt;path&gt;&lt;move x=&quot;0&quot; y=&quot;20&quot;/&gt;&lt;line x=&quot;100&quot; y=&quot;20&quot;/&gt;&lt;/path&gt;&lt;stroke/&gt;
    &lt;/foreground&gt;
  &lt;/shape&gt;);fillColor=#FFFFFF;strokeColor=#000000;strokeWidth=3;html=1;verticalLabelPosition=bottom;verticalAlign=top;fontSize=30;">
  <mxGeometry x="100" y="100" width="200" height="160" as="geometry" />
</mxCell>
```

書き終えたら、次のコマンドで draw.io が読む形に変換する。

```bash
npm run --silent embed-drawio-stencils -- docs/guide/<ファイル名>.drawio
```

## 描いた後に、PNG で確かめる

```bash
npm run --silent export-drawio-page -- docs/guide/<ファイル名>.drawio <ページ名> /tmp/<ページ名>.png
```

PNG を見て、drawio-diagram.md「書き出したら、PNG にして目で確かめる」の項目を確かめる。図形が何を指すかを書き出すときは、見出しと一緒に帯も隠す。
