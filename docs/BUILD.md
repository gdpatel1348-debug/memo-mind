# MemoMind local implementation

## Run the private preview

Run `node scripts/preview.mjs` and open http://localhost:3000. Create an account with a password of at least 12 characters. Each account receives a private synthetic meeting. Open **Desk**, review the sample, play its timestamped audio, fill the note from reviewed statements, and approve it.

On a fresh Windows checkout, run `powershell -ExecutionPolicy Bypass -File scripts/setup-speech.ps1` once. The setup downloads model weights and Python packages. Audio inference then runs on the device. The API exposes readiness at `/api/v1/health`.

## What is implemented

- Node 24, browser-native modules, and embedded SQLite. The server binds only to loopback.
- Signup and sign-in use salted scrypt, expiring server-side sessions, HttpOnly cookies, same-origin writes, login rate limiting, and account-scoped queries.
- Consent precedes microphone capture and audio processing. The original transcript, approved versions, audit events, and evidence digests are preserved. Approved records export as JSON.
- Four voice samples build an adviser profile. Local speaker diarization and Whisper suggest speaker labels and translate supported speech to English. Labels, translations, dates, amounts, and uncertain or overlapping speech need adviser review.
- Audio and voice templates use AES-GCM. The database and media key live in the same local data directory. A hosted setup needs separate key custody and encrypted backups.
- The follow-up rules generate drafts from reviewed adviser commitments. Video suggestions use the private resource library and valid links spoken in the transcript. Approval hands the draft to the email app for sending.

## Verification and launch scope

Run `node --test tests/local.test.mjs` for the local API workflow. Desktop and mobile browser checks covered signup, review, transcript import, and draft creation.

The PDF briefs describe the larger product. This build uses local SQLite in place of hosted Supabase. The local scope excludes email verification and recovery, firm roles, MFA, native meeting and phone connectors, automatic public search, automatic email delivery, and regulatory certification. A production rollout requires benchmarking with consented speech, independently reviewed controls, and explicit retention and deletion policies.

## Research

