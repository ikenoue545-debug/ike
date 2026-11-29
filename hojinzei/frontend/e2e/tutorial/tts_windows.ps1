# Windows の日本語音声（Microsoft Haruka / Ayumi / Ichiro など、この PC に入っているもの）で、narration.json の各場面を wav にする。
# 外部のサーバーは使わない（Windows に入っている音声合成だけ）。
#   powershell -ExecutionPolicy Bypass -File tts_windows.ps1 -Out audio
param([string]$Out = "audio", [int]$Rate = 0)
Add-Type -AssemblyName System.Speech
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$items = Get-Content -Raw -Encoding UTF8 (Join-Path $here "narration.json") | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$ja = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq "ja-JP" } | Select-Object -First 1
if (-not $ja) { throw "日本語の音声が見つかりません（設定 → 時刻と言語 → 音声認識 で日本語の音声を追加）" }
$s.SelectVoice($ja.VoiceInfo.Name)
$s.Rate = $Rate
$dur = @{}
foreach ($it in $items) {
  $wav = Join-Path (Resolve-Path $Out) ($it.id + ".wav")
  $s.SetOutputToWaveFile($wav)
  $s.Speak($it.text)
  $s.SetOutputToNull()
  $bytes = (Get-Item $wav).Length
  $r = New-Object System.IO.BinaryReader([System.IO.File]::OpenRead($wav))
  $r.BaseStream.Seek(28, 0) | Out-Null; $byteRate = $r.ReadInt32(); $r.Close()
  $dur[$it.id] = [math]::Round(($bytes - 44) / $byteRate, 2)
  Write-Host ("{0}  {1}s" -f $it.id, $dur[$it.id])
}
$dur | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $Out "durations.json")
Write-Host "声：" $ja.VoiceInfo.Name
