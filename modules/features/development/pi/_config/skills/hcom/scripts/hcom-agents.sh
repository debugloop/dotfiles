#!/usr/bin/env bash
# usage: hcom-agents.sh [--tag <tag>]
# Lists the live hcom agents with their owner tag, mode, status and task, for headless agents too.
# The task is the agent's Pi session name, read from the last session_info entry of its transcript,
# because hcom stores no task. --tag limits the list to the agents with exactly that tag.
set -euo pipefail
tag=""
while (($#)); do
  case "$1" in
    --tag) tag=$2; shift 2 ;;
    *) echo "usage: $0 [--tag <tag>]" >&2; exit 2 ;;
  esac
done
hcom list --json | jq -r --arg tag "$tag" '
  .[] | select($tag == "" or (.tag // "") == $tag)
  | [.name, (.tag // "-"), (if .headless then "headless" else "window" end), .status, (.transcript_path // "")]
  | @tsv' |
  while IFS=$'\t' read -r name owner mode status transcript; do
    task=""
    [[ -r "$transcript" ]] && task=$(grep '"type":"session_info"' "$transcript" | tail -n 1 | jq -r '.name // empty')
    printf '%s\t%s\t%s\t%s\t%s\n' "$name" "$owner" "$mode" "$status" "${task:--}"
  done | column -t -s $'\t' -N NAME,TAG,MODE,STATUS,TASK
