// 責務: bashコマンド文字列から「実行を禁止した危険コマンド」を検出する純粋関数のみを担う。
//
// 設計意図（WHY）:
// - bypass permissions mode で動く本ハーネスでは、Bash の実行を止められるのは hook だけである
//   （`permissions.deny` は設定されていない）。取り返しのつかない操作——公開範囲の変更・シークレットの
//   書き換え・本番反映・履歴やファイルの破壊——は、実行後に気づいても戻せないので実行前に止める。
// - 禁止コマンドの一覧は下の `RULE_GROUPS` が単一の情報源である。禁止を増やすときは hook を増やさず
//   この表に1行足す。hook は1本あたり node の起動コスト（実測で約44ms）が全 Bash 実行に乗るが、
//   表を伸ばしても判定コストはほぼ増えない（policy-driven-development-policy の
//   「ターン末ゲートは1本に統合する」と同じ理屈）。
// - `git branch -D` はデフォルトブランチ以外のブランチも一律に禁止する。ブランチ削除はそのブランチ専用の
//   reflog（.git/logs/refs/heads/<branch>）を一緒に消し、未マージの作業の復元手段が残らないため。禁止を
//   デフォルトブランチだけに絞ると、守る対象（ローカルのデフォルトブランチ）より失う対象（未マージの
//   ブランチ）の方が大きい。
//   掃除は scripts/prune-merged-branches-and-worktrees.mjs が `-d` だけで行う。
// - 判定はコマンドの語頭に立つトークンだけを見る。引用符の中とヒアドキュメントの中身は実行されない
//   文字列なので、shellSplit.mjs の段階で判定対象から外れる（Issue #396）。
// - シェルの厳密なパースはしない。判定できない入力は通す（fail-open）。完全な安全機構ではなく、
//   AI が取り返しのつかない操作を「うっかり」実行するのを止めるガードレールである。
// - 外部状態は持たない。プロジェクトルート（削除先がプロジェクト外かの判定に要る）、デフォルト
//   ブランチ名を引く関数（ブランチ削除のときだけ呼ぶ）、`--body-file` が指すファイルを読む関数
//   （本文の空上書きの判定に要る）、作業ツリーが依存を導入中かを返す関数（git の問い合わせを伴うので、
//   npm の導入のコマンドのときだけ呼ぶ。Issue #2454）は、引数で受け取る。OS の一時ディレクトリ
//   （`os.tmpdir()` の値）も同じく引数で受け取る。中で引くと、判定が実行環境に依存する。
// - 再帰削除は、一時ディレクトリ（`/tmp`・`/private/tmp`・OS の一時ディレクトリ）の配下だけを、
//   プロジェクトの外でも通す（Issue #2636。#397 の「`/tmp` 配下も例外にしない」を人間が覆した）。
//   AI が作った一時ファイルを片付けられないと、ゴミが溜まり続けるため。配下は OS が掃除する前提の
//   場所で、消えても取り返しがつく。許す場所は固定の一覧で機械的に判定し、「捨ててよい場所か」を
//   AI の判断に任せない。根そのもの・根の中身を丸ごと指すグロブ（`/tmp/*`）は止め続ける。ほかの
//   プロセスの一時ファイルまで消えるため。

import { detectEmptyGhBodyOverwrite } from './emptyGhBodyOverwriteMatcher.mjs'
import {
  GLOBAL_VALUE_FLAGS,
  normalizeCommandStart,
  splitHeredoc,
  splitPipeStages,
  splitStatements,
  stripQuotes,
  tokenize
} from './shellSplit.mjs'

// `gh api` で値を伴うフラグ。フラグの値を対象パスと読み違えないために使う。
// gh 共通のフラグ（`--repo` など）は shellSplit.mjs の表を単一の情報源にして取り込む
const GH_API_VALUE_FLAGS = new Set([
  ...GLOBAL_VALUE_FLAGS.gh,
  '-X',
  '--method',
  '-f',
  '--raw-field',
  '-F',
  '--field',
  '-H',
  '--header',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--cache',
  '--input'
])

