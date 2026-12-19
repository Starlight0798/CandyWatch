#!/bin/sh
# First install only. Never rotate a key on upgrade.
set -euC
cd "$(dirname "$0")"
if [ "$#" -ne 0 ]; then
  echo 'Usage: sh init.sh' >&2
  exit 2
fi
if [ -e .env ] || [ -L .env ] || [ "${CANDY_KEY+x}" ] || [ "${CANDY_PASSWORD+x}" ]; then
  echo 'Existing settings detected. Refusing to replace .env or mix in shell credentials.' >&2
  exit 1
fi
umask 077
key=$(openssl rand -hex 32)
password=$(openssl rand -hex 18)
[ "${#key}" = 64 ] && [ "${#password}" = 36 ] || {
  echo 'Unexpected OpenSSL output. No files created.' >&2
  exit 1
}
printf 'CANDY_KEY=%s\nCANDY_PASSWORD=%s\n' "$key" "$password" > .env
echo 'Created .env. Keep an offline copy of CANDY_KEY. Sign in with CANDY_PASSWORD from this file.'
