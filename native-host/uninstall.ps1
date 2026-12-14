$hostDir = Join-Path $env:LOCALAPPDATA 'X Likes Downloader Native Host'
$registryPaths = @(
  'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.xlikes.downloader',
  'HKCU:\Software\Chromium\NativeMessagingHosts\com.xlikes.downloader'
)
foreach ($registryPath in $registryPaths) {
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $registryPath
}
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $hostDir
Write-Host 'Helper nativo eliminado.'
