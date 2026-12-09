# Build native x64 Release OpenBW extractor executables (pluto_extractor.exe, rep_probe.exe) on Windows.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/micro-viz/build_extractor.ps1 [-OpenBwDir C:\path\to\openbw] [-VcVars C:\path\to\vcvars64.bat]
#
# If -OpenBwDir is omitted, clones the pinned openbw/openbw commit into extractor/build/openbw-src (gitignored).
param(
    [string]$OpenBwDir = "",
    [string]$VcVars = ""
)

$ErrorActionPreference = "Stop"
$extDir = Join-Path $PSScriptRoot "extractor"
$buildDir = Join-Path $extDir "build"
$openBwCommit = "4b046d5f65302b10cb0a745f0fecd37ec85b20a8"

New-Item -ItemType Directory -Force $buildDir | Out-Null

if (-not $OpenBwDir) {
    $OpenBwDir = Join-Path $buildDir "openbw-src"
    if (-not (Test-Path (Join-Path $OpenBwDir "replay.h"))) {
        Write-Host "Cloning openbw/openbw ($openBwCommit) into $OpenBwDir..."
        if (Test-Path $OpenBwDir) { Remove-Item -Recurse -Force $OpenBwDir }
        git clone --filter=blob:none --no-checkout https://github.com/openbw/openbw.git $OpenBwDir
        if ($LASTEXITCODE -ne 0) { throw "git clone openbw failed" }
        git -C $OpenBwDir checkout $openBwCommit
        if ($LASTEXITCODE -ne 0) { throw "git checkout openbw failed" }
    }
}

if (-not (Test-Path (Join-Path $OpenBwDir "replay.h"))) {
    throw "replay.h not found in $OpenBwDir"
}

if (-not $VcVars) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path $vswhere) {
        $installPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if ($installPath) {
            $candidate = Join-Path $installPath "VC\Auxiliary\Build\vcvars64.bat"
            if (Test-Path $candidate) { $VcVars = $candidate }
        }
    }
}

if (-not $VcVars -or -not (Test-Path $VcVars)) {
    throw "vcvars64.bat not found. Pass -VcVars <path-to-vcvars64.bat> (requires MSVC x64 Build Tools)."
}

foreach ($name in @("rep_probe", "pluto_extractor")) {
    $src = Join-Path $extDir "$name.cpp"
    $exe = Join-Path $buildDir "$name.exe"
    $obj = Join-Path $buildDir "$name.obj"
    Write-Host "Building $name.exe..."
    cmd /c "`"$VcVars`" >nul && cl /nologo /O2 /EHsc /std:c++17 /bigobj /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /I`"$OpenBwDir`" `"$src`" /Fe:`"$exe`" /Fo:`"$obj`""
    if ($LASTEXITCODE -ne 0) { throw "Failed to compile $name.cpp" }
}

Write-Host "Build succeeded: $buildDir"
