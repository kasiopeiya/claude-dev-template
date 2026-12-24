---
paths:
  - 'docs/design/interface-specification/*.yaml'
  - 'samples/docs/design/interface-specification/*.yaml'
---

# インターフェース仕様の YAML の書き方

何を YAML に書き、何を `docs/design/interface-specification.md` に書くか（入出力・エラーは YAML、YAML に書けない補足・注意点は md）は、[design-doc-policy.md](../../docs/policy/design-doc-policy.md) が定める。ここでは、YAML の書き方（How）だけを定める。

## 対象読者

AIエージェントが、外部に公開する API などの契約を YAML で書く・直すとき。

## API は OpenAPI で書く

- **API ごとに1ファイルにする**：「API」は、まとめて公開する単位をいう（`POST /users` と `GET /users/{id}` なら、❌ `post-users.yaml` と `get-user.yaml` に分ける → ✅ どちらも `member-api.yaml` に入れる）
- **版は 3.1 にそろえる**：スキーマが JSON Schema 2020-12 を土台にしているので、実装の応答と比べるときに、変換せずに汎用の検査ライブラリ（ajv など）で使える
- **書いたら `npm run api-spec-to-html -- <YAML のパス>` を打つ**：書き間違いがあれば、場所を示して止まる。CI は YAML を検査しないので、ここで打たないと誰も気づかない
