param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId,
  [string]$YtDlpPath,
  [string]$FfmpegPath
)

$ErrorActionPreference = 'Stop'

function Resolve-Tool([string]$ExplicitPath, [string]$CommandName) {
  if ($ExplicitPath) { return (Resolve-Path -LiteralPath $ExplicitPath).Path }
  $command = Get-Command $CommandName -ErrorAction SilentlyContinue
  if (-not $command) { throw "No se encontró $CommandName. Indicá su ruta explícitamente." }
  return $command.Source
}

function Write-Utf8NoBom([string]$Path, [string]$Content) {
  [System.IO.File]::WriteAllText($Path, $Content, [System.Text.UTF8Encoding]::new($false))
}

$sourceYtDlp = Resolve-Tool $YtDlpPath 'yt-dlp.exe'
$sourceFfmpeg = Resolve-Tool $FfmpegPath 'ffmpeg.exe'
$hostDir = Join-Path $env:LOCALAPPDATA 'X Likes Downloader Native Host'
$toolsDir = Join-Path $hostDir 'tools'
New-Item -ItemType Directory -Force -Path $toolsDir | Out-Null

$trustedYtDlp = Join-Path $toolsDir 'yt-dlp.exe'
$trustedFfmpeg = Join-Path $toolsDir 'ffmpeg.exe'
Copy-Item -LiteralPath $sourceYtDlp -Destination $trustedYtDlp -Force
Copy-Item -LiteralPath $sourceFfmpeg -Destination $trustedFfmpeg -Force

$source = Join-Path $PSScriptRoot 'XLikesNativeHost.cs'
$exe = Join-Path $hostDir 'x-likes-native-host.exe'
Remove-Item -Force -ErrorAction SilentlyContinue $exe
Add-Type -TypeDefinition (Get-Content -Raw $source) `
  -ReferencedAssemblies 'System.Web.Extensions.dll','System.Security.dll' `
  -OutputAssembly $exe `
  -OutputType ConsoleApplication

$origin = "chrome-extension://$ExtensionId/"
$toolsConfig = @{
  allowedOrigin = $origin
  ytDlpPath = $trustedYtDlp
  ytDlpSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $trustedYtDlp).Hash.ToLowerInvariant()
  ffmpegPath = $trustedFfmpeg
  ffmpegSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $trustedFfmpeg).Hash.ToLowerInvariant()
} | ConvertTo-Json -Depth 3
Write-Utf8NoBom (Join-Path $hostDir 'tools.json') $toolsConfig

$manifestPath = Join-Path $hostDir 'com.xlikes.downloader.json'
$manifest = @{
  name = 'com.xlikes.downloader'
  description = 'Helper local para HLS de X Likes Downloader'
  path = $exe
  type = 'stdio'
  allowed_origins = @($origin)
} | ConvertTo-Json -Depth 4
Write-Utf8NoBom $manifestPath $manifest

$registryPaths = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\Chromium\NativeMessagingHosts\com.xlikes.downloader'
)
foreach ($registryPath in $registryPaths) {
  New-Item -Force -Path $registryPath | Out-Null
  Set-Item -Path $registryPath -Value $manifestPath
}

Write-Host 'Helper instalado con copias verificadas de yt-dlp y FFmpeg.'