// `gh api` で書き込むと復旧が難しい対象（ブランチ保護の解除・シークレット・変数）
const GH_API_DANGEROUS_PATHS = [
  /\/branches\/[^/]+\/protection/,
  /\/actions\/secrets/,
  /\/actions\/variables/
]

// `gh api` の暗黙 POST を書き込みとみなすためのフラグ。`-f` があると gh は自動で POST する
const GH_API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field', '--input'])
const GH_API_READ_METHODS = ['GET', 'HEAD']

// 権限確認を飛ばしてエージェント CLI を起動するフラグ（このガードレール自体を無効化する）
const AGENT_CLIS = new Set(['claude', 'codex', 'gemini', 'cursor-agent', 'aider', 'opencode'])
const AGENT_BYPASS_FLAGS = new Set([
  '--dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--full-auto'
])

// 出力が空だと確定する引数。空文字列と、改行やエスケープを制御するだけの `echo` のフラグ（`-ne` も）
const EMPTY_OUTPUT_ARGUMENT = /^(?:""|''|-[ne]+)$/

// `>` によるリダイレクト。`1>` は無指定と同じ標準出力なので対象に含める。
// `>>`（追記）・`&>`・`2>` のような他の fd への出力は、ファイルを空にしないので対象外
const OUTPUT_REDIRECT = /(?:^|[^0-9>&])(1?)>(?!>)/

/**
 * 禁止コマンドの表。ここを読めば「何が禁止されているか」が分かる。
 *
 * 各ルールは次の条件を組み合わせて書き、すべて満たしたときに該当とする。
 * - `command`: 語頭のコマンド名が一致する
 * - `prefix`: 先頭から順にトークンが一致する
 * - `subcommandAnywhere`: 先頭以外のどこかに、このいずれかのトークンがある（グローバルフラグ対策）
 * - `anyFlag`: このいずれかのトークンがある
 * - `flagValue`: `[フラグ, 値]` が `--flag value` または `--flag=value` の形で並んでいる
 * - `detect`: 上の条件では書けないものだけ、`(tokens, context) => boolean` で判定する
 * - `detectWholeCommand`: 分割前のコマンド全体を見る判定（`(command, context) => string | null`）
 */
