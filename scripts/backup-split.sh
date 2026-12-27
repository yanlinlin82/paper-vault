#!/usr/bin/env bash
#
# Split backup for Paper Vault.
#
# The data directory is backed up in two parts:
#
#   core        metadata, labels, citation graph, inbox.db, trash metadata
#   attachments papers/*/files and trash/*/files (the large PDFs)
#
# Modes:
#   snapshot  Recurring rsync hardlink generations under <backup-root>/snapshots/,
#             same strategy as my-scripts/git-repos:
#               - unchanged data (same digest as latest) creates no generation
#               - two rsync passes, verify before `latest` advances
#               - verified generations are read-only; retention is
#                 hour 24 / day 7 / week 4 / month 3, deleting only verified ones
#               - inbox.db uses SQLite's online backup API, so a snapshot can run
#                 while the app is open; on failure it retries once and leaves
#                 `latest` unchanged
#               - missing <backup-root> (disk not mounted) exits 0 with
#                 SKIPPED-NO-DISK
#   archive   One-off timestamped .tar.zst archives with a manifest and checksums,
#             for offline exports and non-POSIX destinations.
#
# Usage:
#   scripts/backup-split.sh [options]
#   scripts/backup-split.sh --status
#   scripts/backup-split.sh --deep-check
#
# Run with --help for all options.  index.db* is excluded because it is a
# rebuildable cache.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname -- "$SCRIPT_DIR")"
TS="$(date +%Y%m%d-%H%M%S)"

MODE="snapshot"
SNAPSHOT_ACTION="backup"
DATA_DIR="${PAPER_VAULT_DATA_DIR:-$HOME/.local/share/paper-vault}"
BACKUP_ROOT="${PAPER_VAULT_BACKUP_ROOT:-/mnt/usb/Backup/paper-vault}"
KEEP_HOURLY="${PAPER_VAULT_BACKUP_KEEP_HOURLY:-24}"
KEEP_DAILY="${PAPER_VAULT_BACKUP_KEEP_DAILY:-7}"
KEEP_WEEKLY="${PAPER_VAULT_BACKUP_KEEP_WEEKLY:-4}"
KEEP_MONTHLY="${PAPER_VAULT_BACKUP_KEEP_MONTHLY:-3}"
DEEP_CHECK_SAMPLE="${PAPER_VAULT_BACKUP_SAMPLE:-50}"
DEEP_CHECK_MAX_BYTES=52428800
CORE_DEST=""
ATTACH_DEST=""
WITH_LEGACY=1
WITH_INDEX=0
DO_CONFIG=1
CONFIG_PATH="$PROJECT_ROOT/config.json"
ENCRYPT_CONFIG=0
DO_ELECTRON=1
WITH_COOKIES=0
ALLOW_RUNNING=0
FORCE=0
DRY_RUN=0
VERIFY=1
TAR_META_FLAGS=()
AUX_STAGE=""

usage() {
  cat <<'EOF'
Split backup for Paper Vault.

Usage:
  scripts/backup-split.sh [options]
  scripts/backup-split.sh --status
  scripts/backup-split.sh --deep-check

Modes:
  --mode snapshot         Recurring rsync hardlink generations under
                          <backup-root>/snapshots/<YYYY-MM-DD-HHMM>/ with a
                          `latest` symlink (default). Requires a POSIX
                          filesystem. Same strategy as my-scripts/git-repos:
                            - same digest as latest: SKIPPED-NO-CHANGE
                            - two rsync passes, verify before `latest` advances
                            - verified generations are read-only (chmod a-w)
                            - retention: hour 24 / day 7 / week 4 / month 3,
                              deleting only verified generations
                            - <backup-root> missing (disk not mounted):
                              SKIPPED-NO-DISK, exit code 0
                            - inbox.db uses SQLite's online backup API, so a
                              snapshot can run while Paper Vault is open
                          Each generation holds core/, attachments/, aux/,
                          manifest.tsv, .digest, .verified and verify.log.
  --mode archive          Timestamped core + attachment .tar.zst archives.
                          POSIX mode/owner/mtime and, when available, xattrs/ACLs
                          are stored in the tar headers, so metadata survives on
                          NTFS/exFAT/CIFS destinations.

Paths:
  --backup-root DIR       Backup root. Default: $PAPER_VAULT_BACKUP_ROOT or
                          /mnt/usb/Backup/paper-vault
  --data-dir DIR          Data directory. Default: $PAPER_VAULT_DATA_DIR or
                          ~/.local/share/paper-vault
  --core-dest DIR         archive only: exact output dir for core.
                          Default: <backup-root>/archive/<timestamp>/core
  --attach-dest DIR       archive only: exact output dir for attachments.
                          Default: <backup-root>/archive/<timestamp>/attachments

Content:
  --no-legacy             Exclude entries.json, all_metadata.json and inbox/
                          (already migrated to inbox.db; useful to save space)
  --with-index            archive only: include index.db* (rebuildable cache)

Config and Electron state (archive: aux.tar.zst; snapshot: aux/):
  --config PATH           Config file. Default: <project>/config.json
  --no-config             Do not copy config.json
  --encrypt-config        Encrypt config.json with gpg symmetric encryption
  --no-electron           Do not copy Electron ui/window state
  --with-cookies          Include Electron Cookies and Local Storage (sensitive)

Safety and checks:
  --allow-running         archive only: continue even if a uvicorn backend is
                          running (inbox.db may be inconsistent). Snapshot mode
                          already runs safely alongside the app.
  --force                 archive only: continue when the free-space estimate
                          is insufficient
  --dry-run               Print actions without writing anything
  --no-verify             archive only: skip zstd test and sha256 checksums
  --status                Print the snapshot target's latest generation, last
                          run, generation count and free space (no writes).
  --deep-check            Monthly-strength check of the latest verified
                          snapshot: manifest, sqlite integrity_check and a
                          random md5 sample of unchanged files against the live
                          data directory.
  -h, --help              Show this help

Examples:
  # Hourly snapshot to the USB disk (what the systemd timer runs)
  scripts/backup-split.sh

  # Inspect the target
  scripts/backup-split.sh --status

  # Offline export to plain archives
  scripts/backup-split.sh --mode archive --backup-root /mnt/d/Backup/paper-vault

Restore (snapshot mode):
  L=$(readlink -f /mnt/usb/Backup/paper-vault/snapshots/latest)
  rsync -aHAX "$L/core/" <restore-dir>/
  rsync -aHAX "$L/attachments/" <restore-dir>/
  # aux/config.json and aux/electron-state.tar.gz are optional; index.db is
  # rebuilt on the next start.

Restore (archive mode):
  zstd -dc <core-dest>/core.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
  zstd -dc <attach-dest>/attachments.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
  zstd -dc <core-dest>/aux.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
    # aux.tar.zst is optional (config/Electron state); omit --xattrs/--acls if
    # the extracting tar does not support them.
  index.db is rebuilt on the next start.

Notes:
  - Verified generations are read-only; copy files out instead of editing them.
  - Legacy files are useful for a full pre-change snapshot; use --no-legacy for
    the smaller operational backup.
  - On NTFS/exFAT/CIFS use --mode archive.  The tar archives keep the POSIX
    metadata; the destination filesystem does not need to support chmod/symlinks.
  - Snapshot mode does not judge free space; du and df are written to the log.
  - Retention constants can be overridden through
    PAPER_VAULT_BACKUP_KEEP_{HOURLY,DAILY,WEEKLY,MONTHLY} (tests).
  - Compression is zstd: level 3 for core/aux and level 1 for attachments.  This
    is faster than gzip at comparable or better ratios.
  - The script requires GNU coreutils (realpath, stat), tar, zstd and
    rsync (snapshot mode).
EOF
}

