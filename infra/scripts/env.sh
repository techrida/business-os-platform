# shellcheck shell=bash
# Source this before running Business OS commands in WSL:  source infra/scripts/env.sh
# It puts the project's Node 24 + pnpm 11 first on PATH for this shell only, so other
# projects on the same machine (for example a different Node version in ~/.local/bin) are untouched.
if [ -n "${BASH_SOURCE[0]:-}" ]; then
  _bos_repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
else
  _bos_repo_root="$PWD"
fi
if [ -x "$HOME/.local/share/fnm/fnm" ]; then
  export PATH="$HOME/.local/share/fnm:$PATH"
  _bos_fnm_env="$(fnm env --shell bash 2>/dev/null || true)"
  if [ -n "$_bos_fnm_env" ]; then
    eval "$_bos_fnm_env"
    fnm use --silent-if-unchanged 24 >/dev/null 2>&1 || true
  fi
  unset _bos_fnm_env
elif [ -x "$HOME/.local/node/bin/node" ]; then
  export PATH="$HOME/.local/node/bin:$PATH"
fi
# pnpm comes from infra/pnpm-bootstrap (lockfile install by dev-machine-setup.sh).
[ -d "$_bos_repo_root/infra/pnpm-bootstrap/node_modules/.bin" ] && export PATH="$_bos_repo_root/infra/pnpm-bootstrap/node_modules/.bin:$PATH"
[ -f "$_bos_repo_root/.dev/caddy-root.crt" ] && export NODE_EXTRA_CA_CERTS="$_bos_repo_root/.dev/caddy-root.crt"
unset _bos_repo_root
true