- [Faster Whisper](https://github.com/SYSTRAN/faster-whisper)
- [sherpa-onnx speaker diarization and models](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/index.html)
- [Sarvam English translation and diarization options](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/which-api-to-use)
- [Awwwards editorial references](https://assets.awwwards.com/awards/gallery/2023/07/HOT-RIGHT-NOW-BOOK-2023.pdf)


## Microphone and multilingual review

Use **New meeting → Check input** and ask each person to speak near the same microphone. The meter measures actual input and works without saving audio. Choose the shared room microphone for an in-person meeting. During recording the waveform, timer and quiet-input message show capture state. After stopping, play or download the recording before saving. The browser captures the selected microphone. For a remote meeting, import the recording from the meeting platform to include its separate audio stream.

**Spoken languages** offers unrestricted detection plus hints for Hindi, Gujarati, Marathi and Tamil individually and alongside English. Whisper translates to English. **Standard** uses the smaller, faster model, while **Detailed** uses the installed Whisper Small model. Results and processing time vary with the language, recording, and CPU. Speaker turns guide translation but the pipeline also checks gaps between them. This prevents diarization from silently excluding those audio regions.

Use **Transcribe recording again** from a draft with a saved recording. Choose the language hints and model for the new draft. The original recording and original transcript remain available.

- [Wispr Flow microphone selection and troubleshooting](https://docs.wisprflow.ai/articles/8884408990)
- [Wispr Flow multilingual limitations](https://docs.wisprflow.ai/articles/4048537120-what-to-expect-from-flow-accuracy-and-known-limitations)
- [Whisper model speed and language tradeoffs](https://github.com/openai/whisper#available-models-and-languages)

## Live captions, pauses, and deletion

Standard microphone recording displays provisional English captions while the conversation is in progress. The local server warms the model once and reuses completed caption windows when saving. Detailed mode runs a separate pass on the saved audio. Live captions may lag or fall back to the saved recording if the local engine cannot keep up. Speaker labels and financial details still need review.

Speech activity filters quiet stretches out of the transcription work. **Skip long pauses in playback** jumps over intervals where no speech was detected. **Download speech-only audio** creates a shorter listening copy. The full source recording stays available for timestamped evidence and for checking quiet speech.

The meeting review page has **Delete meeting**. The first dialog names the meeting and what will be removed. The second dialog requires a reason for the deletion. The server checks both steps, the current meeting revision, and account ownership before deleting the meeting, recording, transcript, approved notes, and follow-up drafts. The activity log records the deletion and its reason. Copies already downloaded are outside the app.

The browser requests automatic gain by default for quiet input when the device supports it. Check the input with both participants speaking from their actual positions. Microphone range still depends on the room, hardware, and noise.


On the development PC, a 19-second synthetic microphone test with an inserted six-second pause showed the first caption in 6.7 seconds and opened its draft 2.4 seconds after Save. Its speech-only WAV was 13.5 seconds. Sequential decoding of 63 seconds of repeated synthetic speech took 15.7 seconds with the warmed model. These timings are short-fixture measurements. They do not establish long-meeting latency or far-field accuracy.

## Refresh speaker labels in a draft

Open a draft with recorded audio and select **Recheck speakers**. The local engine groups spoken turns, compares those groups against the enrolled adviser samples, and fills unconfirmed labels when enough evidence is available. Existing voice profiles work with this matching pass. Saved labels and reviewed transcript rows keep their review state, and the operation preserves the audio and transcript wording. Overlap, ambiguous matches, and additional unidentified speakers stay unconfirmed. Short live recordings receive this speaker pass automatically when an adviser voice profile is available. Use **Recheck speakers** to run the pass on a longer draft.

## Agentic Review

Add an optional **Client name** when creating a meeting. This labels the client in that meeting's speaker controls and in filled notes. The selected household still determines where the meeting appears.

Open **Agentic Review** beside the approved note for a short recap in meeting order. Longer discussions receive multiple paragraphs with time ranges when the transcript has timestamps. Qwen2.5 runs locally via llama.cpp; meeting data stays on this computer.

The comparison grid appears when the saved transcript supports a comparison, such as two funds with comparable return figures or an expense ratio changing between stated values. The grid keeps the source figures and links, and leaves out standalone or unattributed values. The approved note and its review process are separate.

## SQLite hosting and account access

The backend runs on Node.js 24 as a long-running process. It needs a persistent, private data directory for SQLite, its WAL, and the recording key. Keep the directory on one backend instance. Run the speech setup on the backend host for transcription and install the local review runtime and model there for AI summaries. Start with an empty database for a hosted environment. Keep existing local meeting data on the current device.

The default listener is loopback-only. For an HTTPS reverse proxy on that same backend host, set MEMOMIND_HTTPS_ORIGIN to the exact HTTPS address (without a trailing slash). Configure the proxy to pass that address as the Host and preserve the browser's Origin. The backend will set Secure session cookies in this mode. Keep the direct loopback listener private.

A Vercel deployment can route to an HTTPS backend with durable storage. Use `MEMOMIND_DATA_DIR` for the backend's mounted private data directory. Put the review model at `review/model.gguf` under that directory and the platform's llama-completion executable in `review/runtime`. Set `MEMOMIND_HTTPS_ORIGIN` to the Vercel site address and `MEMOMIND_UPSTREAM_ORIGIN` to the backend proxy's HTTPS address. The proxy must preserve the request's Origin header. The backend still requires the Vercel site's Origin for write requests.

In Settings, Change password verifies the current password and signs the account out of all sessions. Existing SQLite users can still sign in and their hashes are upgraded after verification. Hosted email verification, password recovery and MFA are outside this local authentication flow.

## Vercel frontend build

The root `vercel.ts` selects the Other framework preset. Use the repository root as the Vercel Root Directory. Set the Vercel build variable `MEMOMIND_BACKEND_ORIGIN` to the backend proxy's HTTPS address to route the whole app, including API requests, through the same Vercel domain. A build without this variable displays the connection status.

## Linux backend image

Build the `Dockerfile` on a Linux x64 container host. The image includes the Python speech runtime, both Whisper models, speaker models, and the same Qwen review model used locally. Use one replica and mount a durable directory writable by UID 1000 at `/var/lib/memomind`. The service listens on the host-provided `PORT`, defaulting to 3000. Use a TCP health check or send requests to `/api/v1/health` with the configured upstream Host header.

Set `MEMOMIND_HTTPS_ORIGIN` and `MEMOMIND_UPSTREAM_ORIGIN` on the container and `MEMOMIND_BACKEND_ORIGIN` on Vercel as described above. In HTTPS mode, new accounts begin with an empty workspace. The backend build check starts a fresh container, verifies signup and session persistence, and processes the included synthetic audio fixture.

## Supabase workspace

The hosted workspace uses the migrations in `supabase/migrations` and the `memomind` Edge Function. Vercel's same-origin API rewrite targets that function unless a separate standalone backend is configured. Set `MEMOMIND_WEB_ORIGIN` to the exact Vercel site origin in Supabase Edge Function secrets. Set the same site and login redirect in Supabase Authentication. The hosted Auth service validates the access token from the secure session cookie before allowing access to meeting records.

The hosted workspace supports microphone recording, browser call tab audio when shared, live English captions, audio upload up to 20 MiB, and adviser voice enrollment while the speech worker is online. Record in-person meetings with a shared room microphone. For browser calls, share the call tab with tab audio enabled. The recording contains audio only. For calls on other devices, import a consented recording. New Supabase accounts start with an empty workspace. Existing SQLite accounts, recordings, and voice profiles stay on the original installation.

To run the speech and Agentic Review worker, install the speech and review models on the worker machine and set `MEMOMIND_SUPABASE_URL` and a randomly generated 64-character hexadecimal `MEMOMIND_WORKER_TOKEN` in an ignored local environment file. Set its SHA-256 hexadecimal digest as the `MEMOMIND_WORKER_TOKEN_HASH` Edge Function secret. Start it with `node --env-file=.local/memomind-cloud-worker.env scripts/cloud-worker.mjs`. It connects outbound over HTTPS. The speech controls are available while the worker heartbeat is recent. Keep the worker's `cloud-voice.key` under private backup because profiles are encrypted with it. Recording files stay in the private Supabase bucket. The worker removes enrollment samples after processing and removes deleted recordings through a cleanup queue.
