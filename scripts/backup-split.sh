#!/usr/bin/env bash
#
# Split backup for Paper Vault.
#
# The data directory is intentionally backed up in two independent parts:
#
#   core        metadata, labels, citation graph, inbox.db, trash metadata
#   attachments papers/*/files and trash/*/files (the large PDFs)
#
# Modes:
#   archive   One-off timestamped .tar.zst archives with a manifest and checksums.
#   snapshot  Recurring rsync hardlink snapshots (space efficient).
#
# Usage:
#   scripts/backup-split.sh [options]
#
# Run with --help for all options.
#
# The script refuses to run while a uvicorn backend process is alive unless
# --allow-running is given.  index.db* is excluded by default because it is a
# rebuildable cache.

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname -- "$SCRIPT_DIR")"
TS="$(date +%Y%m%d-%H%M%S)"

MODE="archive"
DATA_DIR="${PAPER_VAULT_DATA_DIR:-$HOME/.local/share/paper-vault}"
BACKUP_ROOT="${PAPER_VAULT_BACKUP_ROOT:-/mnt/d/Backup/paper-vault}"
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

Modes:
  --mode archive          Timestamped core + attachment .tar.zst archives (default).
                          POSIX mode/owner/mtime and, when available, xattrs/ACLs
                          are stored in the tar headers, so metadata survives on
                          NTFS/exFAT/CIFS destinations.
  --mode snapshot         rsync hardlink snapshots (recurring, space efficient).
                          Requires a POSIX filesystem; not suitable for NTFS/
                          exFAT/CIFS, where rsync cannot preserve POSIX attributes.

Paths:
  --backup-root DIR       Root for the default destinations.
                          Default: $PAPER_VAULT_BACKUP_ROOT or /mnt/d/Backup/paper-vault
  --data-dir DIR          Data directory. Default: $PAPER_VAULT_DATA_DIR or
                          ~/.local/share/paper-vault
  --core-dest DIR         archive: exact output dir. snapshot: root for core snapshots.
                          Default archive: <backup-root>/archive/<timestamp>/core
                          Default snapshot: <backup-root>/snapshot/core
  --attach-dest DIR       archive: exact output dir. snapshot: root for attachment snapshots.
                          Default archive: <backup-root>/archive/<timestamp>/attachments
                          Default snapshot: <backup-root>/snapshot/attachments

Content:
  --no-legacy             Exclude entries.json, all_metadata.json and inbox/
                          (already migrated to inbox.db; useful to save space)
  --with-index            Include index.db* (excluded by default; rebuildable cache)

Config and Electron state (archive mode: packaged into aux.tar.zst;
snapshot mode: written to aux-<timestamp>/):
  --config PATH           Config file. Default: <project>/config.json
  --no-config             Do not copy config.json
  --encrypt-config        Encrypt config.json with gpg symmetric encryption
  --no-electron           Do not copy Electron ui/window state
  --with-cookies          Include Electron Cookies and Local Storage (sensitive)

Safety:
  --allow-running         Continue even if a uvicorn backend process is running.
                          inbox.db may be inconsistent; quitting the app is preferred.
  --force                 Continue when the free-space estimate is insufficient
  --dry-run               Print actions without writing anything
  --no-verify             Skip zstd integrity test and sha256 checksums
  -h, --help              Show this help

Examples:
  # Default layout under /mnt/d/Backup/paper-vault (archive mode, no password)
  scripts/backup-split.sh

  # Custom backup root
  scripts/backup-split.sh --backup-root /mnt/e/paper-vault

  # One-time split backup to two separate disks
  scripts/backup-split.sh \
    --core-dest /data/backup/paper-vault-core-2026-11-01 \
    --attach-dest /mnt/usb/paper-vault-attachments-2026-11-01

  # Recurring hardlink snapshot (unchanged files share inodes)
  scripts/backup-split.sh --mode snapshot \
    --core-dest /data/backup/paper-vault-snapshots/core \
    --attach-dest /mnt/usb/paper-vault-snapshots/attachments

