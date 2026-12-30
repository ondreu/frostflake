# Sourced by web_checks.sh and desktop_checks.sh: runs their browser and window
# checks one after another and says at the end what each of them did.
#
# One that fails does not end the job: the others still run, so one round shows
# everything that is broken. At the end a failed check is run once more by
# itself. If it passes then, the job is green and names it as unsteady, in the
# log and in the run's summary: it needs a fix, but not another whole round.
# One that hangs is ended after PROBE_LIMIT and counts as failed: on December 30
# a browser that never answered held a job for its whole hour.
# What guards the user's data is run with `strict` and never gets a second
# try, since words lost one time in twenty are lost words.

PROBE_LIMIT=${PROBE_LIMIT:-900}
probe_names=()
probe_failed=()
probe_strict=()
probe_times=()

_probe() {
  local since=$SECONDS name="$*" status=0
  name="${name//scripts\//}"
  timeout -k 15 "$PROBE_LIMIT" "$@" || status=$?
  probe_times+=("$((SECONDS - since)) $name")
  if ((status != 0)); then printf '\nFAILED (exit %d) after %d s: %s\n\n' "$status" "$((SECONDS - since))" "$name" >&2; fi
  return "$status"
}

probe() { _probe "$@" || probe_failed+=("$(printf '%q ' "$@")"); }
strict() { _probe "$@" || probe_strict+=("$*"); }

# Ends the script with 1 when something is broken.
probes_done() {
  local again unsteady=() broken=("${probe_strict[@]}")
  for again in "${probe_failed[@]}"; do
    printf '\n== once more: %s\n' "$again"
    if eval "timeout -k 15 $PROBE_LIMIT $again"; then unsteady+=("$again"); else broken+=("$again"); fi
  done
  {
    if ((${#broken[@]})); then printf '**Broken**\n\n'; printf -- '- `%s`\n' "${broken[@]}"; printf '\n'; fi
    if ((${#unsteady[@]})); then printf '**Unsteady** (failed, then passed alone)\n\n'; printf -- '- `%s`\n' "${unsteady[@]}"; printf '\n'; fi
    if ((${#probe_times[@]})); then
      printf '**Longest**, in seconds\n\n'
      printf '%s\n' "${probe_times[@]}" | sort -rn | sed -n '1,15s/^\([0-9]*\) \(.*\)/- \1 `\2`/p'
    fi
  } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  printf '\nAll, in seconds:\n'; printf '%s\n' "${probe_times[@]}" | sort -rn
  # GitHub shows these beside the job.
  if [[ -n "${GITHUB_ACTIONS:-}" ]] && ((${#unsteady[@]})); then printf '::warning::Unsteady: %s\n' "${unsteady[@]}"; fi
  ((${#broken[@]} == 0))
}