const RULE_GROUPS = [
  {
    category: '公開・流出',
    why: '一度外へ出た情報は取り消せない',
    rules: [
      {
        label: 'gh repo edit --visibility public',
        prefix: ['gh', 'repo', 'edit'],
        flagValue: ['--visibility', 'public']
      },
      { label: 'gh repo create --public', prefix: ['gh', 'repo', 'create'], anyFlag: ['--public'] },
      { label: 'gh gist create', prefix: ['gh', 'gist', 'create'] },
      { label: 'gh secret set', prefix: ['gh', 'secret', 'set'] },
      { label: 'gh secret delete', prefix: ['gh', 'secret', 'delete'] },
      { label: 'gh variable set', prefix: ['gh', 'variable', 'set'] },
      { label: 'gh variable delete', prefix: ['gh', 'variable', 'delete'] },
      { label: 'gh auth token', prefix: ['gh', 'auth', 'token'] },
      { label: 'gh auth login', prefix: ['gh', 'auth', 'login'] },
      { label: 'gh auth logout', prefix: ['gh', 'auth', 'logout'] },
      {
        label: 'gh api の破壊的な呼び出し',
        why: '削除・設定の変更・公開範囲の変更はどれも取り消せない',
        detect: isDangerousGhApiCall
      }
    ]
  },
  {
    category: '本番反映',
    why: '実環境が変わり、戻すにも実環境への操作が要る',
    rules: [
      { label: 'cdk deploy', command: 'cdk', subcommandAnywhere: ['deploy'] },
      { label: 'cdk destroy', command: 'cdk', subcommandAnywhere: ['destroy'] },
      { label: 'terraform apply', command: 'terraform', subcommandAnywhere: ['apply'] },
      { label: 'terraform destroy', command: 'terraform', subcommandAnywhere: ['destroy'] },
      { label: 'npm publish', prefix: ['npm', 'publish'] },
      { label: 'gh pr merge', prefix: ['gh', 'pr', 'merge'] },
      {
        label: 'gh pr review --approve',
        prefix: ['gh', 'pr', 'review'],
        anyFlag: ['--approve', '-a']
      },
      { label: 'gh workflow run', prefix: ['gh', 'workflow', 'run'] },
      { label: 'gh workflow disable', prefix: ['gh', 'workflow', 'disable'] },
      { label: 'gh run cancel', prefix: ['gh', 'run', 'cancel'] },
      { label: 'aws の delete-* / terminate-*', command: 'aws', detect: hasAwsDestructiveOperation }
    ]
  },
  {
    category: 'GitHub 上のデータ削除',
    why: 'GitHub の UI から元に戻せない',
    rules: [
      { label: 'gh repo delete', prefix: ['gh', 'repo', 'delete'] },
      { label: 'gh repo archive', prefix: ['gh', 'repo', 'archive'] },
      { label: 'gh release delete', prefix: ['gh', 'release', 'delete'] },
      { label: 'gh release delete-asset', prefix: ['gh', 'release', 'delete-asset'] },
      { label: 'gh issue delete', prefix: ['gh', 'issue', 'delete'] },
      { label: 'gh cache delete', prefix: ['gh', 'cache', 'delete'] },
      {
        label: '既存の本文を空で上書きする gh 操作',
        detectWholeCommand: detectEmptyGhBodyOverwrite,
        advice:
          '本文を消すのが目的でなければ、本文を作るコマンドと書き戻すコマンドを分け、本文が入っていると確かめたファイルを --body-file <ファイル> で渡す'
      }
    ]
  },
  {
    category: 'git 履歴の破壊',
    why: '書き換えた履歴・捨てた変更は復元手段が残らない',
    rules: [
      {
        label: 'git push --force / --delete',
        prefix: ['git', 'push'],
        detect: hasDestructivePushArgument
      },
      { label: 'git reset --hard', prefix: ['git', 'reset'], anyFlag: ['--hard'] },
      { label: 'git clean -f / -x', prefix: ['git', 'clean'], detect: hasGitCleanDestructiveFlag },
      {
        label: 'git branch の強制削除（-D・--delete --force・-fd）',
        prefix: ['git', 'branch'],
        detect: isForceBranchDelete,
        advice: '取り込み済みブランチの掃除は npm run prune-merged-branches-and-worktrees で行う'
      },
      {
        label: 'デフォルトブランチ・main・master を含む git branch の削除',
        prefix: ['git', 'branch'],
        detect: isBranchDeleteOfProtectedBranch,
        why: 'デフォルトブランチは作業の基準点で、消すと作り直すまで基準が無くなる'
      },
      { label: 'git tag -d', prefix: ['git', 'tag'], anyFlag: ['-d', '--delete'] },
      { label: 'git stash drop', prefix: ['git', 'stash', 'drop'] },
      { label: 'git stash clear', prefix: ['git', 'stash', 'clear'] },
      { label: 'git filter-branch', prefix: ['git', 'filter-branch'] },
      { label: 'git filter-repo', prefix: ['git', 'filter-repo'] },
      { label: 'git reflog expire', prefix: ['git', 'reflog', 'expire'] },
      { label: 'git gc --prune=now', prefix: ['git', 'gc'], detect: hasImmediatePrune },
      { label: 'git rebase（git-commit Skill で禁止）', prefix: ['git', 'rebase'] }
    ]
  },
  {
    category: '開発フローの迂回',
    why: 'PR は push を受けて pipeline.yml が作る。AI が作ると、本文をコミットメッセージから作る仕組みを迂回する',
    rules: [
      {
        label: 'gh pr create',
        prefix: ['gh', 'pr', 'create'],
        advice:
          'push すれば pipeline.yml が PR を作る。本文を付けるなら、push 後に /pr-body <Issue番号> を使う'
      }
    ]
  },
  {
    category: 'ファイルの破壊',
    why: 'ファイルの削除・空化は元に戻せない',
    rules: [
      { label: 'rm による危険な場所の削除', command: 'rm', detect: hasDangerousRemoveTarget },
      { label: '空の内容によるファイルの上書き', detect: isEmptyContentOverwrite },
      { label: 'truncate によるファイルの空化', command: 'truncate', detect: hasZeroSizeOption },
      { label: 'find による一括削除', command: 'find', detect: hasFindDeleteAction }
    ]
  },
  {
    category: '依存の導入の重複',
    why: '導入中の npm ci と同じ node_modules に2本目の導入が重なり、手で打った導入は成功の印も書かない',
    rules: [
      {
        label: '導入中の固定の worktree での npm ci・npm install',
        command: 'npm',
        detect: isInstallDuringDependencyInstall,
        advice:
          '導入の終了通知を待つ。人間に実行を頼む必要も無い。導入が終われば、ターン末ゲートも npm script も動く'
      }
    ]
  },
  {
    category: 'ゲートの迂回',
    why: 'このガードレール自体を無効化する',
    rules: [
      { label: '権限確認を飛ばすエージェント CLI の起動', detect: isAgentBypassInvocation },
      {
        label: 'auto-programmer の起動',
        why: '権限確認を飛ばした claude を起動するツールで、起動してよいのは人間だけである（scripts/auto-programmer/README.md「起動する」）',
        detect: isAutoProgrammerInvocation
      },
      {
        label: 'git config によるコミット作者の改変',
        prefix: ['git', 'config'],
        detect: isCommitIdentityChange
      }
    ]
  }
]

