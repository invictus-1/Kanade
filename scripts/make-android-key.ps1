# SPDX-License-Identifier: GPL-3.0-only


# Makes Kanade's Android release key, once:
#   pwsh -File scripts\make-android-key.ps1
# It writes %USERPROFILE%\.kanade-release\android-release.jks and a random password in android-release.pass beside
# it (the phone build reads both; see src-tauri\gen\android\app\build.gradle.kts). The password is never shown.
# Keep a copy of both files somewhere safe: every phone update must be signed with this same key, and without it
# Kanade on a phone can only be replaced by uninstalling it, which loses its songs and progress.
# For Claude: the owner runs this in their own terminal. Never run it for them and never open what it makes.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE '.kanade-release'
$jks = Join-Path $dir 'android-release.jks'
$pass = Join-Path $dir 'android-release.pass'
if ((Test-Path $jks) -or (Test-Path $pass)) { throw "Kanade already has a key in $dir. Nothing was changed." }
$jdk = Get-ChildItem 'C:\Program Files\Eclipse Adoptium' -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Select-Object -First 1
$keytool = if ($jdk) { Join-Path $jdk.FullName 'bin\keytool.exe' } else { 'C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe' }
if (-not (Test-Path $keytool)) { throw "keytool wasn't found (it comes with the JDK or Android Studio)." }

New-Item -ItemType Directory -Force $dir | Out-Null
$letters = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
$password = -join ([Security.Cryptography.RandomNumberGenerator]::GetBytes(32) | ForEach-Object { $letters[$_ % $letters.Length] })
[IO.File]::WriteAllText($pass, $password)
$password = $null
& $keytool -genkeypair -keystore $jks -storetype PKCS12 -alias kanade -keyalg RSA -keysize 4096 -validity 36500 `
    -dname 'CN=Kanade, O=invictus-1' -storepass:file $pass -keypass:file $pass | Out-Null
if ($LASTEXITCODE -ne 0) { Remove-Item $pass -Force; throw 'keytool failed. Nothing was kept.' }
# Only this account may read them. By its SID: a PC and an account with the same name would mix them up.
$me = '*' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
foreach ($f in $jks, $pass) { icacls $f /inheritance:r /grant:r "${me}:(R,W)" | Out-Null }
''
'Kanade has its Android key:'
"  $jks"
"  $pass"
'Copy both files somewhere safe (a USB stick, for example). Phone updates need this same key forever.'
