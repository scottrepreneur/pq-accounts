# Template for environment.sh (gitignored). Copy it, then adapt the sources to
# your secret manager. Scripts only read the variables it exports.
#   cp environment.example.sh environment.sh && source ./environment.sh
_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"

set -a
[[ -f "${_root}/.env" ]] && source "${_root}/.env"
set +a

# Resolve anything not already set. Example with Bitwarden (needs BW_SESSION):
# if [[ -z "${SEED_KERNEL_SOURCE_RPC:-}" ]]; then
#   SEED_KERNEL_SOURCE_RPC="$(bw get item <ITEM_ID> | jq -r '.fields[] | select(.name=="base") | .value')"
# fi

export SEED_KERNEL_SOURCE_RPC
unset _root
