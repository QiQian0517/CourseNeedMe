param([string]$SpecFile, [string]$OutDir, [string]$Ffmpeg)
# Generate speech samples with the built-in Windows speech synthesizer, then resample each to 16 kHz mono.
# The spec file is a JSON list: [{ file, culture, text }]. ASCII-only on purpose: Windows PowerShell
# reads scripts without a BOM as the system code page, so the Chinese text is passed through the spec file.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$items = Get-Content -Raw -Encoding UTF8 $SpecFile | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$missing = @()
foreach ($culture in ($items | Select-Object -ExpandProperty culture -Unique)) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $found = $false
  foreach ($voice in $synth.GetInstalledVoices()) { if ($voice.VoiceInfo.Culture.Name -eq $culture) { $found = $true } }
  $synth.Dispose()
  if (-not $found) { $missing += $culture }
}
if ($missing.Count -gt 0) {
  @{ missing = $missing } | ConvertTo-Json -Compress
  exit 3
}

foreach ($item in $items) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $voiceName = $null
  foreach ($voice in $synth.GetInstalledVoices()) {
    if ($voice.VoiceInfo.Culture.Name -eq $item.culture) { $voiceName = $voice.VoiceInfo.Name; break }
  }
  $synth.SelectVoice($voiceName)
  $synth.Rate = -1
  $raw = Join-Path $OutDir ($item.file + '.source.wav')
  $out = Join-Path $OutDir $item.file
  $synth.SetOutputToWaveFile($raw)
  $synth.Speak($item.text)
  $synth.SetOutputToNull()
  $synth.Dispose()
  & $Ffmpeg -hide_banner -loglevel error -y -i $raw -ar 16000 -ac 1 -sample_fmt s16 -f wav $out
  Remove-Item $raw
  '{0} {1}' -f $item.file, (Get-Item $out).Length
}
