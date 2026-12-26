# Rebuild tagave

Download the matching release asset named "tagave-source.tar.gz". It includes the locked dependencies, tests, fixtures, licence, release scripts and workflows. BUILD.txt lists the version, commit and input files.

Install the Rust toolchain named in cli/rust-toolchain.toml, a C/C++ toolchain, CMake and pkg-config. On Linux include ALSA development headers, Clang and libclang. From the extracted tagave directory you can build and test offline.

    cd cli
    cargo build --frozen -p tagave
    cargo test --frozen --workspace
    target/debug/tagave --version

To package a modified build, regenerate notices with scripts/cli/licenses.sh, then run "dist build --artifacts=local" from cli. See scripts/cli/get-tool.sh for tool versions and the release workflow for platform commands. Choose your own download location in distribution.mjs. Official signatures and notarization require the publisher.
