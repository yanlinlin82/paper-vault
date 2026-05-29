#!/bin/bash

PAPER_VAULT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

_paper_vault_run() {
    (
        cd "$PAPER_VAULT_DIR" || exit 1
        uv run paper-vault "$@"
    )
}

_paper_vault_complete_keys() {
    local current keys

    current="${COMP_WORDS[COMP_CWORD]}"
    keys="$(_paper_vault_run keys "$current" 2>/dev/null)"
    COMPREPLY=( $(compgen -W "$keys" -- "$current") )
}

paper-vault() {
    _paper_vault_run "$@"
}

paper-init() {
    _paper_vault_run init "$@"
}

paper-add() {
    _paper_vault_run add "$@"
}

paper-list() {
    _paper_vault_run list "$@"
}

paper-show() {
    _paper_vault_run show "$@"
}

paper-search() {
    _paper_vault_run search "$@"
}

paper-attach() {
    _paper_vault_run attach "$@"
}

paper-import() {
    _paper_vault_run import-bib "$@"
}

paper-export() {
    _paper_vault_run export-bib "$@"
}

paper-server() {
    _paper_vault_run server "$@"
}

complete -F _paper_vault_complete_keys paper-show
complete -F _paper_vault_complete_keys paper-attach
