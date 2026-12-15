# 要件定義書の構成：相互参照

[要件定義書の構成](requirements-doc.md)のうち、表どうしを追跡列でつなぐ決まりを定める。どの項目をどのファイルが定めるかは、その冒頭の一覧が示す。

## 対象読者

AIエージェントが、要件定義書の表に追跡列を持たせる・表が孤立していないかをレビューするとき。

## 項目の記述基準

### 相互参照（トレーサビリティ）

要件定義書のどの表にも課す横断ルールである。

- 各表を孤立させない。ただし**独立した相互参照表は作らず、各表に追跡列を持たせて担保する**。列で追えるものを別表に再掲すると二重管理になるため。
- 追跡列：業務一覧に「関連ルールID」、入出力情報一覧に「利用業務」、システム化機能一覧に「対象業務（または業務維持／基盤）」、受入基準に「検証対象」。システム化機能一覧の「対象業務」だけは列でなく、同じ表の詳細トグルが持つ（[requirements-doc-table-notation.md](requirements-doc-table-notation.md)の「追跡列は本文型に選ばない」）。
- これにより要件から後工程（Issue・テスト・データモデル）まで一貫してたどれる。

```mermaid
flowchart LR
    IO[📦 入出力情報一覧] -->|利用業務| Gyomu[📋 業務一覧]
    Func[⚙️ システム化機能一覧] -->|対象業務| Gyomu
    Gyomu -->|関連ルールID| Rule[📐 ビジネスルール一覧]
    Gyomu -->|関連ルールID| Attr[📐 属性の値制約一覧]
    Accept[✅ 受入基準] -->|検証対象：業務名| Gyomu
    Accept -->|検証対象：機能ID| Func
    Accept -->|検証対象：SLO・非機能の分類名| NF[📊 非機能要件]

    classDef hub fill:#FFD700,stroke:#333,stroke-width:2px,color:black
    classDef table fill:#90EE90,stroke:#333,stroke-width:2px,color:darkgreen
    classDef verify fill:#87CEEB,stroke:#333,stroke-width:2px,color:darkblue

    class Gyomu hub
    class IO,Func,Rule,Attr,NF table
    class Accept verify
```