Restore (archive mode):
  zstd -dc <core-dest>/core.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
  zstd -dc <attach-dest>/attachments.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
  zstd -dc <core-dest>/aux.tar.zst | tar --xattrs --acls -xf - -C <restore-dir>
    # aux.tar.zst is optional (config/Electron state); omit --xattrs/--acls if
    # the extracting tar does not support them.
  index.db is rebuilt on the next start.

Restore (snapshot mode):
  rsync -aH <core-root>/<timestamp>/ <restore-dir>/
  rsync -aH <attach-root>/<timestamp>/ <restore-dir>/

Notes:
  - Stop Paper Vault before running.  --allow-running only bypasses the check.
  - Legacy files are useful for a full pre-change snapshot; use --no-legacy for
    the smaller operational backup.
  - On NTFS/exFAT/CIFS use --mode archive.  The tar archives keep the POSIX
    metadata; the destination filesystem does not need to support chmod/symlinks.
  - snapshot mode leaves a file tree; use archive mode for self-contained
    packages or a non-POSIX destination.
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
  [ -n "${HOME:-}" ] || die "HOME is not set"
  [ -d "$DATA_DIR" ] || die "data directory not found: $DATA_DIR"
  [ -d "$DATA_DIR/papers" ] || die "not a Paper Vault data directory (missing papers/): $DATA_DIR"

  DATA_DIR="$(cd -- "$DATA_DIR" && pwd -P)"
  CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"

  if [ -z "$CORE_DEST" ]; then
    if [ "$MODE" = "archive" ]; then
      CORE_DEST="$BACKUP_ROOT/archive/$TS/core"
    else
      CORE_DEST="$BACKUP_ROOT/snapshot/core"
    fi
  fi
  if [ -z "$ATTACH_DEST" ]; then
    if [ "$MODE" = "archive" ]; then
      ATTACH_DEST="$BACKUP_ROOT/archive/$TS/attachments"
    else
      ATTACH_DEST="$BACKUP_ROOT/snapshot/attachments"
    fi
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
  if [ "$WITH_LEGACY" -eq 0 ]; then
    log "excluding legacy entries.json, all_metadata.json and inbox/"
  fi

  need_cmd find
  need_cmd du
  need_cmd df
  need_cmd stat
  need_cmd awk
  if [ "$MODE" = "archive" ] || [ "$DO_ELECTRON" -eq 1 ]; then
    need_cmd tar
  fi
  if [ "$MODE" = "archive" ]; then
    need_cmd zstd
  fi
  if [ "$MODE" = "snapshot" ]; then
    need_cmd rsync
  fi
  if [ "$VERIFY" -eq 1 ] && [ "$MODE" = "archive" ]; then
    need_cmd zstd
    need_cmd sha256sum
  fi
  if [ "$DO_CONFIG" -eq 1 ] && [ "$ENCRYPT_CONFIG" -eq 1 ]; then
    [ "$DRY_RUN" -eq 1 ] || need_cmd gpg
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