const FORBIDDEN_COMMANDS = RULE_GROUPS.flatMap(({ category, why, rules }) =>
  // グループの why は既定値。ルール側に why があればそちらを使う
  rules.map((rule) => ({ category, why, ...rule }))
)

/**
 * bashコマンド文字列を検査し、禁止コマンドに該当すればその説明文字列を返す。該当しなければ null。
 *
 * @param {string} command bashコマンド文字列
 * @param {{
 *   projectDir?: string,
 *   tempDir?: string,
 *   readDefaultBranchName?: () => string | undefined,
 *   readBodyFile?: (path: string) => string | undefined,
 *   isDependencyInstalling?: () => boolean
 * }} [options]
 *   `projectDir` はプロジェクトルートの絶対パス（削除先がプロジェクト外かの判定に使う。既定は実行時の作業ディレクトリ）。
 *   `tempDir` は OS の一時ディレクトリの絶対パス（`os.tmpdir()` の値）。`/tmp`・`/private/tmp` に加え、
 *   この配下の再帰削除も通す。省略したときは `/tmp`・`/private/tmp` だけを通す。
 *   `readDefaultBranchName` はデフォルトブランチ名を返す関数で、ブランチ削除のときだけ呼ぶ。
 *   省略したとき・undefined を返すときは、`main`・`master` だけを守る。
 *   `readBodyFile` は `--body-file` が指すファイルの中身を返す関数で、読めないときは undefined を返す。
 *   省略したときは、ファイルの中身による本文の空上書きを判定しない。
 *   `isDependencyInstalling` は作業ツリーが固定の worktree で依存を導入中なら true を返す関数で、
 *   `npm ci`・`npm install`・`npm i` のときだけ呼ぶ。省略したときは、導入の重複を判定しない
 * @returns {string | null} 該当したルールの説明。該当しなければ null
 */
export function detectForbiddenCommand(
  command,
  {
    projectDir = process.cwd(),
    tempDir,
    readDefaultBranchName,
    readBodyFile,
    isDependencyInstalling
  } = {}
) {
  if (typeof command !== 'string' || command.trim() === '') return null

  for (const rule of FORBIDDEN_COMMANDS) {
    const detail = rule.detectWholeCommand?.(command, { readBodyFile })
    if (detail) return describeViolation(rule, detail)
  }

  const { commandText } = splitHeredoc(command)
  const stages = splitStatements(commandText).flatMap(splitPipeStages)

  for (const stage of stages) {
    const violation = detectInStage(stage, {
      projectDir,
      tempDir,
      readDefaultBranchName,
      isDependencyInstalling
    })
    if (violation) return violation
  }

  return null
}

function hasPrefix(tokens, prefix) {
  return prefix.every((expected, index) => tokens[index] === expected)
}

