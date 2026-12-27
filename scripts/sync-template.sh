#!/usr/bin/env bash
# 責務: テンプレートリポジトリ（claude-dev-template）の更新を、このリポジトリへ取り込む。
#   前回取り込んだ版・最新の版・このリポジトリの 3-way でファイルの中身だけを合わせるので、
#   プロジェクト側の追記は残り、履歴に増えるのは同期した人のコミットだけになる。
#   git merge を使わないのは、テンプレートの全コミットが作者名ごとプロジェクトの履歴に入るため。
#   履歴を共有しないと git は前回の版を見つけられないので、VERSION_FILE に記録する。
#
#   同期用ブランチを切り、commit せずに変更を当て、除外パスだけ元に戻して停止する。
#   commit と本線へのマージは人間が行う。
#
#   TEMPLATE_URL・EXCLUDE_PATHS・EXCLUDE_EXCEPTIONS は、/setup と scripts/ci/check-markdown-links.mjs が
#   文字列として読む。readonly・シングルクォートの書式を変えず、配列の中に ' や ) を含むコメントを置かない。
#   is_excluded の判定を変えたら、check-markdown-links.mjs の isExcludedFromSync も同じに直す。
#
# 実行方法・除外対象・衝突したときの対処は `./scripts/sync-template.sh --help` を見ること
# （説明の正は下の usage()。ここに二重に書かない）。

set -euo pipefail

readonly TEMPLATE_URL='https://github.com/kasiopeiya/claude-dev-template.git'
readonly TEMPLATE_BRANCH='main'

# 前回取り込んだテンプレートのコミット ID を1行で持つ。
readonly VERSION_FILE='.template-version'

# git が commit メッセージの初期値に使う。
readonly SYNC_COMMIT_MESSAGE='chore: テンプレートを同期'

# 除外パス。末尾が / のものはディレクトリ配下すべて、それ以外は完全一致で判定する。
readonly EXCLUDE_PATHS=(
  'README.md'
  '.gitignore'
  'docs/requirements.md'
  'docs/requirements-detail.md'
  'docs/design/'
  'docs/design-hub.md'
  'docs/adr/'
  'docs/project-context/'
  '.github/'
  'scripts/auto-programmer/config.mjs'
)

# 除外の例外。EXCLUDE_PATHS に当たっても、ここに挙げたパスは同期する。
readonly EXCLUDE_EXCEPTIONS=(
  '.github/workflows/doc-consistency-weekly.yml'
  '.github/workflows/code-policy-weekly.yml'
  '.github/workflows/halve-doc-weekly.yml'
  '.github/workflows/close-human-review-issue.yml'
  'docs/adr/adr-template.md'
)

usage() {
  cat <<'HELP'
使い方:
  ./scripts/sync-template.sh          テンプレートの更新を同期ブランチに取り込む（commit はしない）
  ./scripts/sync-template.sh --help   この使い方を表示する

前提:
  git リポジトリの中で、未コミットの変更が無い状態で実行すること。
  どちらか欠けていれば、何も変更せずエラー終了する。

取り込み方:
  前回取り込んだ版から最新までの変更だけを当てる。テンプレートのコミット履歴は
  持ち込まない（知らない人のコミットを、プロジェクトの履歴に増やさないため）。

HELP
  printf '前回の版の記録（%s）:\n' "$VERSION_FILE"
  cat <<'HELP'
  前回取り込んだテンプレートのコミット ID が1行で入る。同期のたびに書き換わるので、
  ほかの変更と一緒に commit する。
  無ければ、テンプレートと共有する履歴から割り出し、その値を表示する。
  次のときは、前回取り込んだコミット ID を手で書き、commit してからやり直す。
    - 共有する履歴が無く、割り出せずに止まった
    - 表示された値が、実際に取り込んだ版より古い（過去の同期の PR を squash merge した場合）

除外するパス（プロジェクト固有の内容に育つため、テンプレート側の変更を取り込まない）:
HELP
  printf '  %s\n' "${EXCLUDE_PATHS[@]}"
  cat <<'HELP'

  docs/adr/ を除外するのは、利用先ではハーネスが補助でありテンプレートの ADR を
  利用先の ADR 一覧に混ぜないため。同期されるファイルからは ADR を参照しない
  （利用先ではテンプレートの ADR を消すので、参照が切れる）。

除外の例外（除外パスに当たっても同期する。.github/ は丸ごと除外のため、テンプレート側の
ワークフローを利用先へ届けるにはここへ足す必要がある）:
HELP
  printf '  %s\n' ${EXCLUDE_EXCEPTIONS[@]+"${EXCLUDE_EXCEPTIONS[@]}"}
  cat <<'HELP'

衝突したときの対処:
  衝突が出ても中断せず、除外処理まで進めて衝突ファイル一覧を表示して停止する。
  表示されたファイルを開いて衝突マーカーを解消し、git add してから commit する。

同期をやめるとき（commit する前）:
  git switch --discard-changes <元のブランチ>
  git branch -d <同期ブランチ>
HELP
}

