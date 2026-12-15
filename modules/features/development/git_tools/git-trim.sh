# git trim: remove stale worktrees and branches of the current repository.
#
# Worktrees are ephemeral, so the only test is age. A worktree's age is the
# time since its last activity: the later of its HEAD commit and its HEAD
# reflog. The reflog changes on every commit, checkout, rebase and reset in
# that worktree. The index is no measure, because every `git status`, from a
# shell prompt or a tool, rewrites it. Uncommitted changes are discarded.
# The main worktree, locked worktrees and the current worktree are kept.
#
# A removed worktree takes its branch along. A branch without a worktree is
# stale by the same rule: the later of its last commit and its reflog, which
# changes on every commit, reset and rebase of that branch. The default branch
# and every branch checked out in a kept worktree are kept.
#
# It lists every worktree and branch with its age and asks before it removes anything.
# Enter means yes. Without a terminal, no answer within 5 seconds means no.
# On a "no", pick a better cutoff from the list and run it again with -d.

usage() {
  echo "usage: git trim [-d|--days N] [-n|--dry-run] [-y|--yes]   (default: 14 days)"
}

days=14
mode=ask
while (($#)); do
  case $1 in
    -d | --days) days=$2; shift ;;
    --days=*) days=${1#*=} ;;
    -n | --dry-run) mode=dry-run ;;
    -y | --yes) mode=yes ;;
    -h | --help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done
[[ $days =~ ^[0-9]+$ ]] || { usage >&2; exit 2; }

now=$(date +%s)
current=$(git rev-parse --show-toplevel)
home_prefix="$HOME/"
common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
default_branch=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || echo origin/main)
default_branch=${default_branch#origin/}
rows=()
doomed_paths=()
doomed_branches=()
declare -A in_worktree=()

# Prints the age in days of the later of two epoch timestamps.
age_days() {
  local last=$(($1 > $2 ? $1 : $2))
  echo $(((now - last) / 86400))
}

# Adds one table row, and the worktree or branch to the removal list when it is
# stale. A branch without a worktree has an empty path.
add() {
  local age=$1 keep=$2 branch=$3 path=$4
  [[ -z $keep ]] && ((age < days)) && keep=newer
  local action=delete
  [[ -n $keep ]] && action="keep ($keep)"
  rows+=("$age"$'\t'"$action"$'\t'"${branch:-detached}"$'\t'"${path#"$home_prefix"}")
  if [[ -z $keep ]]; then
    doomed_paths+=("$path")
    doomed_branches+=("$branch")
  fi
}

consider_worktree() {
  local path=$1 branch=$2 keep=$3
  # A missing directory is a stale record that `git worktree prune` drops.
  # Its branch then counts as a branch without a worktree.
  [[ -d $path ]] || return 0
  [[ -n $branch ]] && in_worktree[$branch]=1
  [[ $path == "$current" ]] && keep=current
  [[ $branch == "$default_branch" && -z $keep ]] && keep=default

  local head reflog
  head=$(git -C "$path" log -1 --format=%ct 2>/dev/null || echo 0)
  reflog=$(stat -c %Y "$(git -C "$path" rev-parse --path-format=absolute --git-path logs/HEAD)" 2>/dev/null || echo 0)
  add "$(age_days "$head" "$reflog")" "$keep" "$branch" "$path"
}

# Records are NUL-separated fields ending in an empty field. The first record is the main worktree.
path="" branch="" keep=main
while IFS= read -r -d '' field; do
  case $field in
    "worktree "*) path=${field#worktree } ;;
    "branch refs/heads/"*) branch=${field#branch refs/heads/} ;;
    locked | "locked "*) [[ -z $keep ]] && keep=locked ;;
    "")
      consider_worktree "$path" "$branch" "$keep"
      path="" branch="" keep=""
      ;;
  esac
done < <(git worktree list --porcelain -z)

while read -r branch head; do
  [[ -n ${in_worktree[$branch]:-} ]] && continue
  keep=""
  [[ $branch == "$default_branch" ]] && keep=default
  reflog=$(stat -c %Y "$common_dir/logs/refs/heads/$branch" 2>/dev/null || echo 0)
  add "$(age_days "$head" "$reflog")" "$keep" "$branch" ""
done < <(git for-each-ref --format='%(refname:short) %(committerdate:unix)' refs/heads)

{
  printf 'AGE\tACTION\tBRANCH\tPATH\n'
  printf '%s\n' "${rows[@]}" | sort -t$'\t' -k1,1nr | sed 's/^\([0-9]*\)\t/\1d\t/'
} | column -t -s$'\t'
echo

worktrees=0
for path in "${doomed_paths[@]}"; do [[ -n $path ]] && worktrees=$((worktrees + 1)); done
branches=$((${#doomed_paths[@]} - worktrees))
summary="$worktrees worktrees and $branches more branches older than $days days"
if ((${#doomed_paths[@]} == 0)); then
  echo "No worktrees or branches are older than $days days."
  exit 0
fi
case $mode in
  dry-run)
    echo "$summary would be removed (dry run)."
    exit 0
    ;;
  ask)
    # Enter means yes. A terminal waits for the answer. Without one, no answer
    # within 5 seconds, or no input at all, means no, so a headless run removes
    # nothing. Scripts pass --yes.
    timeout=()
    [[ -t 0 ]] || timeout=(-t 5)
    if ! read -r "${timeout[@]}" -p "Remove $summary, with uncommitted changes? [Y/n] " answer; then
      echo
      answer=n
    fi
    if [[ -n $answer && ! $answer =~ ^[Yy]([Ee][Ss])?$ ]]; then
      echo "Nothing removed. Pick another cutoff with: git trim -d N"
      exit 1
    fi
    ;;
esac

git worktree prune
for i in "${!doomed_paths[@]}"; do
  [[ -n ${doomed_paths[$i]} ]] && git worktree remove --force "${doomed_paths[$i]}"
  [[ -n ${doomed_branches[$i]} ]] && git branch -D --quiet "${doomed_branches[$i]}"
done
echo "$summary removed."
