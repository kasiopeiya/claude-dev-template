# cdk synth を打つ

CDK の合成（`cdk synth`）を打つときのコマンド。`cdk synth` を打つ Skill・agent が、打つ前にこのファイルを Read して従う。

## コマンド

`<CDKディレクトリ>` は `cdk.json` があるディレクトリである（例：`infra`）。

```bash
cd <CDKディレクトリ> && ACCOUNT_ID="${ACCOUNT_ID:-000000000000}" npx cdk synth
```

CDK アプリは `process.env.ACCOUNT_ID` をデプロイ先のアカウントとして読む。`ACCOUNT_ID` が未設定のときだけ、ダミーのアカウント ID を渡す。synth はデプロイしないので、ダミーで足りる。

- ❌ `npx cdk synth` だけを打つ：未設定のとき throw する利用先で止まる
- ❌ `ACCOUNT_ID` をいつもダミーで上書きする：設定済みの値が捨てられ、実在のアカウントを引く Context ルックアップ（`valueFromLookup`）が壊れる
