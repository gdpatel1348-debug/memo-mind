# MemoMind

**Current runnable build:** see [Local implementation](docs/BUILD.md). Run `node scripts/preview.mjs` and open http://localhost:3000. The instructions below describe the original architecture supplied with the project.

MemoMind is a local conversation-record workspace for financial advisers. It links client statements, adviser commitments, and marked inferences to their evidence and preserves each approved version in a household timeline.

## Run on Windows

Use Node 24 LTS, pnpm 11.25.0 and a running Docker-compatible engine. The default stack is Next.js, a separate worker, and local Supabase Auth, Postgres, and private Storage.

```powershell
pnpm install --frozen-lockfile
pnpm exec supabase start
Copy-Item .env.example .env.local
pnpm exec supabase status
```

Put the local PostgreSQL DSN, Supabase HTTP URL, publishable key, and secret key from CLI status in `.env.local`. Set `ENABLE_LOCAL_DEMO=true` for the synthetic records. The application and seed script accept loopback endpoints only. Use a scratch local Supabase instance independent of any hosted project.

```powershell
pnpm seed
```

Run these in separate terminals from the project directory.

```powershell
pnpm worker
pnpm dev
```

Open [MemoMind](http://localhost:3000) and choose **Enter demo workspace**. Ananya Rao opens Harbor Advisory. Kabir Mehta opens Cedar Wealth. Dev Shah can see the assigned Sharma Household. Meera Iyer has reviewer access. Open **Annual planning review** for synthetic Hinglish audio, or start an interaction and choose **Transcript import**, **Manual notes**, **Microphone**, **Audio upload**, or **Sample recording**. In person, Online, and Phone are meeting-source labels. Email confirmation and password recovery use the mail inbox reported by the Supabase CLI. A local firm admin can issue an email-bound invitation code. The recipient signs in with that confirmed email and opens **Create or join firm**.

### Synthetic preview without Docker

```powershell
pnpm preview
```

The preview starts the web server, a separate worker, persistent embedded PostgreSQL, and local private media on loopback. It uses the same SQL, API, and workflows with synthetic identities and a local session cookie. Supabase email, MFA, signed object URLs, and external providers require the default Supabase stack. Preview state lives in the ignored `.local` directory. To use another port, run `pnpm preview 3001`. Set `MEMOMIND_DATA_DIR` to an unused work directory for clean test data. Both modes are for synthetic evidence.

### Live captions and saved microphone recordings

Run this one-time setup with 64-bit Python 3.13 on Windows. Then restart `pnpm preview`.

```powershell
python -m venv .local/speech
& .\.local\speech\Scripts\python.exe -m pip install --only-binary=:all: -r scripts/speech-requirements.txt
& .\.local\speech\Scripts\python.exe scripts/prepare-speech.py
pnpm preview
```

This downloads the multilingual Whisper base model. The preview then starts the speech engine automatically and uses loopback for all audio. Check `GET /api/v1/health` for `speech: ready`. In **New interaction**, select **Microphone** and continue to record consent. Select your input and use **Check microphone** to confirm a signal without saving audio. **Start recording** begins capture. Live captions refresh in roughly four-second batches plus processing time. Select **Stop and save** to attach the private audio and generate the complete timestamped transcript. Open **Source transcript** to play the audio, confirm a speaker, and approve the record. A previously blocked recording can use **Retry processing** once the local engine is ready.

Recordings are limited to roughly ten minutes and 12 MiB. Live captions are provisional. The final transcript comes from the entire saved recording, and speakers remain unconfirmed until reviewed. Keep the browser tab in the foreground and save before navigating away. No speech is sent to external services in this mode.

Local speech produces English captions and transcripts from English, Hindi, and mixed Hindi–English audio. Use **Correct** next to a transcript segment to adjust its wording. Corrections keep the original audio and timestamps and save a new draft revision.

If the default microphone produces silence on Windows, **Check microphone** checks the Windows mute setting and offers a direct link to Sound settings when Windows reports a mute.

## Configuration

| Variable | Purpose |
| --- | --- |
| `APP_ORIGIN` | Browser origin for cookie mutations and recovery links. Defaults to `http://localhost:3000`. |
| `DATABASE_URL` | Loopback PostgreSQL DSN. The browser never receives it. |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | Local Supabase and the SSR session client. |
| `SUPABASE_SECRET_KEY` | Server-only key for demo identity setup and scoped object writes, worker downloads, and deletion. |
| `ENABLE_LOCAL_DEMO` | Set to `true` to provision or sign into demo identities on local Supabase. |
| `APP_REQUIRE_MFA` | Require AAL2 for product evidence and sensitive actions. Firm admins can also enable it for their firm after verification. |
| `ENABLE_EXTERNAL_PROCESSING`, `DEEPGRAM_API_KEY`, `OPENAI_API_KEY` | Off by default. Enable only for authorised synthetic testing on local Supabase. |
| `DEEPGRAM_SPEECH_MODEL`, `OPENAI_EXTRACTION_MODEL` | Defaults are `nova-3` and `gpt-4.1-mini`. |

The optional external adapters use [Deepgram Nova-3 multilingual transcription](https://developers.deepgram.com/docs/nova-3-language-prompting) with English and Hindi hints and [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs). Speaker identifiers from diarization stay unconfirmed until a person reviews them. Transcript and notes import work offline. The app accepts WAV, WebM Opus, Ogg Opus and M4A up to 12 MiB. Browser microphone capture requires consent and a foreground localhost tab.

## Schema, API, and verification

- [Database migrations](supabase/migrations) define tenants, household assignments, interaction evidence, approval snapshots, jobs, and privacy records. Transcript segments and extraction items are validated arrays attached to their own revisions and runs.
- [OpenAPI contract](docs/openapi.json) documents the `/api/v1` endpoints. `GET /api/v1/health` checks the database and worker heartbeat.
- [Security and data handling](docs/security.md) records the access matrix, retention behavior, and production gate.
- [Verification notes](docs/verification.md) record the exercised workflows and remaining gaps.

```powershell
pnpm lint
pnpm typecheck
pnpm build
pnpm test:db
pnpm test:providers
pnpm test
```

Run browser tests against a running **disposable synthetic** workspace. They create and approve sample records, assign a test membership, and purge test evidence. The browser suite uses installed Windows Chrome or Playwright Chromium. If needed, provision Chromium with `pnpm exec playwright install chromium`. For an isolated preview on another port set `MEMOMIND_TEST_URL` to its origin. The database test runs the migrations and policies against embedded Postgres with Auth and Storage schema shims.