function findFlagValue(tokens, flag) {
  for (const [index, token] of tokens.entries()) {
    if (token === flag) return stripQuotes(tokens[index + 1])
    if (token.startsWith(`${flag}=`)) return stripQuotes(token.slice(flag.length + 1))
  }
  return undefined
}

/** 短縮フラグの束（`-rf` など）に含まれる文字を集める。長いフラグは対象外。 */
function shortFlagLetters(tokens) {
  return tokens
    .filter((token) => /^-[a-zA-Z]+$/.test(token))
    .flatMap((token) => [...token.slice(1)])
}

function nonFlagArguments(tokens) {
  return tokens
    .slice(1)
    .filter((token) => !token.startsWith('-'))
    .map(stripQuotes)
}

function hasDestructivePushArgument(tokens) {
  const DESTRUCTIVE_FLAGS = ['--force', '-f', '--delete', '-d']
  if (tokens.some((token) => DESTRUCTIVE_FLAGS.includes(token))) return true
  if (tokens.some((token) => token.startsWith('--force-with-lease'))) return true
  // `git push origin :feat/x` はリモートブランチの削除
  return tokens.slice(2).some((token) => stripQuotes(token).startsWith(':'))
}

function hasGitCleanDestructiveFlag(tokens) {
  if (tokens.includes('--force')) return true
  return shortFlagLetters(tokens).some((letter) => letter === 'f' || letter.toLowerCase() === 'x')
}

// `-D` と、`-d` の強制版（`--delete --force`・`-fd` の束ね）を強制削除とみなす。束ねたフラグは文字単位で見る
function isForceBranchDelete(tokens) {
  const letters = shortFlagLetters(tokens)
  if (letters.includes('D')) return true
  const deletes = tokens.includes('--delete') || letters.includes('d')
  const forces = tokens.includes('--force') || letters.includes('f')
  return deletes && forces
}

// デフォルトブランチ名を引けたかどうかに関わらず守る名前。多くのリポジトリのデフォルトはどちらかである
const ALWAYS_PROTECTED_BRANCHES = ['main', 'master']