abort() {
  echo "エラー: $1" >&2
  exit 1
}

# 引数 path が除外対象なら 0 を返す。
is_excluded() {
  local path="$1" exception pattern
  for exception in ${EXCLUDE_EXCEPTIONS[@]+"${EXCLUDE_EXCEPTIONS[@]}"}; do
    [[ "$path" == "$exception" ]] && return 1
  done
  for pattern in "${EXCLUDE_PATHS[@]}"; do
    if [[ "$pattern" == */ ]]; then
      [[ "$path" == "$pattern"* ]] && return 0
    else
      [[ "$path" == "$pattern" ]] && return 0
    fi
  done
  return 1
}

# 同期ブランチ名を決める。同名があれば連番を付ける。
resolve_branch_name() {
  local base
  base="sync/template-$(date +%Y%m%d)"
  local candidate="$base"
  local suffix=2
  while git show-ref --verify --quiet "refs/heads/$candidate"; do
    candidate="$base-$suffix"
    suffix=$((suffix + 1))
  done
  echo "$candidate"
}

# 同期をやめるときに git switch へ渡す引数を返す。
# ブランチの上にいなければ（detached HEAD）、コミット ID で戻れるようにする。
resolve_return_target() {
  git symbolic-ref --short -q HEAD || echo "--detach $(git rev-parse HEAD)"
}

