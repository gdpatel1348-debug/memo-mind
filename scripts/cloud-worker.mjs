import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { reviewMeeting } from "./meeting-review.mjs";
import { createLiveWorker } from "./live-worker.mjs";
import { createSpeechProcessor } from "./speech-processor.mjs";

const origin = new URL(process.env.MEMOMIND_SUPABASE_URL);
const token = process.env.MEMOMIND_WORKER_TOKEN;
if (origin.protocol !== "https:" || origin.href !== origin.origin + "/" || !/^[0-9a-f]{64}$/.test(token ?? "")) {
  throw new Error("The cloud worker requires its Supabase HTTPS URL and private worker token.");
}
const models = resolve(process.env.MEMOMIND_MODELS_DIR || ".local");
const reviewModels = join(models, "review");
const executable = process.platform === "win32" ? "llama-completion.exe" : "llama-completion";
await stat(join(reviewModels, "runtime", executable));
await stat(join(reviewModels, "model.gguf"));

const exit = new AbortController();
process.once("SIGINT", () => exit.abort());
process.once("SIGTERM", () => exit.abort());

async function request(path, body) {
  const response = await fetch(new URL("/functions/v1/memomind/worker/" + path, origin), {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(16000),
  });
  if (!response.ok) throw new Error("Worker request returned HTTP " + response.status);
  return await response.json();
}

async function runReviews() {
  while (!exit.signal.aborted) {
    let wait = 10000;
    try {
      const { job } = await request("claim", {});
      if (job) {
        const result = await reviewMeeting(job.segments, reviewModels);
        await request("complete/" + job.id, { lease: job.lease, result });
        continue;
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Worker request failed.");
      wait = 30000;
    }
    await delay(wait, undefined, { signal: exit.signal }).catch(() => {});
  }
}

const python = resolve(process.env.MEMOMIND_PYTHON ||
  join(models, process.platform === "win32" ? "speech/Scripts/python.exe" : "speech/bin/python"));
const speechScript = fileURLToPath(new URL("speech.py", import.meta.url));
const voiceModel = join(models, "speaker.onnx");
const speechModel = "base";
const processor = createSpeechProcessor({ models, python, script: speechScript, speechModel, voiceModel });
const captions = createLiveWorker(python, fileURLToPath(new URL("live_speech.py", import.meta.url)), speechModel, voiceModel);

async function profileKey() {
  const file = join(models, "cloud-voice.key");
  try { await writeFile(file, randomBytes(32), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  const key = await readFile(file);
  if (key.length !== 32) throw new Error("Invalid cloud voice key.");
  return key;
}

function encryptProfile(profile, owner, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(owner));
  const data = Buffer.concat([cipher.update(JSON.stringify(profile)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("hex");
}

function decryptProfile(encoded, owner, key) {
  if (!encoded) return null;
  const bytes = Buffer.from(encoded, "hex");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(owner));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
}

async function downloadAudio(value) {
  const url = new URL(value);
  if (url.origin !== origin.origin || !url.pathname.startsWith("/storage/v1/object/sign/memomind-recordings/")) {
    throw new Error("Invalid private audio URL.");
  }
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(35000) });
  if (!response.ok || !response.body) throw new Error("Could not download the private audio.");
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 20 * 1024 * 1024) throw new Error("Audio file exceeds the playback limit.");
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

async function processJob(job, key) {
  const { kind, args, owner } = job;
  const profile = decryptProfile(job.profile, owner, key);
  if (kind === "caption") {
    return await captions.decode(Buffer.from(job.pcm, "base64"), args.languages, profile ? JSON.parse(profile.toString()) : null);
  }
  const clips = [];
  for (const url of job.urls) clips.push(await downloadAudio(url));
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  if (kind === "enroll") {
    if (clips.length !== 4 || new Set(clips.map(digest)).size !== 4) throw new Error("Voice samples must be distinct.");
    const result = await processor.speech("enroll", clips);
    return { profile: encryptProfile(result, owner, key) };
  }
  if (kind === "recognize") {
    if (!profile) throw new Error("An adviser voice profile is needed.");
    return await processor.speech("recognize", clips, profile, [], speechModel, {
      timings: job.segments.map((turn) => [turn.start, turn.end]),
    });
  }
  const result = await processor.speech("transcribe", clips, profile, args.languages, args.model);
  return { ...result, digest: digest(clips[0]) };
}

async function runSpeech(lane, key, detailed) {
  let nextCleanup = 0;
  while (!exit.signal.aborted) {
    let wait = lane === "live" ? 5000 : 8000;
    try {
      if (lane === "batch" && Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 30000;
        await request("audio-sweep", {}).catch(() => {});
      }
      const { job, active } = await request("speech-claim", { lane, detailed });
      if (job) {
        let payload;
        try { payload = { result: await processJob(job, key) }; }
        catch { payload = { failed: true }; }
        await request("speech-complete/" + job.id, { lease: job.lease, ...payload });
        continue;
      }
      if (active) wait = 350;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Speech worker request failed.");
      wait = 15000;
    }
    await delay(wait, undefined, { signal: exit.signal }).catch(() => {});
  }
}

async function startSpeech() {
  if (!await processor.speechReady()) throw new Error("Speech models are unavailable on this PC.");
  await stat(voiceModel);
  const key = await profileKey();
  const detailed = Boolean(await stat(join(models, "asr-small.ready")).catch(() => null));
  await captions.warm();
  console.log("MemoMind speech worker ready.");
  await Promise.all([runSpeech("batch", key, detailed), runSpeech("live", key, detailed)]);
}

async function superviseSpeech() {
  while (!exit.signal.aborted) {
    try {
      await startSpeech();
      return;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Speech startup failed.");
      await delay(30000, undefined, { signal: exit.signal }).catch(() => {});
    }
  }
}

console.log("MemoMind Agentic Review worker started.");
await Promise.all([runReviews(), superviseSpeech()]);
