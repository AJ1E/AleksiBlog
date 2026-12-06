#!/usr/bin/env bash
set -Eeuo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

APP_ROOT=/var/www/aleksiz
REPO="$APP_ROOT/repo"
RELEASES="$APP_ROOT/releases"
SHARED="$APP_ROOT/shared"
CURRENT="$APP_ROOT/current"
PREVIOUS_FILE="$SHARED/.previous-release"
LOCK_FILE=/run/lock/aleksiz-release.lock
RUN_AS=aleksiz
LEGACY_RELEASE_BIN=/usr/local/sbin/aleksiz-release
HELPER_UNITS=(
  aleksiz-ai-usage.service
  aleksiz-ip-risk.service
  aleksiz-server-status.service
  aleksiz-notes-sync-helper.service
)

PREVIOUS=""
SWITCHED=false
DEPLOY_COMPLETE=false

usage() {
  echo "Usage: $0 <40-hex-sha> | --rollback" >&2
  exit 2
}

if [[ "$(id -u)" -ne 0 ]]; then
  echo "This script must run as root." >&2
  exit 1
fi

if [[ $# -ne 1 ]]; then
  usage
fi

MODE_ARG="$1"

run_as_app() {
  local command
  printf -v command ' %q' "$@"
  su -s /bin/bash "$RUN_AS" -c "${command:1}"
}

acquire_lock() {
  mkdir -p "$(dirname "$LOCK_FILE")"
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "Another deployment or rollback is already running ($LOCK_FILE)." >&2
    exit 1
  fi
}

restart_release_services() {
  systemctl restart aleksiz-astro.service
  local unit
  for unit in "${HELPER_UNITS[@]}"; do
    if systemctl is-active --quiet "$unit"; then
      systemctl restart "$unit"
    elif systemctl is-enabled --quiet "$unit"; then
      systemctl start "$unit"
    fi
  done
}

wait_for_local_astro() {
  local attempt
  for attempt in $(seq 1 15); do
    if curl --fail --silent --max-time 3 http://127.0.0.1:4322/ > /dev/null; then
      return 0
    fi
    sleep 1
  done
  echo "Local Astro probe http://127.0.0.1:4322/ did not become healthy in time." >&2
  return 1
}

verify_services_and_http() {
  nginx -t

  systemctl is-active --quiet nginx
  systemctl is-active --quiet aleksiz-astro.service

  local unit
  for unit in "${HELPER_UNITS[@]}"; do
    if systemctl is-enabled --quiet "$unit" || systemctl is-active --quiet "$unit"; then
      systemctl is-active --quiet "$unit"
    fi
  done

  wait_for_local_astro

  local path
  for path in "/" "/blog/" "/notes/"; do
    curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:4322${path}" > /dev/null
  done

  curl --fail --silent --show-error --max-time 5 --resolve aleksiz.com:443:127.0.0.1 https://aleksiz.com/ > /dev/null
}

atomic_switch_current() {
  local target_dir="$1"
  local tmp_link="${CURRENT}.next.$$"
  ln -s "$target_dir" "$tmp_link"
  mv -Tf "$tmp_link" "$CURRENT"
}

on_deploy_exit() {
  local exit_code=$?
  trap - EXIT
  if [[ "$DEPLOY_COMPLETE" == true ]]; then
    exit 0
  fi

  set +e

  local current_target=""
  if [[ -L "$CURRENT" ]]; then
    current_target="$(readlink -f "$CURRENT" || true)"
  fi

  if [[ "$SWITCHED" == true ]] || [[ -n "$PREVIOUS" && -n "$current_target" && "$current_target" != "$PREVIOUS" ]]; then
    echo "Deployment verification failed; restoring previous release..." >&2
    if [[ -n "$PREVIOUS" && -d "$PREVIOUS" ]]; then
      atomic_switch_current "$PREVIOUS"
      restart_release_services
      wait_for_local_astro
      echo "Restored previous release: $PREVIOUS" >&2
    else
      echo "No valid previous release directory found to restore." >&2
    fi
  fi

  exit "${exit_code:-1}"
}

deploy_commit() {
  local target_sha="$1"

  if [[ ! -d "$REPO/.git" ]]; then
    echo "Missing deployment repository: $REPO" >&2
    exit 1
  fi

  acquire_lock

  run_as_app git -C "$REPO" fetch --quiet origin main
  if ! run_as_app git -C "$REPO" merge-base --is-ancestor "$target_sha" origin/main; then
    echo "Commit $target_sha is not an ancestor of origin/main." >&2
    exit 1
  fi

  mkdir -p "$SHARED"
  if [[ -L "$CURRENT" ]]; then
    PREVIOUS="$(readlink -f "$CURRENT" || true)"
    if [[ -n "$PREVIOUS" && -d "$PREVIOUS" ]]; then
      printf '%s\n' "$PREVIOUS" > "$PREVIOUS_FILE"
    fi
  fi

  trap on_deploy_exit EXIT

  local origin_main_head
  origin_main_head="$(run_as_app git -C "$REPO" rev-parse origin/main)"

  if [[ "$origin_main_head" == "$target_sha" && -x "$LEGACY_RELEASE_BIN" ]]; then
    # Release fd 9 before calling aleksiz-release in case it acquires the same lock file.
    exec 9>&-
    NOTES_SYNC_REQUIRED=0 NOTES_SYNC_TRANSPORT=archive "$LEGACY_RELEASE_BIN" main
    SWITCHED=true
    exec 9>"$LOCK_FILE"
    flock -w 30 9 || true
  else
    local short_commit release_dir
    short_commit="${target_sha:0:12}"
    release_dir="$RELEASES/$(date -u +%Y%m%d-%H%M%S)-$short_commit"

    mkdir -p "$release_dir"
    run_as_app git -C "$REPO" archive "$target_sha" | tar -x -C "$release_dir"
    printf '%s\n' "$target_sha" > "$release_dir/.release-commit"
    chown -R "$RUN_AS:$RUN_AS" "$release_dir"

    if [[ -d "$CURRENT/.cache/notes" ]]; then
      mkdir -p "$release_dir/.cache"
      cp -a "$CURRENT/.cache/notes" "$release_dir/.cache/notes"
      chown -R "$RUN_AS:$RUN_AS" "$release_dir/.cache"
    fi

    run_as_app env \
      HOME="$APP_ROOT" \
      PATH=/usr/local/bin:/usr/bin:/bin \
      ASTRO_TELEMETRY_DISABLED=1 \
      NOTES_SYNC_REQUIRED=0 \
      NOTES_SYNC_TRANSPORT=archive \
      /bin/bash -c "cd '$release_dir' && /usr/local/bin/pnpm install --frozen-lockfile && /usr/local/bin/pnpm build"

    atomic_switch_current "$release_dir"
    SWITCHED=true
    restart_release_services
  fi

  if [[ ! -f "$CURRENT/.release-commit" ]]; then
    echo "Missing $CURRENT/.release-commit after switch." >&2
    exit 1
  fi

  local deployed_sha
  deployed_sha="$(tr -d '[:space:]' < "$CURRENT/.release-commit")"
  if [[ "$deployed_sha" != "$target_sha" ]]; then
    echo "Deployed commit mismatch: expected $target_sha, got $deployed_sha." >&2
    exit 1
  fi

  verify_services_and_http

  DEPLOY_COMPLETE=true
  trap - EXIT
  echo "Successfully deployed $target_sha to $(readlink -f "$CURRENT")"
}

rollback_release() {
  acquire_lock

  if [[ ! -f "$PREVIOUS_FILE" ]]; then
    echo "Missing previous release record: $PREVIOUS_FILE" >&2
    exit 1
  fi

  local previous_dir current_dir=""
  previous_dir="$(tr -d '[:space:]' < "$PREVIOUS_FILE")"
  if [[ -z "$previous_dir" || ! -d "$previous_dir" ]]; then
    echo "Previous release directory does not exist: ${previous_dir:-<empty>}" >&2
    exit 1
  fi

  if [[ -L "$CURRENT" ]]; then
    current_dir="$(readlink -f "$CURRENT" || true)"
  fi

  if [[ "$previous_dir" == "$current_dir" ]]; then
    echo "Current release is already $previous_dir; refusing no-op rollback." >&2
    exit 1
  fi

  atomic_switch_current "$previous_dir"
  restart_release_services
  wait_for_local_astro

  echo "Rolled back current release from ${current_dir:-<none>} to $previous_dir"
}

if [[ "$MODE_ARG" == "--rollback" ]]; then
  rollback_release
elif [[ "$MODE_ARG" =~ ^[0-9a-f]{40}$ ]]; then
  deploy_commit "$MODE_ARG"
else
  usage
fi
