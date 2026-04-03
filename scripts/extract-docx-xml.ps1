param(
  [Parameter(Mandatory = $true)]
  [string]$DocxPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.IO.Compression.FileSystem
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$resolvedPath = (Resolve-Path -LiteralPath $DocxPath).Path
$zip = [System.IO.Compression.ZipFile]::OpenRead($resolvedPath)

try {
  $entry = $zip.Entries | Where-Object { $_.FullName -eq "word/document.xml" } | Select-Object -First 1
  if (-not $entry) {
    throw "word/document.xml not found in DOCX archive."
  }

  $stream = $entry.Open()
  $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)

  try {
    $reader.ReadToEnd()
  }
  finally {
    $reader.Dispose()
    $stream.Dispose()
  }
}
finally {
  $zip.Dispose()
}
