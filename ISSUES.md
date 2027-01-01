# Issues

Short notes for problems found outside the task at hand. Claim an entry
(`in progress — <thread/branch>`) before working on it; remove it with the fix.

## Shared Cargo build-dir collides across worktrees of this repo

`~/.cargo/config.toml` sets `build-dir = "{cargo-cache-home}/build"` for every
project. Two checkouts of this repository (e.g. the main tree and a
`git worktree` such as `../loupecam-calibration`) have identically named local
crates, and their intermediate artifacts collide: a build in one tree linked the
other tree's `loupecam-isp` (`error[E0432]: unresolved import
loupecam_isp::correction`, although the module existed in that tree).

Workaround: in any additional worktree, build with
`CARGO_BUILD_BUILD_DIR="$PWD/target/build-dir"`. A durable fix would be
`build-dir = "{cargo-cache-home}/build/{workspace-path-hash}"` in the global
config (the user's call: it reduces cross-project sharing).

## `bindings/c` needs a newer Rust than the workspace says

`rust-version` is 1.88, but with Rust 1.100 `cargo clippy --workspace` fails in `bindings/c/src/lib.rs`: `error[E0277]: expected an FnOnce() closure, found extern "C" fn() -> LoupecamStartOptions {loupecam_start_options_default}` (at `unwrap_or_else(loupecam_start_options_default)`). It builds with 1.101. Anyone building the C library from source with an older, supposedly supported toolchain hits this; CI only tests the latest stable.

## Recordings to a FAT32 USB stick end at 4 GiB

FAT32 files can't be larger than 4 GiB. By the numbers (not tried), the `detailed` preset (12 Mb/s) gets there after about 48 minutes, and the recording then stops with a "File too large" error. What was recorded is kept. It matters for long recordings, since most sticks up to 32 GB come formatted as FAT32.