run_snapshot() {
  check_snapshot_fs "$CORE_DEST"
  check_snapshot_fs "$ATTACH_DEST"

  SNAP_CORE="$CORE_DEST/$TS"
  SNAP_ATTACH="$ATTACH_DEST/$TS"
  AUX_CORE="$CORE_DEST/aux-$TS"

  if [ "$DRY_RUN" -eq 0 ]; then
    mkdir -p "$CORE_DEST" "$ATTACH_DEST"
  fi

  if [ -e "$SNAP_CORE" ] || [ -e "$SNAP_ATTACH" ] || [ -e "$AUX_CORE" ]; then
    TS="$TS-$$"
    SNAP_CORE="$CORE_DEST/$TS"
    SNAP_ATTACH="$ATTACH_DEST/$TS"
    AUX_CORE="$CORE_DEST/aux-$TS"
  fi

  if [ -e "$CORE_DEST/latest" ] && [ ! -L "$CORE_DEST/latest" ]; then
    die "refusing to replace non-symlink: $CORE_DEST/latest"
  fi
  if [ -e "$ATTACH_DEST/latest" ] && [ ! -L "$ATTACH_DEST/latest" ]; then
    die "refusing to replace non-symlink: $ATTACH_DEST/latest"
  fi

  # Hardlink snapshots only need the full size on the first run.  If either
  # side is new, check the full estimate for both (conservative).  ``latest``
  # is normally a symlink, but NTFS may not support symlinks; fall back to a
  # latest.txt pointer.
  local core_latest="" attach_latest="" candidate
  if [ -L "$CORE_DEST/latest" ] && [ -d "$CORE_DEST/latest" ]; then
    core_latest="$CORE_DEST/latest"
  elif [ -f "$CORE_DEST/latest.txt" ]; then
    candidate="$(head -n 1 "$CORE_DEST/latest.txt")"
    if [ -n "$candidate" ] && [ -d "$candidate" ]; then
      core_latest="$candidate"
    fi
  fi
  if [ -L "$ATTACH_DEST/latest" ] && [ -d "$ATTACH_DEST/latest" ]; then
    attach_latest="$ATTACH_DEST/latest"
  elif [ -f "$ATTACH_DEST/latest.txt" ]; then
    candidate="$(head -n 1 "$ATTACH_DEST/latest.txt")"
    if [ -n "$candidate" ] && [ -d "$candidate" ]; then
      attach_latest="$candidate"
    fi
  fi

  if [ -z "$core_latest" ] || [ -z "$attach_latest" ]; then
    check_space
  else
    log "existing snapshots found; hardlinks should keep this run small"
  fi

  local core_link=() attach_link=()
  if [ -n "$core_latest" ]; then
    core_link=( --link-dest="$core_latest" )
  fi
  if [ -n "$attach_latest" ]; then
    attach_link=( --link-dest="$attach_latest" )
  fi

  local core_excludes=( --exclude='papers/*/files/*' --exclude='trash/*/files/*' )
  if [ "$WITH_INDEX" -eq 0 ]; then
    core_excludes+=( --exclude='index.db' --exclude='index.db-wal' --exclude='index.db-shm' )
  fi
  if [ "$WITH_LEGACY" -eq 0 ]; then
    core_excludes+=( --exclude='entries.json' --exclude='all_metadata.json' --exclude='inbox' )
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "would snapshot core -> $SNAP_CORE"
    log "would snapshot attachments -> $SNAP_ATTACH"
    log "would write aux files -> $AUX_CORE"
    return 0
  fi

  mkdir -p "$SNAP_CORE" "$SNAP_ATTACH" "$AUX_CORE"

  log "snapshotting core -> $SNAP_CORE"
  rsync -aHAX --delete "${core_link[@]}" "${core_excludes[@]}" "$DATA_DIR/" "$SNAP_CORE/"

  log "snapshotting attachments -> $SNAP_ATTACH"
  rsync -aHAX --delete "${attach_link[@]}" \
    --include='*/' --include='**/files/***' --exclude='*' \
    "$DATA_DIR/" "$SNAP_ATTACH/"

  copy_config "$AUX_CORE"
  copy_electron_state "$AUX_CORE"
  write_manifest "$AUX_CORE/MANIFEST.txt"

  if ! ln -sfn "$SNAP_CORE" "$CORE_DEST/latest" 2>/dev/null; then
    warn "symlink not supported at $CORE_DEST; writing latest.txt"
    printf '%s\n' "$SNAP_CORE" > "$CORE_DEST/latest.txt"
  else
    rm -f "$CORE_DEST/latest.txt"
  fi
  if ! ln -sfn "$SNAP_ATTACH" "$ATTACH_DEST/latest" 2>/dev/null; then
    warn "symlink not supported at $ATTACH_DEST; writing latest.txt"
    printf '%s\n' "$SNAP_ATTACH" > "$ATTACH_DEST/latest.txt"
  else
    rm -f "$ATTACH_DEST/latest.txt"
  fi

  log "backup complete (snapshot)"
  log "  core:        $SNAP_CORE (latest: $CORE_DEST/latest or latest.txt)"
  log "  attachments: $SNAP_ATTACH (latest: $ATTACH_DEST/latest or latest.txt)"
  log "  aux:         $AUX_CORE"
}

main() {
  parse_args "$@"
  validate
  build_core_du_excludes
  if [ "$MODE" = "archive" ]; then
    build_tar_meta_flags
  fi
  check_app_not_running

  case "$MODE" in
    archive) run_archive ;;
    snapshot) run_snapshot ;;
  esac
}

main "$@"