log() { printf '[backup] %s\n' "$*" >&2; }
warn() { printf '[backup] WARNING: %s\n' "$*" >&2; }
die() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

existing_parent() {
  local path="$1"
  while [ ! -d "$path" ]; do
    path="$(dirname -- "$path")"
  done
  printf '%s\n' "$path"
}

free_bytes() {
  df -Pk "$1" | awk 'NR == 2 { print $4 * 1024 }'
}

is_within() {
  case "$1/" in
    "$2"/*) return 0 ;;
  esac
  return 1
}

check_writable_parent() {
  local path="$1" parent
  parent="$(existing_parent "$path")"
  [ -w "$parent" ] || die "destination is not writable: $path (nearest existing parent: $parent)"
}

cleanup_aux_stage() {
  if [ -n "${AUX_STAGE:-}" ]; then
    rm -rf "$AUX_STAGE"
  fi
}
trap cleanup_aux_stage EXIT

build_tar_meta_flags() {
  TAR_META_FLAGS=()
  if command -v tar >/dev/null 2>&1 \
    && tar --xattrs --acls -cf /dev/null -C "$PROJECT_ROOT" README.md >/dev/null 2>&1; then
    TAR_META_FLAGS=( --xattrs --acls )
  else
    warn "tar does not support --xattrs/--acls; preserving modes and mtimes only"
  fi
}

check_snapshot_fs() {
  local path="$1" parent fstype
  parent="$(existing_parent "$path")"
  fstype="$(df -PT "$parent" 2>/dev/null | awk 'NR == 2 { print $2 }')"
  case "$fstype" in
    ntfs*|fuseblk|vfat|exfat|cifs|smb*)
      if [ "$DRY_RUN" -eq 1 ]; then
        warn "snapshot destination $path is on $fstype; POSIX attributes are not preserved. Use --mode archive."
      else
        die "snapshot mode requires a POSIX filesystem; $path is on $fstype. Use --mode archive."
      fi
      ;;
  esac
}

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --mode)
        [ "$#" -ge 2 ] || die "missing value for --mode"
        MODE="$2"
        shift 2
        ;;
      --data-dir)
        [ "$#" -ge 2 ] || die "missing value for --data-dir"
        DATA_DIR="$2"
        shift 2
        ;;
      --backup-root)
        [ "$#" -ge 2 ] || die "missing value for --backup-root"
        BACKUP_ROOT="$2"
        shift 2
        ;;
      --core-dest)
        [ "$#" -ge 2 ] || die "missing value for --core-dest"
        CORE_DEST="$2"
        shift 2
        ;;
      --attach-dest)
        [ "$#" -ge 2 ] || die "missing value for --attach-dest"
        ATTACH_DEST="$2"
        shift 2
        ;;
      --config)
        [ "$#" -ge 2 ] || die "missing value for --config"
        CONFIG_PATH="$2"
        shift 2
        ;;
      --no-legacy)
        WITH_LEGACY=0
        shift
        ;;
      --with-index)
        WITH_INDEX=1
        shift
        ;;
      --no-config)
        DO_CONFIG=0
        shift
        ;;
      --encrypt-config)
        ENCRYPT_CONFIG=1
        shift
        ;;
      --no-electron)
        DO_ELECTRON=0
        shift
        ;;
      --with-cookies)
        WITH_COOKIES=1
        shift
        ;;
      --allow-running)
        ALLOW_RUNNING=1
        shift
        ;;
      --force)
        FORCE=1
        shift
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      --no-verify)
        VERIFY=0
        shift
        ;;
      --status)
        SNAPSHOT_ACTION="status"
        shift
        ;;
      --deep-check)
        SNAPSHOT_ACTION="deep-check"
        shift
        ;;
      -h|--help)
        usage
        exit 0
        ;;
      *)
        die "unknown option: $1 (use --help)"
        ;;
    esac
  done
}

validate() {
  case "$MODE" in
    archive|snapshot) ;;
    *) die "--mode must be 'archive' or 'snapshot' (got: $MODE)" ;;
  esac

  need_cmd realpath
  need_cmd find
  need_cmd du
  need_cmd df
  need_cmd stat
  need_cmd awk
  [ -n "${HOME:-}" ] || die "HOME is not set"
  [ -d "$DATA_DIR" ] || die "data directory not found: $DATA_DIR"
  [ -d "$DATA_DIR/papers" ] || die "not a Paper Vault data directory (missing papers/): $DATA_DIR"

  DATA_DIR="$(cd -- "$DATA_DIR" && pwd -P)"
  CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"

  if [ "$WITH_LEGACY" -eq 0 ]; then
    log "excluding legacy entries.json, all_metadata.json and inbox/"
  fi
  if [ "$MODE" = "archive" ] || [ "$DO_ELECTRON" -eq 1 ]; then
    need_cmd tar
  fi
  if [ "$DO_CONFIG" -eq 1 ] && [ "$ENCRYPT_CONFIG" -eq 1 ]; then
    [ "$DRY_RUN" -eq 1 ] || need_cmd gpg
  fi

  if [ "$MODE" = "snapshot" ]; then
    [ -z "$CORE_DEST" ] || die "--core-dest applies to archive mode only; snapshot generations live under <backup-root>/snapshots/"
    [ -z "$ATTACH_DEST" ] || die "--attach-dest applies to archive mode only; snapshot generations live under <backup-root>/snapshots/"
    BACKUP_ROOT="$(realpath -m -- "$BACKUP_ROOT")"
    [ "$BACKUP_ROOT" != "$DATA_DIR" ] || die "backup root must not be the data directory"
    ! is_within "$BACKUP_ROOT" "$DATA_DIR" || die "backup root must not be inside the data directory"
    need_cmd rsync
    need_cmd sha256sum
    need_cmd md5sum
    if [ "$WITH_INDEX" -eq 1 ]; then
      warn "--with-index is ignored in snapshot mode; index.db is always excluded"
    fi
    if [ "$SNAPSHOT_ACTION" = "backup" ] && [ -f "$DATA_DIR/inbox.db" ]; then
      need_cmd python3
    fi
    return 0
  fi

  if [ -z "$CORE_DEST" ]; then
    CORE_DEST="$BACKUP_ROOT/archive/$TS/core"
  fi
  if [ -z "$ATTACH_DEST" ]; then
    ATTACH_DEST="$BACKUP_ROOT/archive/$TS/attachments"
  fi

  CORE_DEST="$(realpath -m -- "$CORE_DEST")"
  ATTACH_DEST="$(realpath -m -- "$ATTACH_DEST")"

  [ "$CORE_DEST" != "$DATA_DIR" ] || die "core destination must not be the data directory"
  [ "$ATTACH_DEST" != "$DATA_DIR" ] || die "attachment destination must not be the data directory"
  [ "$CORE_DEST" != "$ATTACH_DEST" ] || die "core and attachment destinations must differ"
  ! is_within "$CORE_DEST" "$ATTACH_DEST" || die "core destination must not be inside the attachment destination"
  ! is_within "$ATTACH_DEST" "$CORE_DEST" || die "attachment destination must not be inside the core destination"
  ! is_within "$CORE_DEST" "$DATA_DIR" || die "core destination must not be inside the data directory"
  ! is_within "$ATTACH_DEST" "$DATA_DIR" || die "attachment destination must not be inside the data directory"

  if [ "$DRY_RUN" -eq 0 ]; then
    check_writable_parent "$CORE_DEST"
    check_writable_parent "$ATTACH_DEST"
  else
    local parent
    parent="$(existing_parent "$CORE_DEST")"
    [ -w "$parent" ] || warn "core destination is not writable: $CORE_DEST (parent: $parent)"
    parent="$(existing_parent "$ATTACH_DEST")"
    [ -w "$parent" ] || warn "attachment destination is not writable: $ATTACH_DEST (parent: $parent)"
  fi

  if [ "$WITH_INDEX" -eq 1 ]; then
    warn "including index.db*; it is a rebuildable cache and must be consistent"
  fi
  need_cmd zstd
  if [ "$VERIFY" -eq 1 ]; then
    need_cmd sha256sum
  fi
}

check_app_not_running() {
  command -v pgrep >/dev/null 2>&1 || {
    log "pgrep not found; skipping running-process check"
    return 0
  }

  local procs
  procs="$(pgrep -af 'uvicorn' || true)"
  [ -n "$procs" ] || return 0

  warn "backend process detected:"
  printf '%s\n' "$procs" >&2
  if [ "$DRY_RUN" -eq 1 ]; then
    return 0
  fi
  if [ "$ALLOW_RUNNING" -eq 0 ]; then
    die "quit Paper Vault first, or pass --allow-running (SQLite files may be inconsistent)"
  fi
  warn "continuing with --allow-running; inbox.db/index.db may be inconsistent"
}

build_core_du_excludes() {
  CORE_DU_EXCLUDES=( --exclude=files )
  if [ "$WITH_INDEX" -eq 0 ]; then
    CORE_DU_EXCLUDES+=( --exclude=index.db --exclude=index.db-wal --exclude=index.db-shm )
  fi
  if [ "$WITH_LEGACY" -eq 0 ]; then
    CORE_DU_EXCLUDES+=( --exclude=entries.json --exclude=all_metadata.json --exclude=inbox )
  fi
}

check_space() {
  local core_dir attach_dir
  if [ "$DRY_RUN" -eq 1 ]; then
    core_dir="$(existing_parent "$CORE_DEST")"
    attach_dir="$(existing_parent "$ATTACH_DEST")"
  else
    core_dir="$CORE_DEST"
    attach_dir="$ATTACH_DEST"
  fi

  local core_bytes attach_bytes bytes dir
  core_bytes="$(du -sb "${CORE_DU_EXCLUDES[@]}" "$DATA_DIR" | awk '{print $1}')"
  attach_bytes=0
  for dir in papers trash; do
    [ -d "$DATA_DIR/$dir" ] || continue
    bytes="$(find "$DATA_DIR/$dir" -path '*/files/*' -type f -printf '%s\n' | awk '{s += $1} END {print s + 0}')"
    attach_bytes=$((attach_bytes + bytes))
  done

  local core_need attach_need
  core_need=$((core_bytes + core_bytes / 100 + 64 * 1024 * 1024))
  attach_need=$((attach_bytes + attach_bytes / 100 + 64 * 1024 * 1024))

  local core_free attach_free
  core_free="$(free_bytes "$core_dir")"
  attach_free="$(free_bytes "$attach_dir")"

  if [ "$(stat -c '%d' "$core_dir")" = "$(stat -c '%d' "$attach_dir")" ]; then
    local required available
    required=$((core_need + attach_need))
    available=$core_free
    if [ "$available" -lt "$required" ]; then
      warn "estimated space: $((required / 1024 / 1024)) MiB, available: $((available / 1024 / 1024)) MiB (shared destination)"
      [ "$FORCE" -eq 1 ] || die "not enough free space (use --force to continue)"
    fi
  else
    if [ "$core_free" -lt "$core_need" ]; then
      warn "core needs about $((core_need / 1024 / 1024)) MiB, available: $((core_free / 1024 / 1024)) MiB"
      [ "$FORCE" -eq 1 ] || die "not enough free space for core (use --force to continue)"
    fi
    if [ "$attach_free" -lt "$attach_need" ]; then
      warn "attachments need about $((attach_need / 1024 / 1024)) MiB, available: $((attach_free / 1024 / 1024)) MiB"
      [ "$FORCE" -eq 1 ] || die "not enough free space for attachments (use --force to continue)"
    fi
  fi

  log "space estimate: core $((core_need / 1024 / 1024)) MiB, attachments $((attach_need / 1024 / 1024)) MiB"
}

prepare_empty_dir() {
  local dir="$1" label="$2"
  if [ -d "$dir" ] && [ -n "$(find "$dir" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]; then
    die "$label destination is not empty: $dir"
  fi
  mkdir -p "$dir"
}

write_manifest() {
  local out="$1"
  local paper_dirs metadata_files attachment_files data_bytes dir count
  paper_dirs="$(find "$DATA_DIR/papers" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | wc -l || true)"
  metadata_files="$(find "$DATA_DIR/papers" -type f ! -path '*/files/*' 2>/dev/null | wc -l || true)"
  attachment_files=0
  for dir in papers trash; do
    [ -d "$DATA_DIR/$dir" ] || continue
    count="$(find "$DATA_DIR/$dir" -path '*/files/*' -type f 2>/dev/null | wc -l || true)"
    attachment_files=$((attachment_files + count))
  done
  data_bytes="$(du -sb "$DATA_DIR" | awk '{print $1}')"

  {
    printf 'date=%s\n' "$TS"
    printf 'mode=%s\n' "$MODE"
    printf 'data_dir=%s\n' "$DATA_DIR"
    printf 'with_legacy=%s\n' "$WITH_LEGACY"
    printf 'with_index=%s\n' "$WITH_INDEX"
    printf 'paper_dirs=%s\n' "$paper_dirs"
    printf 'metadata_files=%s\n' "$metadata_files"
    printf 'attachment_files=%s\n' "$attachment_files"
    printf 'data_bytes=%s\n' "$data_bytes"
    if command -v git >/dev/null 2>&1 && [ -d "$PROJECT_ROOT/.git" ]; then
      printf 'git_head=%s\n' "$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || printf 'unknown')"
    fi
  } > "$out"
  chmod 600 "$out" 2>/dev/null || true
}

archive_core() {
  local out="$1/core.tar.zst"
  local excludes=( --exclude='papers/*/files/*' --exclude='trash/*/files/*' )
  if [ "$WITH_INDEX" -eq 0 ]; then
    excludes+=( --exclude='index.db*' )
  fi
  if [ "$WITH_LEGACY" -eq 0 ]; then
    excludes+=( --exclude='entries.json' --exclude='all_metadata.json' --exclude='inbox' )
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "would archive core: $out"
    log "  (cd $DATA_DIR && tar ${excludes[*]} -cf - . | zstd -3 -T0 -o $out)"
    return 0
  fi

  log "archiving core -> $out"
  local tmp="$out.partial"
  rm -f "$tmp"
  if ! ( cd "$DATA_DIR" && tar "${TAR_META_FLAGS[@]}" "${excludes[@]}" -cf - . | zstd -3 -T0 -o "$tmp" ); then
    rm -f "$tmp"
    die "core archive failed"
  fi
  mv -f "$tmp" "$out"
}

archive_attachments() {
  local out="$1/attachments.tar.zst"

  if [ "$DRY_RUN" -eq 1 ]; then
    log "would archive attachments: $out"
    log "  (cd $DATA_DIR && find papers trash -type d -name files -print0 | tar --null -T - -cf - | zstd -1 -T0 -o $out)"
    return 0
  fi

  # Keep the list outside the destination so a failed run leaves no debris
  # that would block a re-run of the same timestamp.
  local list
  list="$(mktemp "${TMPDIR:-/tmp}/pv-attachments.XXXXXX")"
  ( cd "$DATA_DIR" && find papers -type d -name files -print0 > "$list" )
  if [ -d "$DATA_DIR/trash" ]; then
    ( cd "$DATA_DIR" && find trash -type d -name files -print0 >> "$list" )
  fi

  if [ ! -s "$list" ]; then
    warn "no attachment directories found; skipping attachments archive"
    rm -f "$list"
    return 0
  fi

  log "archiving attachments -> $out"
  local tmp="$out.partial"
  rm -f "$tmp"
  if ! ( cd "$DATA_DIR" && tar "${TAR_META_FLAGS[@]}" --null -T "$list" -cf - | zstd -1 -T0 -o "$tmp" ); then
    rm -f "$tmp" "$list"
    die "attachments archive failed"
  fi
  rm -f "$list"
  mv -f "$tmp" "$out"
}

copy_config() {
  local out="$1"
  [ "$DO_CONFIG" -eq 1 ] || return 0
  if [ ! -f "$CONFIG_PATH" ]; then
    warn "config file not found, skipping: $CONFIG_PATH"
    return 0
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    if [ "$ENCRYPT_CONFIG" -eq 1 ]; then
      log "would encrypt $CONFIG_PATH -> $out/config.json.gpg"
    else
      log "would copy $CONFIG_PATH -> $out/config.json"
    fi
    return 0
  fi

  if [ "$ENCRYPT_CONFIG" -eq 1 ]; then
    log "encrypting config -> $out/config.json.gpg"
    gpg --yes --symmetric --cipher-algo AES256 --output "$out/config.json.gpg" "$CONFIG_PATH"
    chmod 600 "$out/config.json.gpg" 2>/dev/null || true
  else
    cp -- "$CONFIG_PATH" "$out/config.json"
    chmod 600 "$out/config.json" 2>/dev/null || warn "could not set 600 on $out/config.json; filesystem may not support POSIX modes"
    warn "config.json contains secrets; store this backup securely"
  fi
}

copy_electron_state() {
  local out="$1"
  [ "$DO_ELECTRON" -eq 1 ] || return 0

  local dir="${XDG_CONFIG_HOME:-$HOME/.config}/paper-vault"
  if [ ! -d "$dir" ]; then
    log "no Electron state directory at $dir; skipping"
    return 0
  fi

  local files=( ui-state.json window-state.json config.json )
  if [ "$WITH_COOKIES" -eq 1 ]; then
    files+=( Cookies "Local Storage" )
  fi

  local existing=() name
  for name in "${files[@]}"; do
    if [ -e "$dir/$name" ]; then
      existing+=( "$name" )
    fi
  done
  if [ "${#existing[@]}" -eq 0 ]; then
    log "no Electron state files found; skipping"
    return 0
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "would archive Electron state: ${existing[*]}"
    return 0
  fi

  tar "${TAR_META_FLAGS[@]}" -czf "$out/electron-state.tar.gz" -C "$dir" "${existing[@]}"
  chmod 600 "$out/electron-state.tar.gz" 2>/dev/null || true
  if [ "$WITH_COOKIES" -eq 1 ]; then
    warn "electron-state.tar.gz includes Cookies/Local Storage; treat it as secret"
  fi
}

verify_archives() {
  local dir="$1"
  shift
  [ "$VERIFY" -eq 1 ] || return 0

  local files=() name
  for name in "$@"; do
    [ -f "$dir/$name" ] || continue
    log "verifying $dir/$name"
    zstd -t "$dir/$name"
    files+=( "$name" )
  done
  [ "${#files[@]}" -gt 0 ] || return 0
  ( cd "$dir" && sha256sum "${files[@]}" > SHA256SUMS && sha256sum -c SHA256SUMS )
}

pack_aux() {
  local out="$1"
  if [ "$DO_CONFIG" -eq 0 ] && [ "$DO_ELECTRON" -eq 0 ]; then
    log "config and Electron state disabled; no aux archive"
    return 0
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    log "would package config/Electron state -> $out/aux.tar.zst"
    return 0
  fi

  AUX_STAGE="$(mktemp -d /tmp/pv-aux.XXXXXX 2>/dev/null || true)"
  if [ -z "$AUX_STAGE" ]; then
    AUX_STAGE="$(mktemp -d "$out/.aux.XXXXXX")"
    warn "using the destination filesystem for aux staging; POSIX modes may not be preserved"
  fi
  chmod 700 "$AUX_STAGE" 2>/dev/null || true
  copy_config "$AUX_STAGE"
  copy_electron_state "$AUX_STAGE"
  if [ -z "$(find "$AUX_STAGE" -mindepth 1 -print -quit 2>/dev/null)" ]; then
    warn "no config or Electron state found; no aux archive"
    return 0
  fi

  log "packaging aux -> $out/aux.tar.zst"
  local tmp="$out/aux.tar.zst.partial"
  rm -f "$tmp"
  if ! ( tar "${TAR_META_FLAGS[@]}" -cf - -C "$AUX_STAGE" . | zstd -3 -T0 -o "$tmp" ); then
    rm -f "$tmp"
    die "aux archive failed"
  fi
  mv -f "$tmp" "$out/aux.tar.zst"
  chmod 600 "$out/aux.tar.zst" 2>/dev/null || true
}

run_archive() {
  [ "$DRY_RUN" -eq 1 ] || {
    prepare_empty_dir "$CORE_DEST" "core"
    prepare_empty_dir "$ATTACH_DEST" "attachments"
  }

  check_space

  # Package small aux files first so a gpg/config failure does not waste the
  # time needed to build the large archives.
  pack_aux "$CORE_DEST"
  archive_core "$CORE_DEST"
  archive_attachments "$ATTACH_DEST"

  if [ "$DRY_RUN" -eq 0 ]; then
    verify_archives "$CORE_DEST" core.tar.zst aux.tar.zst
    verify_archives "$ATTACH_DEST" attachments.tar.zst
    # Write the manifest only after every archive exists and verified, so a
    # manifest never advertises a backup that did not complete.
    write_manifest "$CORE_DEST/MANIFEST.txt"
  fi

  log "backup complete (archive)"
  log "  core:        $CORE_DEST"
  log "  attachments: $ATTACH_DEST"
  if [ "$DRY_RUN" -eq 0 ]; then
    du -sh "$CORE_DEST" "$ATTACH_DEST" 2>/dev/null || true
  fi
}

warn_running_backend() {
  command -v pgrep >/dev/null 2>&1 || return 0
  local procs
  procs="$(pgrep -af 'uvicorn' || true)"
  [ -n "$procs" ] || return 0
  warn "backend process detected; snapshot mode uses SQLite online backup for inbox.db and continues"
}

snapshot_age() {
  local name="$1" then secs days hours mins
  then=$(date -d "${name:0:10} ${name:11:2}:${name:13:2}" +%s 2>/dev/null) || {
    printf '?'
    return 0
  }
  secs=$(( $(date +%s) - then ))
  [ "${secs}" -ge 0 ] || secs=0
  days=$((secs / 86400))
  hours=$((secs % 86400 / 3600))
  mins=$((secs % 3600 / 60))
  if [ "${days}" -gt 0 ]; then
    printf '%dd%dh' "${days}" "${hours}"
  elif [ "${hours}" -gt 0 ]; then
    printf '%dh%dm' "${hours}" "${mins}"
  else
    printf '%dm' "${mins}"
  fi
}

# Every backup run (including skips and failures) records one line in
# <backup-root>/logs/last-check: "<YYYY-MM-DD-HHMM> <STATUS> [<detail>]".
write_last_check() {
  local dir="$1" now="$2" status="$3" detail="${4:-}" log_dir tmp
  log_dir="$dir/logs"
  mkdir -p "$log_dir" 2>/dev/null || return 0
  tmp="$log_dir/last-check.tmp"
  if [ -n "$detail" ]; then
    printf '%s %s %s\n' "$now" "$status" "$detail" > "$tmp" || return 0
  else
    printf '%s %s\n' "$now" "$status" > "$tmp" || return 0
  fi
  mv "$tmp" "$log_dir/last-check"
}

# One line per data file, relative to the data directory.  The core and
# attachment walks mirror the rsync filters exactly so the manifest, the digest
# and the snapshot tree stay comparable.
snapshot_core_listing() {
  local fmt="$1"
  local -a prune=() legacy_names=()
  if [ "$WITH_LEGACY" -eq 0 ]; then
    prune=( -o -path './inbox' -type d -prune )
    legacy_names=( ! -name 'entries.json' ! -name 'all_metadata.json' )
  fi
  ( cd "$DATA_DIR" && find . \
      \( -path './papers/*/files' -o -path './trash/*/files' \) -prune \
      "${prune[@]}" \
      -o -type f \
      ! -name '*.lock' \
      ! -name 'index.db' ! -name 'index.db-wal' ! -name 'index.db-shm' \
      ! -name 'inbox.db' ! -name 'inbox.db-wal' ! -name 'inbox.db-shm' \
      "${legacy_names[@]}" \
      -printf "$fmt" )
}

snapshot_attach_listing() {
  local fmt="$1"
  local -a roots=( papers )
  [ -d "$DATA_DIR/trash" ] && roots+=( trash )
  ( cd "$DATA_DIR" && find "${roots[@]}" -type f -path '*/files/*' -printf "$fmt" )
}

# Digest of everything a snapshot would copy, plus the project config: same
# digest as `latest` means there is nothing new to snapshot.  The tiny Electron
# ui/window state files are copied into aux/ of each new generation but do not
# trigger one on their own (their mtimes change on every window resize).
snapshot_digest() {
  {
    snapshot_core_listing '%P\t%s\t%T@\n'
    snapshot_attach_listing '%p\t%s\t%T@\n'
    ( cd "$DATA_DIR" && find . -maxdepth 1 -type f \
        \( -name 'inbox.db' -o -name 'inbox.db-wal' \) \
        -printf 'db:%f\t%s\t%T@\n' )
    if [ -e "$CONFIG_PATH" ]; then
      printf 'config:%s\t%s\t%s\n' "$CONFIG_PATH" \
        "$(stat -c '%s' "$CONFIG_PATH")" "$(stat -c '%Y' "$CONFIG_PATH")"
    fi
  } | LC_ALL=C sort | sha256sum | awk '{print $1}'
}

write_snapshot_manifest() {
  local snap="$1"
  {
    snapshot_core_listing '%P\t%s\n'
    snapshot_attach_listing '%p\t%s\n'
  } | LC_ALL=C sort > "$snap/manifest.tsv"
}

snapshot_tree_listing() {
  local snap="$1"
  {
    ( cd "$snap/core" && find . \
        \( -path './papers/*/files' -o -path './trash/*/files' \) -prune -o \
        -type f \
        ! -name '*.lock' \
        ! -name 'index.db' ! -name 'index.db-wal' ! -name 'index.db-shm' \
        ! -name 'inbox.db' ! -name 'inbox.db-wal' ! -name 'inbox.db-shm' \
        -printf '%P\t%s\n' )
    ( cd "$snap/attachments" && find . -type f -printf '%P\t%s\n' )
  } | LC_ALL=C sort
}

db_check() {
  local db="$1" mode="${2:-quick}"
  if ! command -v python3 >/dev/null 2>&1; then
    printf 'SKIPPED python3 not found\n'
    return 0
  fi
  python3 - "$db" "$mode" <<'PY'
import pathlib
import sqlite3
import sys

path = pathlib.Path(sys.argv[1])
pragma = "integrity_check" if sys.argv[2] == "full" else "quick_check"
conn = sqlite3.connect(f"file:{path}?mode=ro&immutable=1", uri=True)
try:
    rows = conn.execute(f"PRAGMA {pragma}").fetchall()
finally:
    conn.close()
problems = [row[0] for row in rows if row[0] != "ok"]
print(f"{pragma}: {len(rows)} row(s), problems={len(problems)}")
for problem in problems[:10]:
    print(f"  {problem}")
sys.exit(1 if problems else 0)
PY
}

sync_snapshot_core() {
  local snap="$1" prev="$2"
  local -a link=() legacy=()
  [ -n "$prev" ] && link=( --link-dest="$prev/core" )
  [ "$WITH_LEGACY" -eq 1 ] || legacy=( --exclude='/entries.json' --exclude='/all_metadata.json' --exclude='/inbox' )
  rsync -aHAX --no-perms --delete \
    --exclude='/papers/*/files' --exclude='/trash/*/files' \
    --exclude='/index.db' --exclude='/index.db-wal' --exclude='/index.db-shm' \
    --exclude='/inbox.db' --exclude='/inbox.db-wal' --exclude='/inbox.db-shm' \
    --exclude='*.lock' \
    "${legacy[@]}" "${link[@]}" \
    "$DATA_DIR/" "$snap/core/"
}

sync_snapshot_attachments() {
  local snap="$1" prev="$2"
  local -a link=()
  [ -n "$prev" ] && link=( --link-dest="$prev/attachments" )
  rsync -aHAX --no-perms --delete \
    --include='/papers/' --include='/papers/*/' --include='/papers/*/files/' \
    --include='/papers/*/files/***' \
    --include='/trash/' --include='/trash/*/' --include='/trash/*/files/' \
    --include='/trash/*/files/***' \
    --exclude='*' \
    "${link[@]}" \
    "$DATA_DIR/" "$snap/attachments/"
}

inbox_signature() {
  [ -f "$DATA_DIR/inbox.db" ] || return 0
  local f
  for f in inbox.db inbox.db-wal; do
    [ -f "$DATA_DIR/$f" ] && stat -c '%n %s %Y' "$DATA_DIR/$f"
  done
  return 0
}

# inbox.db cannot be copied file-wise while the app writes it; SQLite's online
# backup API produces a consistent copy.  When the database and its WAL have not
# changed since the previous generation, the old copy is hardlinked instead.
snapshot_inbox_db() {
  local snap="$1" prev="$2"
  [ -f "$DATA_DIR/inbox.db" ] || return 0
  local sig
  sig="$(inbox_signature)"
  printf '%s\n' "$sig" > "$snap/.inbox-signature"
  if [ -n "$prev" ] && [ -f "$prev/core/inbox.db" ] \
    && [ -f "$prev/.inbox-signature" ] \
    && [ "$(cat "$prev/.inbox-signature")" = "$sig" ]; then
    ln "$prev/core/inbox.db" "$snap/core/inbox.db"
    return 0
  fi
  python3 - "$DATA_DIR/inbox.db" "$snap/core/inbox.db" <<'PY'
import sqlite3
import sys

source = sqlite3.connect(sys.argv[1], timeout=30)
target = sqlite3.connect(sys.argv[2])
try:
    source.backup(target)
finally:
    target.close()
    source.close()
PY
  chmod 600 "$snap/core/inbox.db"
}

# Prints the problems it finds (caller redirects to verify.log); exit status 0
# means the snapshot is usable and `latest` may advance.
verify_snapshot() {
  local snap="$1" prev="$2" bad=0 tmp f sum_live sum_snap
  tmp="$(mktemp)"
  snapshot_tree_listing "$snap" > "$tmp"
  if ! diff -q "$snap/manifest.tsv" "$tmp" >/dev/null; then
    printf 'MANIFEST-MISMATCH\n'
    diff "$snap/manifest.tsv" "$tmp" | head -n 20 || true
    bad=$((bad + 1))
  fi
  rm -f "$tmp"

  for f in labels.json citations.json rules.json; do
    [ -f "$DATA_DIR/$f" ] || continue
    if [ ! -f "$snap/core/$f" ]; then
      printf 'KEY-FILE-MISSING %s\n' "$f"
      bad=$((bad + 1))
      continue
    fi
    sum_live="$(md5sum < "$DATA_DIR/$f" | cut -d' ' -f1)"
    sum_snap="$(md5sum < "$snap/core/$f" | cut -d' ' -f1)"
    if [ "$sum_live" != "$sum_snap" ]; then
      printf 'KEY-FILE-DIFFER %s\n' "$f"
      bad=$((bad + 1))
    fi
  done

  if [ -f "$DATA_DIR/inbox.db" ]; then
    if [ ! -f "$snap/core/inbox.db" ]; then
      printf 'MISSING inbox.db\n'
      bad=$((bad + 1))
    elif [ -z "$prev" ] || [ ! -f "$prev/core/inbox.db" ] \
      || [ "$(stat -c '%i' "$snap/core/inbox.db")" != "$(stat -c '%i' "$prev/core/inbox.db")" ]; then
      if ! db_check "$snap/core/inbox.db" quick; then
        printf 'INBOX-DB-CHECK-FAILED\n'
        bad=$((bad + 1))
      fi
    fi
  fi

  if [ "$DO_CONFIG" -eq 1 ] && [ -f "$CONFIG_PATH" ]; then
    if [ "$ENCRYPT_CONFIG" -eq 1 ]; then
      if [ ! -f "$snap/aux/config.json.gpg" ]; then
        printf 'MISSING aux/config.json.gpg\n'
        bad=$((bad + 1))
      fi
    elif [ ! -f "$snap/aux/config.json" ]; then
      printf 'MISSING aux/config.json\n'
      bad=$((bad + 1))
    fi
  fi

  [ "$bad" -eq 0 ]
}

snapshot_sync_and_verify() {
  local snap="$1" prev="$2" i
  mkdir -p "$snap/core" "$snap/attachments" "$snap/aux"
  # Two passes: the first may copy a metadata file before the file it refers to
  for i in 1 2; do
    sync_snapshot_core "$snap" "$prev"
    sync_snapshot_attachments "$snap" "$prev"
  done
  snapshot_inbox_db "$snap" "$prev"
  copy_config "$snap/aux"
  copy_electron_state "$snap/aux"
  write_snapshot_manifest "$snap"
  verify_snapshot "$snap" "$prev" > "$snap/verify.log" 2>&1
}

# Retention: newest KEEP_HOURLY generations are kept; older ones get one per
# day, per ISO week and per month.  Only generations that passed verification
# are deleted, and unverified ones are reported instead.
retain_snapshots() {
  local dir="$1"
  local sdir="$dir/snapshots"
  local all older rest keep f key seen n

  all="$(find "$sdir" -maxdepth 1 -mindepth 1 -type d -printf '%f\n' | LC_ALL=C sort)"
  if [ -z "$all" ]; then
    return 0
  fi

  keep="$(printf '%s\n' "$all" | tail -n "$KEEP_HOURLY")"
  older="$(printf '%s\n' "$all" | head -n -"$KEEP_HOURLY" || true)"
  rest="$(printf '%s\n' "$older" | tac 2>/dev/null || printf '%s\n' "$older" | LC_ALL=C sort -r)"

  keep_add() {
    if printf '%s\n' "$keep" | grep -qx "$1"; then
      return 0
    fi
    keep="${keep}
$1"
  }

  seen=""; n=0
  while IFS= read -r f; do
    if [ -z "$f" ]; then continue; fi
    if printf '%s\n' "$keep" | grep -qx "$f"; then continue; fi
    key="${f:0:10}"
    if [ "$key" = "$seen" ]; then continue; fi
    if [ "$n" -ge "$KEEP_DAILY" ]; then continue; fi
    seen="$key"; n=$((n + 1)); keep_add "$f"
  done <<< "$rest"

  seen=""; n=0
  while IFS= read -r f; do
    if [ -z "$f" ]; then continue; fi
    if printf '%s\n' "$keep" | grep -qx "$f"; then continue; fi
    key="$(date -d "${f:0:10}" +%G-%V 2>/dev/null || printf '%s' "${f:0:7}")"
    if [ "$key" = "$seen" ]; then continue; fi
    if [ "$n" -ge "$KEEP_WEEKLY" ]; then continue; fi
    seen="$key"; n=$((n + 1)); keep_add "$f"
  done <<< "$rest"

  seen=""; n=0
  while IFS= read -r f; do
    if [ -z "$f" ]; then continue; fi
    if printf '%s\n' "$keep" | grep -qx "$f"; then continue; fi
    key="${f:0:7}"
    if [ "$key" = "$seen" ]; then continue; fi
    if [ "$n" -ge "$KEEP_MONTHLY" ]; then continue; fi
    seen="$key"; n=$((n + 1)); keep_add "$f"
  done <<< "$rest"

  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if printf '%s\n' "$keep" | grep -qx "$f"; then
      continue
    fi
    if [ ! -f "$sdir/$f/.verified" ]; then
      warn "RETAIN-KEEP-UNVERIFIED $f"
      continue
    fi
    chmod -R u+w "$sdir/$f" 2>/dev/null || true
    if rm -rf "$sdir/$f"; then
      log "RETAIN-REMOVED $f"
    fi
  done <<< "$all"
}

run_snapshot() {
  local sdir="$BACKUP_ROOT/snapshots"
  local latest="$sdir/latest"

  if [ ! -d "$BACKUP_ROOT" ]; then
    log "SKIPPED-NO-DISK $BACKUP_ROOT is not mounted"
    return 0
  fi
  check_snapshot_fs "$BACKUP_ROOT"
  if [ -e "$latest" ] && [ ! -L "$latest" ]; then
    die "refusing to replace non-symlink: $latest"
  fi

  local now digest
  now="$(date +%Y-%m-%d-%H%M)"
  digest="$(snapshot_digest)"

  if [ "$DRY_RUN" -eq 1 ]; then
    log "would snapshot $DATA_DIR -> $sdir/$now (digest ${digest:0:12})"
    if [ -f "$latest/.digest" ] && [ "$(cat "$latest/.digest")" = "$digest" ]; then
      log "latest already has this digest; a real run would skip"
    fi
    return 0
  fi

  mkdir -p "$sdir" "$BACKUP_ROOT/logs"
  if [ -f "$latest/.digest" ] && [ "$(cat "$latest/.digest")" = "$digest" ]; then
    write_last_check "$BACKUP_ROOT" "$now" "SKIPPED-NO-CHANGE" "digest=${digest:0:12}"
    log "SKIPPED-NO-CHANGE digest=${digest:0:12}"
    return 0
  fi

  local snap name prev=""
  snap="$sdir/$now"
  if [ -e "$snap" ]; then
    snap="$sdir/$now-$$"
  fi
  name="$(basename "$snap")"
  if [ -d "$latest" ]; then
    prev="$latest"
  fi

  log "snapshotting -> $snap"
  if ! snapshot_sync_and_verify "$snap" "$prev"; then
    log "verify failed; retrying once"
    rm -rf "$snap/core" "$snap/attachments" "$snap/aux" \
      "$snap/manifest.tsv" "$snap/verify.log" "$snap/.digest" "$snap/.inbox-signature"
    digest="$(snapshot_digest)"
    if ! snapshot_sync_and_verify "$snap" "$prev"; then
      write_last_check "$BACKUP_ROOT" "$now" "VERIFY-FAILED" "$name"
      log "VERIFY-FAILED $snap (latest unchanged)"
      return 1
    fi
  fi
  printf '%s\n' "$digest" > "$snap/.digest"

  touch "$snap/.verified"
  chmod -R a-w "$snap" 2>/dev/null || warn "could not make $snap read-only"
  ln -sfn "$name" "$latest"
  write_last_check "$BACKUP_ROOT" "$now" "SNAPSHOT" "$name"
  {
    printf 'TARGET %s\n' "$BACKUP_ROOT"
    printf 'SNAPSHOT %s\n' "$name"
    printf 'SIZE %s\n' "$(du -sh "$sdir" 2>/dev/null | cut -f1)"
    df -h "$BACKUP_ROOT" | tail -1 | awk '{printf "DF used=%s avail=%s\n", $3, $4}'
  } | tee -a "$BACKUP_ROOT/logs/backup-$(date +%Y%m%d).log" >&2
  retain_snapshots "$BACKUP_ROOT"
  log "backup complete (snapshot) -> $snap"
}

# Monthly-strength check of the latest verified generation: manifest sizes,
# SQLite integrity_check, and md5 of a random sample of files that are still
# unchanged in the live data directory (same size and mtime).
run_deep_check() {
  local sdir="$BACKUP_ROOT/snapshots"
  local latest="$sdir/latest"
  local now snap bad=0 tmp

  now="$(date +%Y-%m-%d-%H%M)"
  if [ ! -d "$BACKUP_ROOT" ]; then
    log "SKIPPED-NO-DISK $BACKUP_ROOT is not mounted"
    return 0
  fi
  if [ ! -d "$latest" ] || [ ! -f "$latest/.verified" ]; then
    log "DEEP-CHECK-FAILED no verified snapshot under $sdir"
    return 1
  fi
  snap="$(readlink -f "$latest")"

  tmp="$(mktemp)"
  snapshot_tree_listing "$snap" > "$tmp"
  if ! diff -q "$snap/manifest.tsv" "$tmp" >/dev/null; then
    warn "MANIFEST-MISMATCH $snap"
    diff "$snap/manifest.tsv" "$tmp" | head -n 20 >&2 || true
    bad=$((bad + 1))
  fi
  rm -f "$tmp"

  if [ -f "$snap/core/inbox.db" ]; then
    if ! db_check "$snap/core/inbox.db" full >&2; then
      warn "INBOX-DB-INTEGRITY-FAILED $snap/core/inbox.db"
      bad=$((bad + 1))
    fi
  fi

  local checked=0 differed=0 skipped=0 rel live copy
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    live="$DATA_DIR/$rel"
    if [ -f "$snap/core/$rel" ]; then
      copy="$snap/core/$rel"
    elif [ -f "$snap/attachments/$rel" ]; then
      copy="$snap/attachments/$rel"
    else
      continue
    fi
    if [ ! -f "$live" ]; then
      skipped=$((skipped + 1))
      continue
    fi
    if [ "$(stat -c '%s %Y' "$live")" != "$(stat -c '%s %Y' "$copy")" ]; then
      skipped=$((skipped + 1))
      continue
    fi
    checked=$((checked + 1))
    if [ "$(md5sum < "$live" | cut -d' ' -f1)" != "$(md5sum < "$copy" | cut -d' ' -f1)" ]; then
      warn "SAMPLED-DIFFER $rel"
      differed=$((differed + 1))
    fi
  done < <(awk -F'\t' -v max="$DEEP_CHECK_MAX_BYTES" '$2 <= max { print $1 }' "$snap/manifest.tsv" |
    shuf -n "$DEEP_CHECK_SAMPLE" 2>/dev/null || true)

  local problems=$((bad + differed))
  log "DEEP-CHECK snap=$(basename "$snap") checked=$checked skipped=$skipped problems=$problems"
  {
    printf '%s DEEP-CHECK snap=%s checked=%s skipped=%s differed=%s problems=%s\n' \
      "$now" "$(basename "$snap")" "$checked" "$skipped" "$differed" "$bad"
  } >> "$BACKUP_ROOT/logs/deep-check.log" 2>/dev/null || true
  [ "$problems" -eq 0 ]
}

run_status() {
  local sdir="$BACKUP_ROOT/snapshots"
  local latest="$sdir/latest"
  local name verified digest

  printf 'target %s\n' "$BACKUP_ROOT"
  if [ ! -d "$BACKUP_ROOT" ]; then
    printf 'status SKIPPED-NO-DISK (not mounted)\n'
    return 0
  fi
  if [ -d "$latest" ]; then
    name="$(basename "$(readlink -f "$latest")")"
    verified=no
    [ -f "$latest/.verified" ] && verified=yes
    digest="-"
    [ -f "$latest/.digest" ] && digest="$(cut -c1-12 "$latest/.digest")"
    printf 'latest %s verified=%s digest=%s age=%s\n' \
      "$name" "$verified" "$digest" "$(snapshot_age "$name")"
  else
    printf 'latest -\n'
  fi
  printf 'generations %s\n' "$(find "$sdir" -maxdepth 1 -mindepth 1 -type d 2>/dev/null | wc -l)"
  if [ -f "$BACKUP_ROOT/logs/last-check" ]; then
    printf 'last-check %s\n' "$(cat "$BACKUP_ROOT/logs/last-check")"
  fi
  printf 'disk %s\n' \
    "$(df -Ph "$BACKUP_ROOT" 2>/dev/null | awk 'NR==2 {printf "%s used of %s (%s), %s free", $3, $2, $5, $4}')"
}

main() {
  parse_args "$@"
  if [ "$SNAPSHOT_ACTION" != "backup" ]; then
    MODE="snapshot"
  fi
  validate
  if [ "$MODE" = "archive" ]; then
    build_core_du_excludes
    build_tar_meta_flags
    check_app_not_running
    run_archive
    return 0
  fi
  case "$SNAPSHOT_ACTION" in
    status) run_status ;;
    deep-check) run_deep_check ;;
    *)
      warn_running_backend
      run_snapshot
      ;;
  esac
}

main "$@"
