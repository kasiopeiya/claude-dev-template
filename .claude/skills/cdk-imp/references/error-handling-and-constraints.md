# 制約事項・循環参照の回避・スナップショット更新のタイミング

`/cdk-imp` の実行中に、実装の制約、循環参照の回避方法、スナップショットの更新が要る場面を確認したいときに読む。

## 制約事項

- **TypeScriptコンパイル**：`tsc` は実行しない。型エラーは `npm test` または `cdk synth` で検出される
- **デプロイ**：`cdk deploy` は実行しない。デプロイは人間が実施する
- **スタック構成**：単一・複数いずれの構成もありうる。スタック数・分割方針は IaC 設計書を確認する

## 循環参照の回避

CloudFormation の循環参照は次のパターンで起きやすい。回避方法はパターンごとに決まる。

| 循環するリソース | どう循環するか | 回避方法 |
| --- | --- | --- |
| CloudFront ⇔ Lambda Function URL | CloudFront が Lambda URL を Origin として参照し、Lambda の IAM ポリシーが CloudFront の URL を参照 | SSM Parameter Store 経由にする |
| Lambda ⇔ DynamoDB | Lambda が DynamoDB テーブルを参照し、DynamoDB ストリームが Lambda を参照 | IAM ポリシーをワイルドカード指定 |
| S3 ⇔ CloudFront | S3 バケットポリシーが CloudFront の OAC を参照し、CloudFront が S3 を Origin として参照 | L1 Construct（Cfn）で後付けする |

## スナップショット更新のタイミング

次のいずれかに当たるとき、スナップショットの更新が要る。ユーザーに確認したうえで `npm test -- -u` を実行する。

- 新規リソース追加
- リソースプロパティ変更
- CloudFormationテンプレート構造変更