print_list() {
  local title="$1"
  shift
  echo
  echo "$title"
  if [[ $# -eq 0 ]]; then
    echo "  （なし）"
  else
    printf '  %s\n' "$@"
  fi
}

# 取得したテンプレートの最新のコミット ID を返す。
# FETCH_HEAD は別の git fetch で書き換わるので、fetch_template の直後に呼ぶ。
resolve_latest_commit() {
  git rev-parse FETCH_HEAD
}

# 前回取り込んだテンプレートのコミット ID を標準出力に返す。分からなければ止める。
# 標準出力は戻り値に使うので、人間への表示は標準エラーに出す。
resolve_previous_commit() {
  local latest=$1 recorded previous
  if [[ -f $VERSION_FILE ]]; then
    recorded="$(tr -d '[:space:]' <"$VERSION_FILE")"
    # ブランチ名などを通すと、指す先が動いて前回の版にならない。
    [[ $recorded =~ ^[0-9a-f]{7,64}$ ]] ||
      abort "$VERSION_FILE の値がコミット ID でない: $recorded"
    previous="$(git rev-parse -q --verify "$recorded^{commit}")" &&
      git merge-base --is-ancestor "$previous" "$latest" ||
      abort "$VERSION_FILE のコミットがテンプレートの履歴に無い: $recorded"
    echo "前回取り込んだ版（$VERSION_FILE の記録）: $previous" >&2
  else
    previous="$(git merge-base HEAD "$latest")" ||
      abort "前回取り込んだ版が分からない。そのコミット ID を $VERSION_FILE に書き、commit してからやり直すこと。"
    echo "前回取り込んだ版（共有する履歴から割り出した）: $previous" >&2
    echo "  実際より古ければ同期をやめ、正しいコミット ID を $VERSION_FILE に書き、commit してからやり直すこと。" >&2
  fi
  echo "$previous"
}

# 最新の中身を持ち、前回の版を親にした仮のコミットを作り、その ID を返す。どのブランチにも載らない。
create_squashed_commit() {
  local previous=$1 latest=$2
  git commit-tree "$latest^{tree}" -p "$previous" -m "$SYNC_COMMIT_MESSAGE"
}

# 仮のコミットの変更（前回の版から最新まで）を、commit せずに当てる。衝突しても中断せず、除外処理まで進める。
# 当てられなかった失敗（未解消のファイルが無い）だけは止める。
apply_template_changes() {
  local branch=$1 squashed=$2
  # rerere.autoupdate が効くと、衝突しても未解消のファイルが残らず、下の判定が誤る。
  if ! git cherry-pick --no-rerere-autoupdate --no-commit "$squashed"; then
    [[ -n "$(git ls-files -u)" ]] ||
      abort "変更を当てられなかった（上の git のエラーを参照）。同期ブランチ $branch を消してやり直すこと。"
  fi
}

record_template_version() {
  local latest=$1
  echo "$latest" >"$VERSION_FILE"
  git add -- "$VERSION_FILE"
}

remaining_conflicts=()
imported_paths=()
restored_paths=()

# 衝突したパスのうち、除外して戻すもの以外を remaining_conflicts に積む。
# 除外処理より前に呼ぶ（戻すと衝突の記録が消える）。is_excluded で文字列として比べるので quotePath を切る。
collect_remaining_conflicts() {
  local path
  while IFS= read -r path; do
    if [[ -n $path ]] && ! is_excluded "$path"; then
      remaining_conflicts+=("$path")
    fi
  done < <(git -c core.quotePath=false ls-files -u | cut -f2 | sort -u)
}

# 同期で変わったパスのうち、除外パスを HEAD の内容に戻して restored_paths に積む。
# --no-renames：リネームを1件にまとめると移動元が出ず、除外パスからの移動元を戻せないため。
restore_excluded_paths() {
  local changed=() path
  while IFS= read -r path; do
    if [[ -n $path ]]; then
      changed+=("$path")
    fi
  done < <(git -c core.quotePath=false diff --name-only --no-renames HEAD)

  for path in ${changed[@]+"${changed[@]}"}; do
    is_excluded "$path" || continue
    if git cat-file -e "HEAD:$path" 2>/dev/null; then
      git checkout HEAD -- "$path"
    else
      # テンプレート側の新規追加分。プロジェクトには不要なので削除する。
      git rm -f --quiet -- "$path"
    fi
    restored_paths+=("$path")
  done
}

# 除外パスを戻した後も HEAD と差があるパス（テンプレートから取り込んだもの）を imported_paths に積む。
collect_imported_paths() {
  local path
  while IFS= read -r path; do
    if [[ -n $path ]]; then
      imported_paths+=("$path")
    fi
  done < <(git -c core.quotePath=false diff --name-only --no-renames HEAD)
}

print_sync_result() {
  local branch=$1 return_target=$2
  echo
  echo "=== テンプレート同期の結果 ==="
  echo "同期ブランチ: $branch"
  echo "取り込んだ版: $(cat "$VERSION_FILE")（$VERSION_FILE に記録した）"
  print_list '取り込んだファイル:' ${imported_paths[@]+"${imported_paths[@]}"}
  print_list '除外して元に戻したファイル:' ${restored_paths[@]+"${restored_paths[@]}"}
  print_list '衝突したファイル:' ${remaining_conflicts[@]+"${remaining_conflicts[@]}"}
  echo
  echo 'commit はしていない。内容を確認し、衝突があれば解消してから commit すること。'
  echo '同期をやめるときは、commit する前に次を打つ。'
  echo "  git switch --discard-changes $return_target"
  echo "  git branch -d $branch"
}

# 前提を確かめ、リポジトリ直下へ移る。cd を呼び出し元に効かせるため、サブシェルで呼ばない。
# git diff はリポジトリ直下からのパスを返し、checkout・rm は実行場所からのパスとして読むので、直下にそろえる。
move_to_clean_repo_root() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || abort 'git リポジトリの中で実行すること。'
  cd "$(git rev-parse --show-toplevel)"
  [[ -z "$(git status --porcelain)" ]] || abort '未コミットの変更がある。commit または stash してから実行すること。'
}

# テンプレートを FETCH_HEAD に取る。リモートとしては登録せず、origin にも触れない。
fetch_template() {
  echo "テンプレートを取得する: $TEMPLATE_URL ($TEMPLATE_BRANCH)"
  git fetch "$TEMPLATE_URL" "$TEMPLATE_BRANCH"
}

switch_to_sync_branch() {
  local branch=$1
  git switch -c "$branch"
  echo "同期ブランチを作成した: $branch"
}

main() {
  if [[ ${1:-} == '--help' || ${1:-} == '-h' ]]; then
    usage
    exit 0
  fi
  [[ $# -eq 0 ]] || abort "不明な引数: $1（使い方は --help）"

  move_to_clean_repo_root
  fetch_template
  local latest previous squashed return_target branch
  latest="$(resolve_latest_commit)"
  previous="$(resolve_previous_commit "$latest")"
  squashed="$(create_squashed_commit "$previous" "$latest")" ||
    abort '取り込み用の仮のコミットを作れなかった（上の git のエラーを参照）。'
  return_target="$(resolve_return_target)"
  branch="$(resolve_branch_name)"
  switch_to_sync_branch "$branch"
  apply_template_changes "$branch" "$squashed"
  collect_remaining_conflicts
  restore_excluded_paths
  collect_imported_paths
  record_template_version "$latest"
  print_sync_result "$branch" "$return_target"
}

main "$@"
