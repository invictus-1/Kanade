# Builds Kanade's installers into dist-installer/:
#   Kanade Setup <version>.exe          the web installer: the app, downloads the pianos from GitHub
#   Kanade Setup <version> Offline.exe  everything in one file, no internet needed
#   v<version>/                          both under their GitHub names; the web one is signed there afterwards
#   pianos/<name>.pack (+ .json)         the piano packs, published once on the "$PianoTag" release
#
#   pwsh tools/make-installer.ps1             # build everything, then pack
#   pwsh tools/make-installer.ps1 -PackOnly   # reuse the binaries already in target/release
#   pwsh tools/make-installer.ps1 -Pianos     # rebuild the piano packs even if they exist
#
# The packs are deterministic, so rebuilding them gives the same SHA-256 as the published ones.
# If the pianos ever change, bump $PianoTag so old installers keep pointing at the old packs.
param([switch]$PackOnly, [switch]$Pianos, [string]$Repo = "invictus-1/Kanade", [string]$PianoTag = "pianos-1")
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$version = (Get-Content package.json | ConvertFrom-Json).version

if (-not $PackOnly) {
    npm run build
    if ($LASTEXITCODE) { throw "app frontend build failed" }
    npm run build:setup
    if ($LASTEXITCODE) { throw "setup frontend build failed" }
    # Published binaries mustn't carry this PC's folder names (they hold the Windows user name):
    # remap source paths and keep only the .pdb's file name. Separated by 0x1f so paths may hold spaces.
    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE ".cargo" }
    $rustupHome = if ($env:RUSTUP_HOME) { $env:RUSTUP_HOME } else { Join-Path $env:USERPROFILE ".rustup" }
    # rustc applies the last prefix that matches, so the broad one goes first.
    $env:CARGO_ENCODED_RUSTFLAGS = @(
        "--remap-path-prefix=$env:USERPROFILE=user",
        "--remap-path-prefix=$cargoHome=cargo",
        "--remap-path-prefix=$rustupHome=rustup",
        "--remap-path-prefix=$root=kanade",
        "-Clink-arg=/PDBALTPATH:%_PDB%"
    ) -join [char]0x1f
    # custom-protocol embeds the built pages instead of pointing at a dev server.
    cargo build --release -p kanade --features tauri/custom-protocol
    if ($LASTEXITCODE) { throw "app build failed" }
    cargo build --release -p kanade-setup
    if ($LASTEXITCODE) { throw "setup build failed" }
}

$rel = Join-Path $root "target\release"
$pack = Join-Path $rel "kanade-pack.exe"
$out = Join-Path $root "dist-installer"
$packs = Join-Path $out "pianos"
New-Item -ItemType Directory -Force $packs | Out-Null

$pianoSets = @(
    @{ name = "accurate-salamander"; title = "the concert grand" },
    @{ name = "salamander"; title = "the second piano" }
)
$base = "https://github.com/$Repo/releases/download/$PianoTag"
foreach ($p in $pianoSets) {
    $file = Join-Path $packs "$($p.name).pack"
    if ($Pianos -or -not (Test-Path "$file.json")) {
        & $pack piano $file $p.name $p.title $base "instruments/$($p.name)=$root\instruments\$($p.name)"
        if ($LASTEXITCODE) { throw "packing $($p.name) failed" }
    }
}

$app = @(
    "kanade.exe=$rel\kanade.exe",
    "sfizz.dll=$rel\sfizz.dll",
    "songs/Prelude in C (BWV 846).mid=$root\songs\Prelude in C (BWV 846).mid",
    "licences/sfizz.txt=$root\third_party\sfizz\LICENSE",
    "licences/README.txt=$root\tools\installer-credits.txt",
    "licences/Kanade.txt=$root\LICENSE",
    "licences/Kanade additional terms.md=$root\ADDITIONAL-TERMS.md",
    "licences/libraries.txt=$root\licenses\libraries.txt"
)
$remote = $pianoSets | ForEach-Object { "--remote"; Join-Path $packs "$($_.name).pack.json" }
$web = Join-Path $out "Kanade Setup $version.exe"
& $pack setup "$rel\kanade-setup.exe" $web $version @remote @app
if ($LASTEXITCODE) { throw "packing the web installer failed" }

$offline = Join-Path $out "Kanade Setup $version Offline.exe"
$instruments = $pianoSets | ForEach-Object { "instruments/$($_.name)=$root\instruments\$($_.name)" }
& $pack setup "$rel\kanade-setup.exe" $offline $version @app @instruments
if ($LASTEXITCODE) { throw "packing the offline installer failed" }

# Nothing published may name this PC's user folder.
# (The offline installer is these plus the piano files, which hold no paths.)
foreach ($f in @($web, "$rel\kanade-setup.exe", "$rel\kanade.exe", "$rel\sfizz.dll")) {
    $hits = [regex]::Matches([IO.File]::ReadAllText($f, [Text.Encoding]::Latin1), [regex]::Escape($env:USERPROFILE), "IgnoreCase").Count
    if ($hits) { throw "$f still contains $hits paths under $env:USERPROFILE" }
}

# What goes on GitHub, under the names GitHub would give it. The signature names its file, so it has to be
# made from the copy with that name, through Security\keys.ps1: the key has a password.
# Kanade and the Seikatsu hub only run a setup with this signature.
$rls = Join-Path $out "v$version"
New-Item -ItemType Directory -Force $rls | Out-Null
$signed = Join-Path $rls "Kanade.Setup.$version.exe"
Copy-Item $web $signed -Force
$big = Join-Path $rls "Kanade.Setup.$version.Offline.exe"
if (Test-Path $big) { Remove-Item $big }
New-Item -ItemType HardLink -Path $big -Target $offline | Out-Null
# The old signature doesn't fit any more.
if (Test-Path "$signed.sig") { Move-Item "$signed.sig" (Join-Path $rls "old.sig") -Force }

Get-ChildItem $out -Recurse -File | Where-Object { $_.Extension -in ".exe", ".pack" } |
    Select-Object @{ n = "File"; e = { $_.FullName.Substring($out.Length + 1) } }, @{ n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } }
"Now sign the web installer: put this line into Security\to-sign.txt and run Security\keys.ps1."
"seikatsu Kanade\dist-installer\v$version\$(Split-Path $signed -Leaf)"
