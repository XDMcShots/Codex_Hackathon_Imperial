#!/usr/bin/env bash

set -u

ci_zero_sha="0000000000000000000000000000000000000000"
ci_event_name="${CI_EVENT_NAME:-}"
ci_push_base_sha="${CI_PUSH_BASE_SHA:-}"
ci_push_forced="${CI_PUSH_FORCED:-false}"
ci_pr_base_sha="${CI_PR_BASE_SHA:-}"
ci_pr_head_sha="${CI_PR_HEAD_SHA:-}"
ci_current_sha="${CI_CURRENT_SHA:-}"
ci_dispatch_profile="${CI_DISPATCH_PROFILE:-}"

ci_product_changed=true
ci_comparison_base=""
ci_comparison_head="$ci_current_sha"
ci_comparison_mode="unrecognized-event"
ci_profile=""

if [[ "$ci_event_name" == "pull_request" ]]; then
  ci_comparison_base="$ci_pr_base_sha"
  ci_comparison_head="$ci_pr_head_sha"
  ci_comparison_mode="three-dot"
elif [[ "$ci_event_name" == "push" ]] &&
  [[ "$ci_push_forced" != "true" ]] &&
  [[ -n "$ci_push_base_sha" ]] &&
  [[ "$ci_push_base_sha" != "$ci_zero_sha" ]]; then
  ci_comparison_base="$ci_push_base_sha"
  ci_comparison_mode="two-dot"
elif [[ "$ci_event_name" == "push" ]]; then
  ci_comparison_mode="new-or-forced-push"
elif [[ "$ci_event_name" == "workflow_dispatch" ]]; then
  ci_profile="${ci_dispatch_profile:-repository-checks}"
  case "$ci_profile" in
    repository-only)
      if [[ -z "$ci_current_sha" ]] ||
        ! git cat-file -e "$ci_current_sha^{commit}" 2>/dev/null ||
        ! ci_comparison_base="$(git rev-parse "$ci_current_sha^" 2>/dev/null)"; then
        echo "Manual repository-only verification requires a resolvable current commit and parent." >&2
        exit 2
      fi
      ci_comparison_mode="manual-repository-only"
      ;;
    repository-checks | product-quality | browser-shard-[1-6] | browser-scenarios | browser-repair-plan | product)
      ci_comparison_mode="manual-$ci_profile"
      ;;
    *)
      echo "Unknown manual verification profile: $ci_dispatch_profile" >&2
      exit 2
      ;;
  esac
fi

if [[ "$ci_comparison_mode" == "two-dot" || "$ci_comparison_mode" == "three-dot" || "$ci_comparison_mode" == "manual-repository-only" ]] &&
  [[ -n "$ci_comparison_base" ]] &&
  [[ -n "$ci_comparison_head" ]] &&
  git cat-file -e "$ci_comparison_base^{commit}" 2>/dev/null &&
  git cat-file -e "$ci_comparison_head^{commit}" 2>/dev/null; then
  ci_changed_paths="$(mktemp)"
  trap 'rm -f "$ci_changed_paths"' EXIT
  ci_diff_succeeded=false

  if [[ "$ci_comparison_mode" == "three-dot" ]]; then
    if git diff --name-only --no-renames -z "$ci_comparison_base...$ci_comparison_head" >"$ci_changed_paths"; then
      ci_diff_succeeded=true
    fi
  elif git diff --name-only --no-renames -z "$ci_comparison_base" "$ci_comparison_head" >"$ci_changed_paths"; then
    ci_diff_succeeded=true
  fi

  if [[ "$ci_diff_succeeded" == "true" ]] && [[ -s "$ci_changed_paths" ]]; then
    ci_product_changed=false
    while IFS= read -r -d '' ci_path; do
      case "$ci_path" in
        docs/* | README.md | AGENTS.md | LICENSE) ;;
        LICENSE*)
          if [[ "$ci_path" == */* ]]; then
            ci_product_changed=true
            break
          fi
          ;;
        *)
          ci_product_changed=true
          break
          ;;
      esac
    done <"$ci_changed_paths"
  elif [[ "$ci_diff_succeeded" != "true" ]]; then
    ci_comparison_mode="diff-failed"
  else
    ci_comparison_mode="empty-diff"
  fi
elif [[ "$ci_comparison_mode" == "two-dot" || "$ci_comparison_mode" == "three-dot" || "$ci_comparison_mode" == "manual-repository-only" ]]; then
  ci_comparison_mode="unresolvable-range"
fi

if [[ "$ci_event_name" == "workflow_dispatch" ]] &&
  [[ "$ci_dispatch_profile" == "repository-only" ]] &&
  [[ "$ci_product_changed" != "false" ]]; then
  echo "Manual repository-only verification was denied: the current commit is empty, ambiguous, or not repository-only." >&2
  exit 2
fi

if [[ -z "$ci_profile" ]]; then
  case "$ci_comparison_mode" in
    two-dot | three-dot)
      if [[ "$ci_product_changed" == "false" ]]; then
        ci_profile="repository-only"
      else
        ci_profile="repository-checks"
      fi
      ;;
    *)
      ci_profile="product-quality"
      ;;
  esac
fi

ci_browser_lanes=()
case "$ci_profile" in
  product)
    ci_browser_lanes=(shard-{1..6} scenarios repair-plan)
    ;;
  browser-*)
    ci_browser_lanes=("${ci_profile#browser-}")
    ;;
esac

ci_browser_matrix=""
if [[ "${#ci_browser_lanes[@]}" -gt 0 ]]; then
  ci_browser_matrix='{"include":['
  separator=""
  for lane in "${ci_browser_lanes[@]}"; do
    suite="$lane"
    if [[ "$lane" == shard-* ]]; then
      suite="${lane#shard-}/6"
    fi
    printf -v ci_browser_matrix '%s%s{"lane":"%s","suite":"%s"}' "$ci_browser_matrix" "$separator" "$lane" "$suite"
    separator=","
  done
  ci_browser_matrix+=']}'
fi

printf 'product_changed=%s\n' "$ci_product_changed"
printf 'verification_profile=%s\n' "$ci_profile"
printf 'browser_matrix=%s\n' "$ci_browser_matrix"
printf 'comparison_base=%s\n' "$ci_comparison_base"
printf 'comparison_head=%s\n' "$ci_comparison_head"
printf 'comparison_mode=%s\n' "$ci_comparison_mode"
