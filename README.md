# MemoMind

MemoMind is a private adviser workspace for recording meetings, reviewing transcripts, and saving versioned notes. It runs on Node.js 24 and SQLite, with local workers for speech and AI review.

## Run locally

```powershell
npm start
```

Open [MemoMind](http://localhost:3000). Create a local account to try the included sample meeting. To use a different port, run `npm start -- 3001`.

For first-time speech setup, install 64-bit Python and run `powershell -File scripts/setup-speech.ps1`. See the [local build guide](docs/BUILD.md) for speech, Agentic Review, storage, and hosting details.

## Test

```powershell
npm test
& .\.local\speech\Scripts\python.exe -B -m unittest discover -s tests -p "test_*.py"
```

The app stores its database, recordings, voice profiles, and key in the ignored `.local/` directory. The planning PDFs describe the broader design.
