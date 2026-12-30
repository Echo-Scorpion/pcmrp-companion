# Run in Windows PowerShell. This writes only speech from a fixed test script.
# It does not use an audio input, speaker, production profile or outside service.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$output = [System.IO.MemoryStream]::new()
try {
    $english = @($voice.GetInstalledVoices() | Where-Object {
        $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'en-US'
    })
    if (-not $english.Count) { throw 'This fixture needs an English Windows voice.' }
    $voice.SelectVoice($english[0].VoiceInfo.Name)
    $voice.Rate = -2
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
        16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $voice.SetOutputToAudioStream($output, $format)
    foreach ($phrase in @(
        'Open the blue folder.',
        'Select the assembly drawing.',
        'Count the twelve washers on the table.',
        'Close the drawing and return to the list.'
    )) {
        $voice.Speak($phrase)
        $silence = [byte[]]::new(24000)
        $output.Write($silence, 0, $silence.Length)
    }
    $voice.SetOutputToNull()
    $bytes = $output.ToArray()
    if ($bytes.Length -lt 16000 -or $bytes.Length -gt 800000 -or ($bytes.Length % 2)) {
        throw 'Generated speech must fit the short PCM16 rehearsal.'
    }
    $path = Join-Path ([IO.Path]::GetTempPath()) ('companion-speech-' + [guid]::NewGuid().ToString('N') + '.pcm')
    $stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
    Write-Output $path
} finally {
    $voice.Dispose()
    $output.Dispose()
}
