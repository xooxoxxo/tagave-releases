# tagave CLI

Play music from your tagave server in a terminal.

## Install

```sh
curl -fsSL https://tagave.app/player.sh | sh
```

Or use Homebrew:

```sh
brew install xooxoxxo/tap/tagave
```

If `command -v tagave` does not show the script install you want, run `export PATH="$HOME/.local/bin:$PATH"`. Add that line to `~/.zshrc` for zsh or `~/.bashrc` for bash to keep it. The installer leaves shell profiles alone.

## Update an existing player

Use the same method you used to install tagave. For a script install, run the current site command again. It replaces only `~/.local/bin/tagave`. Saved 0.1.0 and 0.2.0 scripts point to older downloads and may return 404. Remove old installer options from scripts. Use no arguments to install or `--help` for help.

For Homebrew, run `brew update && brew upgrade xooxoxxo/tap/tagave`. Keep the same tap. After updating, check `tagave --version`, run `tagave quit` and reopen `tagave`. Your sign-in and settings stay in place.

## Requirements

macOS: 14.2 or later.

Linux: glibc 2.35 or later (Debian 12, Ubuntu 22.04) and ALSA's `libasound.so.2`:

| System | Package |
|---|---|
| Debian 13, Ubuntu 24.04 and later | `libasound2t64` |
| Debian 12, Ubuntu 22.04, openSUSE | `libasound2` |
| Fedora, Arch | `alsa-lib` |

Homebrew installs `alsa-lib` itself.

For the command reference, queue controls, device handoff and troubleshooting, see the [terminal player guide](https://tagave.app/docs/terminal-player/).

## Sign in

```sh
tagave login https://music.example.com
```

The CLI stores your sign-in in the system keychain when available. Over SSH it can use a private credentials file. If a running player already uses that file, signing in again updates it.

## Play

```sh
tagave play album "kind of blue"
tagave pause
tagave next
tagave now
tagave
```

`tagave` with no arguments opens the now-playing screen.

One player runs per person per machine. Cloned virtual machines that share a machine ID (`/etc/machine-id`) and a home folder count as one machine.

Known limit: when the network stays away for more than 5 seconds after the computer wakes, and another device plays, `tagave play` can go quiet again. `tagave here` moves the music to this computer.

## Build from source

Needs Rust (rustup installs the release named in `rust-toolchain.toml`), CMake, and on Linux pkg-config, Clang, libclang and the ALSA headers (`libasound2-dev`).

```sh
cd cli
cargo build --release
```
