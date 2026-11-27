# Creates a self-signed Windows Code Signing Certificate (.pfx) for local testing.
# For public SmartScreen-free releases, obtain an OV/EV Code Signing Certificate or Azure Trusted Signing.
param(
  [string]$OutPfx = "dist-release\veilbrowser-dev.pfx",
  [string]$Password = "VeilBrowserDev123!"
)

$cert = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject "CN=VeilBrowser" `
  -CertStoreLocation "Cert:\CurrentUser\My" `
  -NotAfter (Get-Date).AddYears(2)

$secPwd = ConvertTo-SecureString -String $Password -Force -AsPlainText
$dir = Split-Path -Parent $OutPfx
if ($dir -and !(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
Export-PfxCertificate -Cert $cert -FilePath $OutPfx -Password $secPwd | Out-Null

Write-Host "Created self-signed cert: $OutPfx"
Write-Host "To sign build in PowerShell:"
Write-Host "`$env:CSC_LINK = '$((Resolve-Path $OutPfx).Path)'"
Write-Host "`$env:CSC_KEY_PASSWORD = '$Password'"
Write-Host "npm run pack"
