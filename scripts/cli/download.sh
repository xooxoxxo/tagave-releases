#!/bin/sh
set -eu
umask 077
export LC_ALL=C
unset TAR_OPTIONS XZ_DEFAULTS XZ_OPT
fail() { echo "tagave: $*" >&2; exit 1; }

check_file() {
    [ "$(wc -c < "$1")" -eq "$2" ] || fail "Incorrect size for $1"
    if command -v sha256sum >/dev/null 2>&1; then
        sum=$(sha256sum < "$1") || fail "SHA-256 failed"
    elif command -v shasum >/dev/null 2>&1; then
        sum=$(shasum -a 256 < "$1") || fail "SHA-256 failed"
    else
        fail "Install sha256sum or shasum first"
    fi
    [ "${sum%% *}" = "$3" ] || fail "Incorrect SHA-256 for $1"
}

download() {
    # Ignore curlrc, including credentials, proxies and insecure overrides there.
    curl -q --proto '=https' --proto-redir '=https' --max-redirs 3 \
        --connect-timeout 10 --max-time 1800 --speed-limit 1024 --speed-time 90 --max-filesize "$3" \
        -fsSL --retry 2 -o "$1" "$2" || fail "Download failed. Your installation is unchanged."
    check_file "$1" "$3" "$4"
}

stage() {
    dir=$(mktemp -d "$1/.tagave.XXXXXXXX") || fail "Cannot create staging directory"
    trap 'rm -rf "$dir"' EXIT
    trap 'exit 1' HUP INT TERM
}
