$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
function Check-Exit { if ($LASTEXITCODE -ne 0) { throw 'Speech setup command failed.' } }
if (!(Test-Path -LiteralPath '.local/speech/Scripts/python.exe')) {
    python -m venv .local/speech
    Check-Exit
}
$SpeechPython=Resolve-Path -LiteralPath '.local/speech/Scripts/python.exe'
& $SpeechPython -m pip install --only-binary=:all: -r scripts/speech-requirements.txt
Check-Exit
& $SpeechPython scripts/prepare-speech.py
Check-Exit
