import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stat } from "node:fs/promises";
import { reviewMeeting } from "./meeting-review.mjs";

const origin = new URL(process.env.MEMOMIND_SUPABASE_URL);
const token = process.env.MEMOMIND_WORKER_TOKEN;
if (origin.protocol !== "https:" || origin.href !== origin.origin + "/" || !/^[0-9a-f]{64}$/.test(token ?? "")) {
  throw new Error("The cloud worker requires its Supabase HTTPS URL and private worker token.");
}
const reviewModels = join(process.env.MEMOMIND_MODELS_DIR || ".local", "review");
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

console.log("MemoMind Agentic Review worker started.");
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
