# shellcheck shell=sh
# Appended to download.sh with the release-specific pins by distribution.mjs.
install_player() {
    case "$#:${1:-}" in
        0:) ;;
        1:--help|1:-h) echo 'Usage: sh tagave-installer.sh [--help]'; return ;;
        *) fail "Unknown option. Use --help." ;;
    esac
    case "$(uname -m)" in
        arm64|aarch64) arch=aarch64 ;;
        x86_64) arch=x86_64 ;;
        *) fail "Unsupported architecture" ;;
    esac
    case "$(uname -s)" in
        Darwin)
            # A translated terminal reports x86_64 on Apple silicon.
            if [ "$(PATH="$PATH:/usr/sbin" sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ] ||
               [ "$(PATH="$PATH:/usr/sbin" sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
                arch=aarch64
            fi
            target=$arch-apple-darwin
            sw_vers -productVersion | awk -F. 'NR==1 && ($1>14 || ($1==14 && $2>=2)) {ok=1} END {exit !ok}' ||
                fail "macOS 14.2 or newer required" ;;
        Linux)
            target=$arch-unknown-linux-gnu
            getconf GNU_LIBC_VERSION | awk -F'[ .]' '$1=="glibc" && ($2>2 || ($2==2 && $3>=35)) {ok=1} END {exit !ok}' ||
                fail "Linux requires glibc 2.35 or newer"
            if libraries=$(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p 2>/dev/null); then
                case "$libraries" in
                    *libasound.so.2*) ;;
                    *) fail "Missing libasound.so.2. Install libasound2t64 on Debian 13 or Ubuntu 24.04 and later, libasound2 on Debian 12, Ubuntu 22.04 or openSUSE, or alsa-lib on Fedora or Arch." ;;
                esac
            fi ;;
        *) fail "Unsupported operating system" ;;
    esac
    case "$target" in
        # RELEASE_PINS
        *) fail "No build for $target" ;;
    esac
    case "${HOME:-}" in /*) ;; *) fail "Set HOME to an absolute path" ;; esac
    bin=$HOME/.local/bin
    mkdir -p "$bin"
    [ ! -L "$bin/tagave" ] && [ ! -d "$bin/tagave" ] || fail "Refusing to replace a link or directory"
    stage "$bin"
    # shellcheck disable=SC2154 # set by stage and the generated release prefix
    download "$dir/base.tar.xz" "$base_url/tagave-$target.tar.xz" "$1" "$2"
    /usr/bin/tar -xOJf "$dir/base.tar.xz" "tagave-$target/tagave" > "$dir/tagave"
    check_file "$dir/tagave" "$3" "$4"
    chmod 755 "$dir/tagave"
    if [ "$target" = "$arch-apple-darwin" ]; then
        /usr/bin/codesign --verify --strict -R='anchor apple generic and identifier "dev.tagave.cli"' "$dir/tagave"
    fi
    mv -f "$dir/tagave" "$bin/tagave"
    echo "Installed $bin/tagave"
    if [ "$(command -v tagave || true)" != "$bin/tagave" ]; then
        echo 'To use this copy now, run the line below. Also add it to ~/.zshrc for zsh or ~/.bashrc for bash.'
        # shellcheck disable=SC2016 # Show a literal command for the next shell.
        echo 'export PATH="$HOME/.local/bin:$PATH"'
    fi
}
install_player "$@"
