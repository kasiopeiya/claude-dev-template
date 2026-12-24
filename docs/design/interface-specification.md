# インターフェース仕様書 <!-- omit from toc -->

本システムと接続する開発者／AI が、**どう呼び出せば何が返るか**を知りたいときに参照する。
契約（入出力・エラー）の本体は API ごとの YAML にあり、本書には、YAML へのリンクと、YAML に書けない補足・注意点だけを書く。

## 目次 <!-- omit from toc -->

- [インターフェース一覧](#インターフェース一覧)
- [補足・注意点](#補足注意点)

> [!NOTE]
> **正は実装（型＋テスト）** であり、乖離が見つかったら YAML を実装に合わせる。
> 構造・流れ・なぜは設計書（[frontend-design](frontend-design.md) / [backend-design](backend-design.md)）の領分なので、ここには書かない。

## インターフェース一覧

YAML を HTML で読むときは、次のコマンドを打つと、書き出した HTML のパスが出る。

```bash
npm run --silent api-spec-to-html -- docs/design/interface-specification/<API の名前>.yaml
```

## 補足・注意点
