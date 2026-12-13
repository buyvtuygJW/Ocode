#!/usr/bin/env bash
# Build a Windows repro binary from the shipped patches, never from a patched
# checkout. Linux/WSL, Git, Node 24, Bun 1.4.4, curl and tar are required.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
out=$(realpath -m "${1:?usage: build-v15-recovery.sh NEW_OUTPUT_DIRECTORY}")
[[ ! -e $out ]] || { echo "Refusing to overwrite $out" >&2; exit 2; }
[[ $(bun --version) == 1.4.4 && $(node -p 'process.versions.node.split(".")[0]') == 24 ]] ||
  { echo 'Use Bun 1.4.4 and Node 24 on PATH.' >&2; exit 2; }
sha=8c74af269596e4964b8d5551388ee01917bec921
archive_sha=8b4e8bd8f3848d9f1640943c04995d0d049da9c83766c221b92ceb0279700c9e
tmp=$(mktemp -d "${TMPDIR:-/var/tmp}/v15-recovery.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
archive=${V15_SOURCE_ARCHIVE:-"$tmp/source.tgz"}
if [[ -z ${V15_SOURCE_ARCHIVE:-} ]]; then
  curl -fLsS --retry 2 "https://codeload.github.com/anomalyco/opencode/tar.gz/$sha" -o "$archive"
fi
echo "$archive_sha  $archive" | sha256sum -c -
mkdir "$tmp/src"
tar xzf "$archive" --strip-components=1 -C "$tmp/src"
cd "$tmp/src"
OPENCODE_VERSION=$(node -p 'require("./packages/cli/package.json").version')
export HUSKY=0 OPENCODE_VERSION OPENCODE_CHANNEL=latest OPENCODE_TARGET=windows-x64
export APPLIED_SCIENCE=on APPLIED_TRANSPARENCY=on APPLIED_RSI=on
unset OPENCODE_MODELS_SNAPSHOT OPENCODE_RELEASE_NOTES OPENCODE_SIGNED_HELPERS_DIR OPENCODE_PTY_BIN BUN_COMPILE_RELEASE
git init -q
git config core.autocrlf false
git add -A
node "$root/.github/scripts/check-personalize-hooks.cjs" --patches "$root/patches"
patches=(FinalPERSONALIZE FinalPersonalizeX FinalPersonalizeS FinalPersonalizeR SessionTitleNaming)
for p in "${patches[@]}"; do git apply --index --whitespace=nowarn "$root/patches/$p.patch"; done
node .personalize/repair-photon-patch.cjs --run . bun install --frozen-lockfile --os='*' --cpu=x64 --libc='*'
(cd packages/client && bun test test/personalize-failed-owner.test.ts)
(cd packages/cli && bun run script/build.ts --skip-install --skip-web-ui)
binary=packages/cli/dist/cli-windows-x64/bin/ocode.exe
test -s "$binary"
mkdir -p "$(dirname "$out")"; mkdir "$out"
cp "$binary" "$out/ocode.exe"
{
  printf 'upstream=%s\narchive=%s\nbun=%s\nnode=%s\n' "$sha" "$archive_sha" "$(bun --version)" "$(node --version)"
  for p in "${patches[@]}"; do (cd "$root/patches" && sha256sum "$p.patch"); done
  (cd "$out" && sha256sum ocode.exe)
} | tee "$out/build-receipt.txt"