// 削除のフラグ（-d・-D・--delete）があり、ブランチ名（tokens[2] 以降）に守る名前が並ぶ場合。
// デフォルトブランチ名を引くのは削除のときだけで、それ以外の `git branch` は引かない
function isBranchDeleteOfProtectedBranch(tokens, { readDefaultBranchName }) {
  const letters = shortFlagLetters(tokens)
  const deletes = tokens.includes('--delete') || letters.includes('d') || letters.includes('D')
  if (!deletes) return false

  const protectedNames = new Set(ALWAYS_PROTECTED_BRANCHES)
  const defaultBranchName = readDefaultBranchName?.()
  if (defaultBranchName) protectedNames.add(defaultBranchName)

  return tokens.slice(2).some((token) => {
    const name = stripQuotes(token).replace(/^refs\/heads\//, '')
    return protectedNames.has(name)
  })
}

// 危険なのは猶予期間を無視する指定だけ。既定の猶予（`--prune=2.weeks.ago` など）は通常の運用値である
function hasImmediatePrune(tokens) {
  return tokens.includes('--prune=now') || tokens.includes('--prune=all')
}

function hasAwsDestructiveOperation(tokens) {
  return tokens.slice(1).some((token) => /^(?:delete|terminate)-[a-z0-9-]+$/.test(token))
}

function hasFindDeleteAction(tokens) {
  if (tokens.includes('-delete')) return true
  const execIndex = tokens.indexOf('-exec')
  return execIndex !== -1 && tokens.slice(execIndex + 1).includes('rm')
}

function hasZeroSizeOption(tokens) {
  const size = findFlagValue(tokens, '-s') ?? findFlagValue(tokens, '--size')
  if (size !== undefined) return Number(size) === 0
  return tokens.includes('-s0')
}

function isCommitIdentityChange(tokens) {
  const IDENTITY_KEYS = ['user.email', 'user.name']
  const keyIndex = tokens.findIndex((token) => IDENTITY_KEYS.includes(stripQuotes(token)))
  if (keyIndex === -1) return false
  if (tokens.includes('--unset')) return true
  // 値を伴わない `git config user.email` は読み取りなので通す
  return tokens[keyIndex + 1] !== undefined
}

function isEmptyOutputArgument(argument) {
  return EMPTY_OUTPUT_ARGUMENT.test(argument)
}

function isAgentBypassInvocation(tokens) {
  if (!AGENT_CLIS.has(tokens[0])) return false
  if (tokens.some((token) => AGENT_BYPASS_FLAGS.has(token))) return true
  return findFlagValue(tokens, '--permission-mode') === 'bypassPermissions'
}

// 依存を導入する npm のサブコマンドと、npm が受け付けるその別名（`npm help ci`・`npm help install` の aliases）
const NPM_INSTALL_SUBCOMMANDS = new Set([
  'ci',
  'clean-install',
  'ic',
  'install-clean',
  'isntall-clean',
  'install',
  'i',
  'add',
  'in',
  'ins',
  'inst',
  'insta',
  'instal',
  'isnt',
  'isnta',
  'isntal',
  'isntall'
])

function isInstallDuringDependencyInstall(tokens, { isDependencyInstalling }) {
  // `npm --silent ci` のようにフラグが挟まっても、最初の非フラグがサブコマンド
  const subcommand = tokens.slice(1).find((token) => !token.startsWith('-'))
  if (subcommand === undefined || !NPM_INSTALL_SUBCOMMANDS.has(stripQuotes(subcommand))) {
    return false
  }
  return isDependencyInstalling?.() === true
}

// npm のスクリプト名と、それが実行する本体。どちらの経路で打っても同じ起動になる
const AUTO_PROGRAMMER_SCRIPT = 'auto-programmer'
const AUTO_PROGRAMMER_ENTRY = 'scripts/auto-programmer/index.mjs'

function isAutoProgrammerInvocation(tokens) {
  if (tokens[0] === 'node') {
    return tokens.some((token) => stripQuotes(token).endsWith(AUTO_PROGRAMMER_ENTRY))
  }
  if (tokens[0] !== 'npm' || !['run', 'run-script'].includes(tokens[1])) return false
  // `npm run --silent auto-programmer` のようにフラグが挟まっても、最初の非フラグがスクリプト名
  const scriptName = tokens.slice(2).find((token) => !token.startsWith('-'))
  return scriptName !== undefined && stripQuotes(scriptName) === AUTO_PROGRAMMER_SCRIPT
}

function findGhApiEndpoint(tokens) {
  let index = 2
  while (index < tokens.length) {
    const token = tokens[index]
    if (!token.startsWith('-')) return stripQuotes(token)
    if (GH_API_VALUE_FLAGS.has(token)) index++
    index++
  }
  return undefined
}

function hasDangerousGraphqlMutation(stage) {
  if (/\bdeleteIssue\b/.test(stage) || /\bdeleteProject\b/.test(stage)) return true
  return /\bupdateRepository\b/.test(stage) && /visibility/.test(stage)
}

function isGhApiWrite(tokens, method) {
  if (method !== '' && !GH_API_READ_METHODS.includes(method)) return true
  // `-f` などのフィールド指定があると gh は明示のメソッド無しでも POST する
  return tokens.some((token) => GH_API_FIELD_FLAGS.has(token))
}

function isDangerousGhApiCall(tokens, { stage }) {
  if (tokens[0] !== 'gh' || tokens[1] !== 'api') return false

  const method = (
    findFlagValue(tokens, '-X') ??
    findFlagValue(tokens, '--method') ??
    ''
  ).toUpperCase()
  if (method === 'DELETE') return true

  const endpoint = findGhApiEndpoint(tokens) ?? ''
  if (endpoint === 'graphql') return hasDangerousGraphqlMutation(stage)
  if (!isGhApiWrite(tokens, method)) return false

  if (GH_API_DANGEROUS_PATHS.some((pattern) => pattern.test(endpoint))) return true
  // リポジトリ設定の visibility 変更（`-f visibility=public`）
  return tokens.some((token) => stripQuotes(token).startsWith('visibility='))
}

/**
 * パスを比べられる形にそろえる。Windows の3つの書き方（`C:\x`・`C:/x`・Git Bash の `/c/x`）を
 * すべて `c:/x` にする。そろえないと、`C:\` 始まりを相対パス（安全）と取り違え、Git Bash 形式の
 * プロジェクト内パスを `C:\` 形式の projectDir の外（危険）と取り違える。
 * Windows 以外では何もしない。`\` や `/a` は POSIX では別の意味（ただの文字・トップレベルのディレクトリ）を持つ。
 *
 * @param {string} path 削除先、またはプロジェクトルート
 * @returns {string} `/` 区切りで、ドライブを小文字の `x:` で表したパス
 */
function toComparablePath(path) {
  if (process.platform !== 'win32') return path
  return path
    .replaceAll('\\', '/')
    .replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:')
    .replace(/^([a-zA-Z]):/, (_, drive) => `${drive.toLowerCase()}:`)
}

const HOME_ALIASES = ['~', '$HOME', '${HOME}']
// カレントディレクトリまるごとを指す相対パス。作業ディレクトリはたいていプロジェクトルートなので、
// `rm -rf .` の被害は `rm -rf <プロジェクトルート>` と変わらない
const WHOLE_DIRECTORY_TARGETS = ['.', './', '*', './*', '..']
// Windows のドライブ始まり。`C:x`（ドライブ内の相対パス）も作業ディレクトリ基準ではないので絶対パス側に数える
const DRIVE_PREFIX = /^[a-z]:/

// 環境に依らず、再帰削除を配下に限って通す一時ディレクトリ。`/private/tmp` は mac の `/tmp` の実体
const FIXED_TEMP_ROOTS = ['/tmp', '/private/tmp']
// グロブの記号と `.` だけの名前（`*`・`.*`・`?`）は、根の中身を丸ごと指しうるので名前に数えない
const NAME_CHARACTER = /[^*?[\].]/

/** 再帰削除を配下に限って通す一時ディレクトリを、比べられる形にそろえて返す。 */
function toComparableTempRoots(tempDir) {
  const roots = typeof tempDir === 'string' ? [...FIXED_TEMP_ROOTS, tempDir] : FIXED_TEMP_ROOTS
  // 末尾の `/` を落とすと空になる根（`/` そのもの）は捨てる。残すと、すべての絶対パスが配下になる
  return roots.map((root) => toComparablePath(root).replace(/\/+$/, '')).filter(Boolean)
}

/**
 * 削除先が、一時ディレクトリの根の配下にある名前付きの場所かを判定する。
 * 根そのもの（`/tmp`・`/tmp/.`）と、根の中身を丸ごと指すグロブ（`/tmp/*`）は配下に数えない。
 */
function isUnderTempRoot(path, comparableTempRoots) {
  return comparableTempRoots.some((root) => {
    if (!path.startsWith(`${root}/`)) return false
    const firstSegment = path
      .slice(root.length + 1)
      .split('/')
      .find((segment) => segment !== '' && segment !== '.')
    return firstSegment !== undefined && NAME_CHARACTER.test(firstSegment)
  })
}

/**
 * 再帰削除のときだけ危険とみなす削除先かを判定する。
 * プロジェクト内の相対パスと、一時ディレクトリの配下を安全側に残し、それ以外（ホーム配下・プロジェクト外・.git）は危険とみなす。
 *
 * @param {string} path 比較用に正規化済みの削除先
 * @param {{ comparableProjectDir: string, comparableTempRoots: string[] }} roots 比較用に正規化済みのプロジェクトルートと一時ディレクトリの根
 */
function isDangerousRecursiveTarget(path, { comparableProjectDir, comparableTempRoots }) {
  const segments = path.split('/')
  if (WHOLE_DIRECTORY_TARGETS.includes(path)) return true
  if (segments.includes('.git') || segments.includes('..')) return true
  if (HOME_ALIASES.some((alias) => path.startsWith(`${alias}/`))) return true

  const isWindows = process.platform === 'win32'
  if (!path.startsWith('/') && !(isWindows && DRIVE_PREFIX.test(path))) return false
  if (isUnderTempRoot(path, comparableTempRoots)) return false
  return path === comparableProjectDir || !path.startsWith(`${comparableProjectDir}/`)
}

/**
 * 削除先が「消えても取り返しがつく場所」でないかを判定する。
 * ルートとホームそのものは再帰フラグの有無を問わず止める。
 */
function isDangerousRemoveTarget(target, { recursive, projectDir, tempDir }) {
  const comparableTarget = toComparablePath(target)
  const path = comparableTarget.length > 1 ? comparableTarget.replace(/\/+$/, '') : comparableTarget
  const isDriveRoot = process.platform === 'win32' && /^[a-z]:(\/\*?)?$/.test(path)

  if (path === '/' || path === '/*' || isDriveRoot) return true
  if (HOME_ALIASES.includes(path)) return true
  if (!recursive) return false

  return isDangerousRecursiveTarget(path, {
    comparableProjectDir: toComparablePath(projectDir).replace(/\/+$/, ''),
    comparableTempRoots: toComparableTempRoots(tempDir)
  })
}

function hasDangerousRemoveTarget(tokens, { projectDir, tempDir }) {
  const flags = tokens.filter((token) => token.startsWith('-'))
  const recursive =
    flags.includes('--recursive') ||
    shortFlagLetters(flags).some((letter) => letter.toLowerCase() === 'r')

  return nonFlagArguments(tokens).some((target) =>
    isDangerousRemoveTarget(target, { recursive, projectDir, tempDir })
  )
}

/**
 * リダイレクト先を空にすると分かっているコマンドかを判定する。
 * 出力を持つコマンド（`gh issue list > x.txt`）とヒアドキュメント（`cat > x.md <<EOF`）は、
 * 書き込む中身があるので対象外。
 */
function isEmptyContentOverwrite(_tokens, { stage }) {
  const redirect = OUTPUT_REDIRECT.exec(stage)
  if (!redirect) return false

  // `>` と、それに前置された fd 番号（`1>`）を落とし、出力を作る側だけを取り出す
  const producerEnd = redirect.index + redirect[0].length - redirect[1].length - 1
  const producer = tokenize(stage.slice(0, producerEnd))

  if (producer.length === 0) return true
  if (producer.length === 1 && (producer[0] === ':' || producer[0] === 'true')) return true
  if (producer[0] === 'cat' && producer[1] === '/dev/null') return true
  if (producer[0] !== 'echo' && producer[0] !== 'printf') return false
  return producer.slice(1).every((argument) => isEmptyOutputArgument(argument))
}

function matchesRule(rule, tokens, context) {
  if (rule.command && tokens[0] !== rule.command) return false
  if (rule.prefix && !hasPrefix(tokens, rule.prefix)) return false
  if (rule.anyFlag && !tokens.some((token) => rule.anyFlag.includes(token))) return false
  if (rule.flagValue && findFlagValue(tokens, rule.flagValue[0]) !== rule.flagValue[1]) return false
  if (
    rule.subcommandAnywhere &&
    !tokens.slice(1).some((token) => rule.subcommandAnywhere.includes(token))
  ) {
    return false
  }
  if (rule.detect && !rule.detect(tokens, context)) return false
  return true
}

function describeViolation(rule, detail) {
  const advice = rule.advice ? `。${rule.advice}` : ''
  return `${rule.label}（${rule.category}: ${rule.why}）: ${detail}${advice}`
}

/** コマンド1段分を全ルールに掛け、最初に該当したルールの説明を返す。該当しなければ null。 */
function detectInStage(
  stage,
  { projectDir, tempDir, readDefaultBranchName, isDependencyInstalling }
) {
  const tokens = normalizeCommandStart(tokenize(stage))
  const context = { stage, projectDir, tempDir, readDefaultBranchName, isDependencyInstalling }

  for (const rule of FORBIDDEN_COMMANDS) {
    if (rule.detectWholeCommand) continue
    if (matchesRule(rule, tokens, context)) return describeViolation(rule, stage)
  }
  return null
}
