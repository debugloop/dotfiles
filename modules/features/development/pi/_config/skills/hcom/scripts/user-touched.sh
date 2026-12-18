#!/usr/bin/env bash
# usage: user-touched.sh <peer>
# Prints "yes" when the user worked in the peer's Pi window, else "no".
# A typed message or a questionnaire answer counts, also one that arrives after the call returned. Older ask_user answers also count.
# Launch and resume tasks and hcom messages do not count. A task counts as a
# launch task when it carries a marker line such as `pr-babysit owner:`, or is the first message.
set -euo pipefail
peer=$1
sid=$(hcom list --json 2>/dev/null | jq -r --arg p "$peer" '.[] | select(.name == $p or .base_name == $p) | .session_id' | head -1)
[[ -z "$sid" ]] && sid=$(hcom list --stopped "$peer" --json 2>/dev/null | jq -r 'if type == "array" then .[0] else . end | .session_id // empty' 2>/dev/null || true)
[[ -z "$sid" ]] && { echo "unknown: no session for $peer" >&2; exit 2; }
file=$(find "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions" -name "*_${sid}.jsonl" -print -quit)
[[ -z "$file" ]] && { echo "unknown: no session file for $peer" >&2; exit 2; }
jq -rs '
  def text: if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end;
  [.[] | select(.type == "message") | .message] as $m
  | ([$m[] | select(.role == "user") | .content | text]
     | .[1:]
     | map(select((startswith("<hcom>") or test("pr-babysit (owner|reviewer):")) | not))
     | length) as $typed
  | ([$m[] | select(.role == "toolResult" and (.toolName == "questionnaire" or .toolName == "ask_user") and (.details.pending | not))] | length) as $blocking
  | ([.[] | select(.type == "custom_message" and .customType == "questionnaire-answer")] | length) as $later
  | ($blocking + $later) as $answers
  | if $typed + $answers > 0 then "yes" else "no" end' "$file"
