import postgres from "npm:postgres@3.4.9";
import { Buffer } from "node:buffer";

const database = Deno.env.get("SUPABASE_DB_URL")!;
const supabase = Deno.env.get("SUPABASE_URL")!;
const publishable = Deno.env.get("SUPABASE_ANON_KEY")!;
const website = Deno.env.get("MEMOMIND_WEB_ORIGIN")!;
const workerTokenHash = Deno.env.get("MEMOMIND_WORKER_TOKEN_HASH");
const sql = postgres(database, { prepare: false, max: 1 });
const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly retryAfter?: number) {
    super(message);
  }
}

function emailAddress(value: unknown) {
  const email = text(value, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RequestError(422, "Enter a valid email.");
  return email;
}

async function authFailure(response: Response, operation: "signup" | "login" | "resend") {
  const details = await response.json().catch(() => ({}));
  const code = details?.error_code;
  if (code === "email_not_confirmed") {
    throw new RequestError(403, "Confirm your email before signing in.", "email_not_confirmed");
  }
  if (code === "email_address_not_authorized") {
    throw new RequestError(422, "Confirmation email is currently available to MemoMind’s Supabase team addresses. Use the email you use for Supabase.");
  }
  if (response.status === 429) {
    const header = response.headers.get("retry-after") ?? "";
    const seconds = /^\d{1,5}$/.test(header) ? Number(header) : undefined;
    if (code === "over_email_send_rate_limit") {
      const message = operation === "resend"
        ? "A new confirmation email wasn’t sent because the email limit was reached. If you already received a link, you can still use it."
        : "Signup couldn’t request a confirmation email because the email limit was reached. If you already have a confirmed account, sign in.";
      throw new RequestError(429, message, code, seconds);
    }
    throw new RequestError(429, "Too many requests. Wait a few minutes before trying again.", "auth_rate_limit", seconds);
  }
  if (response.status >= 500) throw new RequestError(503, "The sign-in service is temporarily unavailable.");
  const messages = {
    signup: "Could not create an account. Check your email and password or sign in.",
    login: "Email or password is incorrect.",
    resend: "Could not resend the confirmation email. Check your email address and try again.",
  };
  throw new RequestError(operation === "login" ? 401 : 422, messages[operation]);
}

function reply(status: number, data: unknown, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, ...extra } });
}

function text(value: unknown, limit: number, required = true) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) {
    throw new RequestError(422, "Check the required fields and their lengths.");
  }
  return value.trim();
}

function password(value: unknown) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128) {
    throw new RequestError(422, "Use a password with 12 to 128 characters.");
  }
  return value;
}

function identifier(value: unknown) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    throw new RequestError(404, "Record not found.");
  }
  return value;
}

function youtube(value: string) {
  try {
    const video = new URL(value);
    if (video.protocol !== "https:" || video.username || video.password || video.port) return "";
    const id = video.hostname === "youtu.be" ? video.pathname.slice(1)
      : ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(video.hostname) && video.pathname === "/watch"
        ? video.searchParams.get("v") : null;
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : "";
  } catch {
    return "";
  }
}

async function input(req: Request, limit = 131072): Promise<Record<string, unknown>> {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new RequestError(415, "Use JSON for this request.");
  }
  const raw = await req.arrayBuffer();
  if (raw.byteLength > limit) throw new RequestError(413, "This request is too large.");
  try {
    const body = JSON.parse(new TextDecoder().decode(raw));
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    throw new RequestError(400, "Invalid JSON.");
  }
  throw new RequestError(400, "Invalid request.");
}

function token(req: Request) {
  return /(?:^|;\s*)__Host-mm_cloud=([A-Za-z0-9_.-]+)(?:;|$)/.exec(req.headers.get("cookie") ?? "")?.[1];
}

function sessionCookie(access: string, seconds: number) {
  return "__Host-mm_cloud=" + access + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=" + seconds;
}

async function authRequest(path: string, init: RequestInit = {}, access?: string) {
  return await fetch(supabase + "/auth/v1/" + path, {
    ...init,
    headers: {
      apikey: publishable,
      "content-type": "application/json",
      ...(access ? { authorization: "Bearer " + access } : {}),
    },
  });
}

interface AuthUser {
  id: string;
  email: string;
  user_metadata?: { name?: unknown };
}

async function profile(account: AuthUser) {
  const [row] = await sql`
    insert into memomind.advisers (id) values (${account.id})
    on conflict (id) do nothing returning id
  `;
  const enrolled = row ? false : (await sql`
    select voice_profile is not null as enrolled from memomind.advisers where id = ${account.id}
  `)[0]?.enrolled === true;
  const name = typeof account.user_metadata?.name === "string" ? account.user_metadata.name.trim().slice(0, 100) : "";
  return { id: account.id, email: account.email, name: name || account.email || "Adviser", enrolled };
}

async function authenticatedUser(req: Request) {
  const access = token(req);
  if (!access) return null;
  const response = await authRequest("user", {}, access);
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new RequestError(503, "The sign-in service is temporarily unavailable.");
  const account = await response.json() as AuthUser;
  return await profile(account);
}

async function signupOrLogin(req: Request, signup: boolean) {
  const body = await input(req);
  const authBody = {
    email: emailAddress(body.email),
    password: password(body.password),
    ...(signup ? { data: { name: text(body.name, 100) } } : {}),
  };
  const response = await authRequest(signup ? "signup?redirect_to=" + encodeURIComponent(website + "/login")
    : "token?grant_type=password", { method: "POST", body: JSON.stringify(authBody) });
  if (!response.ok) await authFailure(response, signup ? "signup" : "login");
  const result = await response.json();
  if (signup && !result.access_token) return reply(202, { confirmationRequired: true });
  if (!result.access_token || !result.user) throw new RequestError(503, "Could not start a session. Try signing in again.");
  return reply(signup ? 201 : 200, { user: await profile(result.user) }, {
    "set-cookie": sessionCookie(result.access_token, Math.min(result.expires_in || 3600, 3600)),
  });
}

async function resendConfirmation(req: Request) {
  const body = await input(req);
  const response = await authRequest("resend?redirect_to=" + encodeURIComponent(website + "/login"), {
    method: "POST", body: JSON.stringify({ type: "signup", email: emailAddress(body.email) }),
  });
  if (!response.ok) await authFailure(response, "resend");
  return reply(202, { confirmationRequired: true });
}

async function workspace(owner: string) {
  const clients = await sql`select id, name, email from memomind.households where owner = ${owner} order by name limit 500`;
  const meetings = await sql`
    select m.id, m.title, m.channel, m.created, m.status, m.revision, m.digest, m.household as client,
      m.consent_recorded_at as consent, h.name as "clientName", false as sample
    from memomind.meetings m join memomind.households h on h.owner = m.owner and h.id = m.household
    where m.owner = ${owner} order by m.created desc limit 300`;
  const actions = await sql`
    select a.id, a.meeting, a.kind, a.subject, a.status, m.title, h.name as "clientName"
    from memomind.followups a join memomind.meetings m on m.owner = a.owner and m.id = a.meeting
    join memomind.households h on h.owner = m.owner and h.id = m.household
    where a.owner = ${owner} order by a.created desc limit 300`;
  const events = await sql`select event, ref, reason, created from memomind.audit
    where owner = ${owner} order by id desc limit 50`;
  const uploads = await sql`select id, args->>'title' as title, status, result->>'error' as error
    from memomind.speech_jobs where owner = ${owner} and kind = 'meeting'
    and status in ('queued','running','failed') and expires > now() order by created desc limit 15`;
  const [enrollment] = await sql`select status, result->>'error' as error from memomind.speech_jobs
    where owner = ${owner} and kind = 'enroll' and status <> 'uploading' and expires > now()
    order by created desc limit 1`;
  return { clients, meetings, actions, events, uploads, voiceEnrollment: enrollment ?? null };
}

interface Segment {
  id: number;
  role: string;
  text: string;
  start: number | null;
  end: number | null;
  review: boolean;
  needsText?: boolean;
}

function transcript(value: unknown, allowDraft = false): Segment[] {
  if (!Array.isArray(value) || (!allowDraft && !value.length) || value.length > 1200) {
    throw new RequestError(422, "Provide between 1 and 1,200 transcript segments.");
  }
  return value.map((row, index) => {
    if (!row || !["adviser", "client", "unconfirmed"].includes(row.role)) {
      throw new RequestError(422, "Review speaker labels.");
    }
    const start = Number.isSafeInteger(row.start) && row.start >= 0 ? row.start : null;
    const end = Number.isSafeInteger(row.end) && row.end > (start ?? 0) ? row.end : null;
    const wording = text(row.text, 4000, !allowDraft);
    return {
      id: index + 1, role: row.role, text: wording, start, end,
      review: !!wording && row.review === true,
      ...(!wording ? { needsText: true } : {}),
    };
  });
}

async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function findMeeting(owner: string, meeting: string) {
  const [row] = await sql`select * from memomind.meetings where owner = ${owner} and id = ${meeting}`;
  if (!row) throw new RequestError(404, "Meeting not found.");
  return row;
}

async function detail(owner: string, meeting: string) {
  const row = await findMeeting(owner, meeting);
  const [source] = await sql`select segments from memomind.sources where owner = ${owner} and meeting = ${meeting}`;
  const versions = await sql`select version, created, digest, note from memomind.versions
    where owner = ${owner} and meeting = ${meeting} order by version desc`;
  const actions = await sql`select id, kind, subject, body, url, status, source from memomind.followups
    where owner = ${owner} and meeting = ${meeting} order by created`;
  const [agent] = await sql`select source_digest, result from memomind.agent_reviews where owner = ${owner} and meeting = ${meeting}`;
  return {
    id: row.id, title: row.title, status: row.status, client: row.household,
    created: row.created, channel: row.channel, consent: row.consent_recorded_at,
    revision: row.revision, digest: row.digest, sample: false, clientName: row.client_name,
    hasAudio: Boolean(row.audio_path), sourceSegments: source?.segments ?? row.segments,
    segments: row.segments, draftNote: row.draft_note, speechSpans: row.speech_spans, versions, actions,
    agentReview: agent?.result ?? null,
    agentReviewStale: Boolean(agent && agent.source_digest !== await digest(JSON.stringify(row.segments))),
  };
}

async function createMeeting(req: Request, owner: string) {
  const body = await input(req, 2 * 1024 * 1024);
  if (body.consent !== true) throw new RequestError(422, "Confirm participant consent first.");
  const client = identifier(body.client);
  const clientName = text(body.clientName, 100, false);
  const title = text(body.title, 160);
  const channel = text(body.channel, 30);
  if (!["In person", "Online", "Phone", "Import", "Manual"].includes(channel)) {
    throw new RequestError(422, "Choose a meeting channel.");
  }
  const segments = transcript(body.segments);
  const sourceDigest = await digest(JSON.stringify(segments));
  const id = await sql.begin(async (tx) => {
    const [household] = await tx`select id from memomind.households where owner = ${owner} and id = ${client}`;
    if (!household) throw new RequestError(404, "Household not found.");
    const [meeting] = await tx`
      insert into memomind.meetings (owner, household, client_name, title, channel, consent_recorded_at, digest, segments)
      values (${owner}, ${client}, ${clientName || null}, ${title}, ${channel}, now(), ${sourceDigest}, ${JSON.stringify(segments)}::text::jsonb)
      returning id`;
    await tx`insert into memomind.sources (meeting, owner, segments)
      values (${meeting.id}, ${owner}, ${JSON.stringify(segments)}::text::jsonb)`;
    await tx`insert into memomind.audit (owner, event, ref)
      values (${owner}, 'Consent recorded', ${meeting.id}), (${owner}, 'Evidence captured', ${meeting.id})`;
    return meeting.id;
  });
  return reply(201, { id });
}

async function saveReview(req: Request, owner: string, meeting: string) {
  const body = await input(req, 2 * 1024 * 1024);
  const approve = body.approve === true;
  const segments = transcript(body.segments, !approve);
  const note = text(body.note, 15000, false);
  if (approve && (!note || segments.some((segment) => !segment.review))) {
    throw new RequestError(422, "Review every statement and write the approved note.");
  }
  await sql.begin(async (tx) => {
    const [current] = await tx`select revision, segments, digest from memomind.meetings
      where owner = ${owner} and id = ${meeting} for update`;
    if (!current) throw new RequestError(404, "Meeting not found.");
    if (body.revision !== current.revision) throw new RequestError(409, "This meeting changed. Reload before saving.");
    if (segments.length !== current.segments.length) {
      throw new RequestError(422, "Each source segment needs a corresponding reviewed segment.");
    }
    segments.forEach((segment, index) => {
      segment.start = current.segments[index].start;
      segment.end = current.segments[index].end;
    });
    const revision = current.revision + 1;
    await tx`update memomind.meetings
      set segments = ${JSON.stringify(segments)}::text::jsonb, revision = ${revision}, status = ${approve ? "approved" : "review"},
          draft_note = ${approve ? null : note}
      where owner = ${owner} and id = ${meeting}`;
    if (approve) {
      const [previous] = await tx`select digest from memomind.versions where owner = ${owner} and meeting = ${meeting}
        order by version desc limit 1`;
      const versionDigest = await digest(JSON.stringify({ prior: previous?.digest ?? current.digest, note, segments, revision, owner }));
      await tx`insert into memomind.versions (meeting, version, owner, digest, note, segments)
        values (${meeting}, ${revision}, ${owner}, ${versionDigest}, ${note}, ${JSON.stringify(segments)}::text::jsonb)`;
      await tx`update memomind.followups set status = 'superseded'
        where owner = ${owner} and meeting = ${meeting} and status = 'draft'`;
      const library = await tx`select title, url from memomind.video_resources where owner = ${owner}`;
      for (const turn of segments.filter((item) => item.review && item.role === "adviser")) {
        const quote = turn.text;
        if (!/\b(?:i(?:['’]ll| will)|we(?:['’]ll| will))\b.{0,85}\b(send|email|share|forward)\b/i.test(quote)
            || /\b(?:won't|will not|never|maybe|might)\b/i.test(quote)) continue;
        const video = /youtube|\bvideo\b/i.test(quote);
        const link = video ? quote.match(/https:\/\/[^\s<>"']+/g)?.map(youtube).find(Boolean)
          || library.find((item) => quote.toLowerCase().includes(item.title.toLowerCase()))?.url || "" : "";
        const subject = video ? "Video from our meeting" : "Notes from our meeting";
        const contents = video
          ? "Hello,\n\nFollowing up on our conversation, here is the video we discussed:\n" + link + "\n\nBest regards"
          : "Hello,\n\nHere are the notes I approved from our meeting:\n\n" + note + "\n\nBest regards";
        await tx`insert into memomind.followups (owner, meeting, kind, subject, body, url, source)
          values (${owner}, ${meeting}, ${video ? "video" : "email"}, ${subject}, ${contents}, ${link}, ${quote})`;
      }
    }
    await tx`insert into memomind.audit (owner, event, ref)
      values (${owner}, ${approve ? "Record approved" : "Review saved"}, ${meeting})`;
  });
  return reply(200, await detail(owner, meeting));
}

async function deleteIntent(req: Request, owner: string, meeting: string) {
  const body = await input(req);
  const row = await findMeeting(owner, meeting);
  if (body.confirm !== true || body.revision !== row.revision) {
    throw new RequestError(409, "Reload the meeting and confirm deletion.");
  }
  const token = crypto.randomUUID();
  const tokenHash = await digest(token);
  await sql.begin(async (tx) => {
    await tx`delete from memomind.delete_intents where owner = ${owner} and expires <= now()`;
    await tx`insert into memomind.delete_intents (token_hash, owner, meeting, revision, expires)
      values (decode(${tokenHash}, 'hex'), ${owner}, ${meeting}, ${row.revision}, now() + interval '2 minutes')`;
  });
  return reply(201, { token });
}

async function deleteMeeting(req: Request, owner: string, meeting: string) {
  const body = await input(req);
  const tokenHash = await digest(text(body.token, 64));
  const reason = text(body.reason, 500, false);
  if (!reason) throw new RequestError(422, "Enter a reason for deleting this meeting.");
  await sql.begin(async (tx) => {
    const [row] = await tx`select revision, audio_path from memomind.meetings
      where owner = ${owner} and id = ${meeting} for update`;
    if (!row) throw new RequestError(404, "Meeting not found.");
    const [token] = await tx`delete from memomind.delete_intents where token_hash = decode(${tokenHash}, 'hex')
      and owner = ${owner} and meeting = ${meeting} and revision = ${row.revision} and expires > now() returning meeting`;
    if (!token) throw new RequestError(422, "Confirm deletion in both steps before continuing.");
    if (row.audio_path) await tx`insert into memomind.audio_removals (path)
      values (${row.audio_path}) on conflict do nothing`;
    await tx`delete from memomind.meetings where owner = ${owner} and id = ${meeting}`;
    await tx`insert into memomind.audit (owner, event, ref, reason) values (${owner}, 'Meeting deleted', ${meeting}, ${reason})`;
  });
  return reply(200, { deleted: true });
}

async function approveFollowup(req: Request, owner: string, id: string) {
  const inputBody = await input(req);
  if (inputBody.approve !== true) throw new RequestError(422, "Confirm the follow-up before preparing email.");
  const [draft] = await sql`
    select a.kind, a.url, h.email from memomind.followups a
    join memomind.meetings m on a.owner = m.owner and a.meeting = m.id
    join memomind.households h on m.owner = h.owner and m.household = h.id
    where a.owner = ${owner} and a.id = ${id} and a.status = 'draft'`;
  if (!draft) throw new RequestError(404, "Active draft not found.");
  const recipient = text(inputBody.recipient || draft.email, 254);
  const subject = text(inputBody.subject, 160);
  const message = text(inputBody.body, 5000);
  if (!/^[\w.+%-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(recipient) || /[\r\n]/.test(subject)) {
    throw new RequestError(422, "Check the recipient and subject.");
  }
  const link = draft.kind === "video" ? youtube(text(inputBody.url || draft.url, 2048, false)) : "";
  if (draft.kind === "video" && !link) throw new RequestError(422, "Select and verify a direct YouTube link.");
  const contents = link && !message.includes(link) ? message + "\n\n" + link : message;
  await sql.begin(async (tx) => {
    const [changed] = await tx`update memomind.followups set status = 'approved', subject = ${subject}, body = ${contents}, url = ${link}
      where owner = ${owner} and id = ${id} and status = 'draft' returning meeting`;
    if (!changed) throw new RequestError(409, "This draft changed. Reload it before continuing.");
    await tx`insert into memomind.audit (owner, event, ref) values (${owner}, 'Follow-up approved for email handoff', ${changed.meeting})`;
  });
  return reply(200, { mailto: "mailto:" + recipient + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(contents) });
}

async function queueReview(req: Request, owner: string, meeting: string) {
  const body = await input(req);
  const row = await findMeeting(owner, meeting);
  if (body.revision !== row.revision) throw new RequestError(409, "This meeting changed. Reload before generating a review.");
  if (!row.segments.some((segment: Segment) => segment.text.trim())) {
    throw new RequestError(422, "Add a transcript before generating a review.");
  }
  const sourceDigest = await digest(JSON.stringify(row.segments));
  const [cached] = await sql`select result from memomind.agent_reviews
    where meeting = ${meeting} and owner = ${owner} and source_digest = ${sourceDigest}`;
  if (cached?.result) return reply(200, { review: cached.result });
  const [job] = await sql`insert into memomind.review_jobs (owner, meeting, source_digest)
    values (${owner}, ${meeting}, ${sourceDigest})
    on conflict (meeting, source_digest) do update set
      status = case when memomind.review_jobs.status = 'failed' then 'queued' else memomind.review_jobs.status end,
      attempts = case when memomind.review_jobs.status = 'failed' then 0 else memomind.review_jobs.attempts end
    returning id`;
  return reply(202, { pending: true, job: job.id });
}

async function reviewStatus(owner: string, id: string) {
  const [job] = await sql`
    select job.status, job.error, reviews.result, reviews.source_digest = job.source_digest as fresh
    from memomind.review_jobs job left join memomind.agent_reviews reviews
      on reviews.owner = job.owner and reviews.meeting = job.meeting
    where job.owner = ${owner} and job.id = ${id}`;
  if (!job) throw new RequestError(404, "Review job not found.");
  if (job.status === "failed") throw new RequestError(422, job.error || "Try generating the review again.");
  if (job.status === "complete") {
    if (!job.fresh) throw new RequestError(409, "The transcript changed. Generate a new review.");
    return reply(200, { review: job.result });
  }
  return reply(202, { pending: true, job: id });
}

const audioBucket = "memomind-recordings";
const audioLimit = 20 * 1024 * 1024;
const audioType = /^(?:audio\/(?:webm|wav|x-wav|mpeg|mp4|x-m4a|ogg|aac|flac)|video\/webm)(?:;|$)/i;
const speechLanguages: Record<string, string[]> = {
  auto: [], en: ["en"], hi: ["hi"], gu: ["gu"], mr: ["mr"], ta: ["ta"],
  hinglish: ["hi", "en"], gujenglish: ["gu", "en"], marenglish: ["mr", "en"], tamenglish: ["ta", "en"],
};

function storage(path: string, init: RequestInit = {}) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  return fetch(supabase + "/storage/v1/" + path, {
    ...init, headers: { apikey: key, authorization: "Bearer " + key, ...init.headers },
  });
}

async function signedObject(path: string, upload = false) {
  const route = upload ? "object/upload/sign/" : "object/sign/";
  const response = await storage(route + audioBucket + "/" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(upload ? {} : { expiresIn: 600 }),
  });
  if (!response.ok) throw new RequestError(502, "Private audio storage is temporarily unavailable.");
  const signed = await response.json();
  const url = new URL("/storage/v1" + (upload ? signed.url : signed.signedURL), supabase);
  return url.href;
}

function languagesFor(key: unknown) {
  if (key == null || key === "") return [];
  if (typeof key !== "string" || !Object.hasOwn(speechLanguages, key)) {
    throw new RequestError(422, "Choose a supported language setting.");
  }
  return speechLanguages[key];
}

async function workerHealth() {
  const [row] = await sql`select speech_seen_at > now() - interval '45 seconds' as ready, detailed_speech as detailed
    from memomind.worker_heartbeat where singleton`;
  return { ready: row?.ready === true, detailed: row?.detailed === true };
}

async function captureConsent(req: Request, owner: string) {
  const body = await input(req);
  if (body.granted !== true) throw new RequestError(422, "Confirm participant permission first.");
  const client = identifier(body.client);
  const [receipt] = await sql`insert into memomind.capture_consents (owner, household)
    select ${owner}, id from memomind.households where owner = ${owner} and id = ${client}
    returning id, recorded_at as recorded`;
  if (!receipt) throw new RequestError(404, "Household not found.");
  return reply(201, receipt);
}

async function prepareSpeechUpload(req: Request, owner: string) {
  const body = await input(req);
  const kind = body.kind;
  if (kind !== "enroll" && kind !== "meeting") throw new RequestError(422, "Choose an audio operation.");
  if (body.consent !== true) throw new RequestError(422, "Confirm permission to process the audio.");
  if (!Array.isArray(body.clips) || body.clips.length !== (kind === "enroll" ? 4 : 1)) {
    throw new RequestError(422, kind === "enroll" ? "Provide four separate voice samples." : "Choose one audio recording.");
  }
  const clips = body.clips.map((clip) => {
    if (!clip || !Number.isSafeInteger(clip.size) || clip.size < 500 || clip.size > audioLimit ||
        typeof clip.type !== "string" || !audioType.test(clip.type)) {
      throw new RequestError(422, "Choose a supported audio file up to 20 MiB.");
    }
    return { size: clip.size as number, type: clip.type.split(";")[0].toLowerCase() };
  });
  const id = crypto.randomUUID();
  const paths = kind === "meeting" ? [owner + "/" + id] : clips.map((_, index) => owner + "/" + id + "/" + index);
  const args: Record<string, unknown> = { clips };
  if (kind === "meeting") {
    const receipt = identifier(body.receipt);
    const client = identifier(body.client);
    const [consent] = await sql`select id from memomind.capture_consents where id = ${receipt} and owner = ${owner}
      and household = ${client} and used_at is null and recorded_at > now() - interval '40 minutes'`;
    if (!consent) throw new RequestError(422, "Confirm capture consent before uploading.");
    const channel = text(body.channel, 30);
    if (!["In person", "Online", "Phone", "Import", "Manual"].includes(channel)) {
      throw new RequestError(422, "Choose a meeting channel.");
    }
    if (body.quality === "detail" && !(await workerHealth()).detailed) {
      throw new RequestError(422, "The detailed model is unavailable.");
    }
    Object.assign(args, {
      receipt, client, channel, title: text(body.title, 160), clientName: text(body.clientName, 100, false),
      languages: languagesFor(body.languages), model: body.quality === "detail" ? "small" : "base",
      clientOnly: body.clientOnly === true,
    });
  }
  await sql.begin(async (tx) => {
    await tx`select id from memomind.advisers where id = ${owner} for update`;
    const [count] = await tx`select count(*)::int as total, count(*) filter (where kind = 'enroll')::int as enrollments
      from memomind.speech_jobs where owner = ${owner} and kind in ('enroll','meeting') and expires > now()
      and (status in ('queued','running') or (status = 'uploading' and created > now() - interval '15 minutes'))`;
    if (kind === "enroll" && count.enrollments > 0) {
      throw new RequestError(409, "Voice samples are already uploading or waiting to be processed.");
    }
    if (count.total >= 3) throw new RequestError(429, "Finish the uploads already in progress before starting another.");
    await tx`insert into memomind.speech_jobs (id, owner, kind, status, args, paths)
      values (${id}, ${owner}, ${kind}, 'uploading', ${JSON.stringify(args)}::text::jsonb, ${paths})`;
  });
  const uploads = await Promise.all(paths.map((path) => signedObject(path, true)));
  return reply(201, { id, uploads });
}

async function submitSpeechUpload(owner: string, id: string) {
  await sql.begin(async (tx) => {
    const [job] = await tx`select kind, status, paths, args from memomind.speech_jobs
      where owner = ${owner} and id = ${id} and expires > now() for update`;
    if (!job) throw new RequestError(404, "This audio upload has expired.");
    if (job.status !== "uploading") return;
    const objects = await tx`select name, metadata->>'size' as size from storage.objects
      where bucket_id = ${audioBucket} and name = any(${job.paths}::text[])`;
    if (!job.paths.every((path: string, index: number) =>
      objects.some((object) => object.name === path && Number(object.size) === job.args.clips[index].size))) {
      throw new RequestError(422, "One or more audio uploads did not finish.");
    }
    await tx`update memomind.speech_jobs set status = 'queued',
      expires = case when ${job.kind} = 'meeting' then now() + interval '24 hours' else expires end
      where id = ${id}`;
  });
  return reply(202, { id });
}

async function queueCaption(req: Request, owner: string, params: URLSearchParams) {
  if (req.headers.get("content-type") !== "application/octet-stream") throw new RequestError(415, "Expected microphone audio.");
  const receipt = identifier(params.get("receipt"));
  const start = Number(params.get("start"));
  const languages = languagesFor(params.get("languages"));
  if (!params.has("start") || !Number.isSafeInteger(start) || start < 0 || start >= 21 * 60 * 16000) {
    throw new RequestError(422, "Invalid recording length.");
  }
  const pcm = new Uint8Array(await req.arrayBuffer());
  if (!pcm.length || pcm.length % 2 || pcm.length > 12 * 32000) throw new RequestError(422, "Invalid microphone audio.");
  const id = crypto.randomUUID();
  await sql.begin(async (tx) => {
    const [consent] = await tx`select id from memomind.capture_consents where id = ${receipt} and owner = ${owner}
      and used_at is null and recorded_at > now() - interval '40 minutes' for update`;
    if (!consent) throw new RequestError(404, "Active recording consent not found.");
    const [pending] = await tx`select id from memomind.speech_jobs
      where owner = ${owner} and kind = 'caption' and status in ('queued','running') and expires > now() limit 1`;
    if (pending) throw new RequestError(409, "A caption window is already processing.");
    await tx`insert into memomind.speech_jobs (id, owner, kind, status, args, pcm, expires)
      values (${id}, ${owner}, 'caption', 'queued', ${JSON.stringify({ start, languages })}::text::jsonb,
        ${Buffer.from(pcm).toString("base64")}, now() + interval '75 seconds')`;
  });
  return reply(202, { id });
}

async function speechStatus(owner: string, id: string) {
  const [job] = await sql`select status, result from memomind.speech_jobs where id = ${id} and owner = ${owner} and expires > now()`;
  if (!job) throw new RequestError(404, "Audio processing expired. Try again.");
  if (job.status === "failed") throw new RequestError(422, job.result?.error || "Audio processing failed.");
  return reply(job.status === "complete" ? 200 : 202, job.status === "complete" ? job.result : { pending: true, id });
}

async function playRecording(req: Request, owner: string, meeting: string) {
  const row = await findMeeting(owner, meeting);
  if (!row.audio_path || !audioType.test(row.audio_type ?? "")) throw new RequestError(404, "This record has no audio.");
  const range = req.headers.get("range");
  const upstream = await storage("object/authenticated/" + audioBucket + "/" + row.audio_path,
    { method: req.method, headers: range ? { range } : {} });
  if (!upstream.ok && upstream.status !== 416) throw new RequestError(502, "The recording is temporarily unavailable.");
  const mediaHeaders = new Headers({
    "content-type": row.audio_type, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
  });
  for (const name of ["content-range", "content-length", "accept-ranges"]) {
    const value = upstream.headers.get(name);
    if (value) mediaHeaders.set(name, value);
  }
  return new Response(req.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: mediaHeaders });
}

async function queueSpeechRetry(req: Request, owner: string, meeting: string, kind: "reprocess" | "recognize") {
  const row = await findMeeting(owner, meeting);
  const body = await input(req);
  if (row.status !== "review" || row.revision !== body.revision) {
    throw new RequestError(409, "Reload the draft before processing.");
  }
  if (!row.audio_path) throw new RequestError(422, "This draft has no original recording.");
  if (kind === "recognize" && !row.segments.some((turn: Segment) => turn.start !== null && turn.end !== null)) {
    throw new RequestError(422, "A timestamped recording is needed.");
  }
  if (kind === "recognize") {
    const [adviser] = await sql`select voice_profile is not null as enrolled from memomind.advisers where id = ${owner}`;
    if (!adviser?.enrolled) throw new RequestError(422, "Set up your adviser voice profile in Settings first.");
  }
  const health = await workerHealth();
  if (!health.ready) throw new RequestError(503, "The speech worker is offline.");
  if (body.quality === "detail" && !health.detailed) throw new RequestError(422, "The detailed model is unavailable.");
  const id = crypto.randomUUID();
  const args = { meeting, revision: row.revision, languages: languagesFor(body.languages),
    clientOnly: kind === "reprocess" && body.clientOnly === true,
    model: body.quality === "detail" ? "small" : "base" };
  await sql.begin(async (tx) => {
    await tx`select id from memomind.advisers where id = ${owner} for update`;
    const [other] = await tx`select id from memomind.speech_jobs where owner = ${owner}
      and kind in ('reprocess','recognize') and status in ('queued','running') and expires > now()`;
    if (other) throw new RequestError(409, "Another recording is already processing.");
    await tx`insert into memomind.speech_jobs (id, owner, kind, status, args)
      values (${id}, ${owner}, ${kind}, 'queued', ${JSON.stringify(args)}::text::jsonb)`;
  });
  return reply(202, { pending: true, id });
}

async function takeSpeechJob(req: Request) {
  const body = await input(req);
  const live = body.lane === "live";
  const lease = crypto.randomUUID();
  const job = await sql.begin(async (tx) => {
    if (live) {
      await tx`insert into memomind.worker_heartbeat (singleton, seen_at, speech_seen_at, detailed_speech)
        values (true, now(), now(), ${body.detailed === true})
        on conflict (singleton) do update set speech_seen_at = excluded.speech_seen_at, detailed_speech = excluded.detailed_speech`;
    }
    const [claimed] = await tx`select j.id, j.owner, j.kind, j.args, j.paths, j.pcm,
        encode(a.voice_profile, 'hex') as profile
      from memomind.speech_jobs j join memomind.advisers a on a.id = j.owner
      where (j.kind = 'caption') = ${live} and j.expires > now() and j.attempts < 3
        and (j.status = 'queued' or (j.status = 'running' and j.lease_until <= now()))
      order by j.created limit 1 for update of j skip locked`;
    if (!claimed) return null;
    await tx`update memomind.speech_jobs set status = 'running', attempts = attempts + 1,
      lease = ${lease}, lease_until = now() + make_interval(secs => ${live ? 30 : 300}::int)
      where id = ${claimed.id}`;
    return claimed;
  });
  if (!job) {
    if (!live) return reply(200, { job: null });
    const [active] = await sql`select exists(select 1 from memomind.capture_consents
      where used_at is null and recorded_at > now() - interval '45 seconds')
      or exists(select 1 from memomind.speech_jobs
      where kind = 'caption' and created > now() - interval '25 seconds') as recent`;
    return reply(200, { job: null, active: active.recent });
  }
  const args = job.args;
  let paths = job.paths;
  let segments;
  if (job.kind === "recognize" || job.kind === "reprocess") {
    const row = await findMeeting(job.owner, args.meeting).catch(() => null);
    if (!row || row.revision !== args.revision || row.status !== "review") {
      await sql`update memomind.speech_jobs set status = 'failed', result = '{"error":"The meeting changed. Reload and try again."}'::jsonb
        where id = ${job.id} and lease = ${lease}`;
      return reply(200, { job: null });
    }
    paths = [row.audio_path];
    segments = row.segments;
  }
  const urls = await Promise.all(paths.map((path: string) => signedObject(path)));
  return reply(200, { job: { id: job.id, owner: job.owner, kind: job.kind, args, lease, urls, segments,
    profile: job.kind === "enroll" ? null : job.profile, pcm: job.pcm } });
}

async function finishSpeechJob(req: Request, id: string) {
  const body = await input(req, 6 * 1024 * 1024);
  const lease = identifier(body.lease);
  const result = body.result as Record<string, unknown> | undefined;
  await sql.begin(async (tx) => {
    const [job] = await tx`select * from memomind.speech_jobs
      where id = ${id} and lease = ${lease} and status = 'running' and lease_until > now() and expires > now() for update`;
    if (!job) throw new RequestError(409, "This speech job is no longer assigned.");
    const { owner, kind, args } = job;
    let outcome: Record<string, unknown> = { id };
    let status = "complete";
    if (!result || body.failed === true) {
      status = "failed";
      outcome = { error: kind === "enroll"
        ? "Voice enrollment failed. Choose four distinct samples with clear speech of 2–20 seconds each."
        : "Audio processing failed. Check that the file contains clear speech and try again." };
    } else if (kind === "enroll") {
      if (typeof result.profile !== "string" || result.profile.length < 64 || result.profile.length > 128000 ||
          result.profile.length % 2 || !/^[a-f0-9]+$/.test(result.profile)) {
        throw new RequestError(422, "Invalid voice profile.");
      }
      await tx`update memomind.advisers set voice_profile = decode(${result.profile}, 'hex') where id = ${owner}`;
      await tx`insert into memomind.audit (owner, event) values (${owner}, 'Voice profile enrolled')`;
      outcome = { enrolled: true };
    } else if (kind === "caption") {
      const offset = Math.round(args.start * 1000 / 16000);
      outcome = { segments: transcript(result.segments, true).map((turn) => ({
        ...turn, start: (turn.start ?? 0) + offset, end: (turn.end ?? 0) + offset,
      })) };
    } else {
      if (args.clientOnly && (kind === "meeting" || kind === "reprocess")) {
        if (!Array.isArray(result.segments)) throw new RequestError(422, "Invalid transcript result.");
        result.segments = result.segments.map((turn) => ({
          ...turn, role: turn.text?.trim() ? "client" : "unconfirmed",
        }));
      }
      if (kind === "meeting") {
        const segments = transcript(result.segments, true);
        if (typeof result.digest !== "string" || !/^[a-f0-9]{64}$/.test(result.digest)) {
          throw new RequestError(422, "Invalid recording digest.");
        }
        const [consent] = await tx`update memomind.capture_consents set used_at = now()
          where id = ${args.receipt} and owner = ${owner} and household = ${args.client} and used_at is null
          returning recorded_at`;
        if (!consent) throw new RequestError(409, "This capture consent was already used.");
        await tx`insert into memomind.meetings
          (id, owner, household, consent_id, title, channel, client_name, consent_recorded_at, digest, segments, audio_path, audio_type, speech_spans)
          values (${id}, ${owner}, ${args.client}, ${args.receipt}, ${args.title}, ${args.channel},
            ${args.clientName || null}, ${consent.recorded_at}, ${result.digest}, ${JSON.stringify(segments)}::text::jsonb,
            ${job.paths[0]}, ${args.clips[0].type}, ${JSON.stringify(result.spans ?? [])}::text::jsonb)`;
        await tx`insert into memomind.sources (meeting, owner, segments)
          values (${id}, ${owner}, ${JSON.stringify(segments)}::text::jsonb)`;
        await tx`insert into memomind.audit (owner, event, ref)
          values (${owner}, 'Consent recorded', ${id}), (${owner}, 'Evidence captured', ${id})`;
      } else {
        const [row] = await tx`select segments, revision, status from memomind.meetings
          where owner = ${owner} and id = ${args.meeting} for update`;
        if (!row || row.revision !== args.revision || row.status !== "review") {
          status = "failed";
          outcome = { error: "The meeting changed. Reload and try again." };
        } else if (kind === "recognize") {
          const roles = result.roles;
          if (!Array.isArray(roles) || roles.length !== row.segments.length) throw new RequestError(422, "Invalid speaker result.");
          let changed = 0;
          const segments = row.segments.map((turn: Segment, index: number) => {
            if (turn.review || turn.role !== "unconfirmed" || !["adviser", "client"].includes(roles[index])) return turn;
            changed++;
            return { ...turn, role: roles[index] };
          });
          if (changed) {
            await tx`update memomind.meetings set segments = ${JSON.stringify(segments)}::text::jsonb, revision = revision + 1
              where id = ${args.meeting} and owner = ${owner}`;
            await tx`insert into memomind.audit (owner, event, ref) values (${owner}, 'Speaker suggestions refreshed', ${args.meeting})`;
          }
          outcome = { id: args.meeting, changed };
        } else {
          const segments = transcript(result.segments, true);
          await tx`update memomind.meetings set segments = ${JSON.stringify(segments)}::text::jsonb,
            speech_spans = ${JSON.stringify(result.spans ?? [])}::text::jsonb, revision = revision + 1
            where id = ${args.meeting} and owner = ${owner}`;
          await tx`insert into memomind.audit (owner, event, ref) values (${owner}, 'Recording transcribed again', ${args.meeting})`;
          outcome = { id: args.meeting };
        }
      }
    }
    if (kind === "enroll" || status === "failed") {
      for (const path of job.paths) await tx`insert into memomind.audio_removals (path) values (${path}) on conflict do nothing`;
    }
    await tx`update memomind.speech_jobs set status = ${status}, pcm = null, lease = null, lease_until = null,
      result = ${JSON.stringify(outcome)}::text::jsonb where id = ${id}`;
  });
  return reply(200, { ok: true });
}

async function sweepAudio() {
  await sql.begin(async (tx) => {
    await tx`update memomind.speech_jobs set status = 'failed', pcm = null, lease = null
      where status = 'running' and lease_until <= now() and attempts >= 3`;
    await tx`insert into memomind.audio_removals (path)
      select unnest(paths) from memomind.speech_jobs where expires <= now()
        and (kind <> 'meeting' or status <> 'complete') on conflict do nothing`;
    await tx`delete from memomind.speech_jobs where expires <= now()`;
  });
  const due = await sql`select path from memomind.audio_removals where delete_after <= now() limit 50`;
  if (due.length) {
    const paths = due.map((row) => row.path);
    const removed = await storage("object/" + audioBucket, { method: "DELETE",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ prefixes: paths }) });
    if (!removed.ok) throw new RequestError(502, "Private audio cleanup will retry.");
    await sql`delete from memomind.audio_removals where path = any(${paths}::text[])`;
  }
  return reply(200, { ok: true });
}

async function workerRequest(req: Request, path: string) {
  const auth = /^Bearer ([0-9a-f]{64})$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!auth || !workerTokenHash || await digest(auth) !== workerTokenHash) {
    throw new RequestError(401, "Worker credentials required.");
  }
  if (path === "worker/speech-claim") return await takeSpeechJob(req);
  if (path === "worker/audio-sweep") return await sweepAudio();
  const speechJob = /^worker\/speech-complete\/([^/]+)$/.exec(path);
  if (speechJob) return await finishSpeechJob(req, identifier(speechJob[1]));
  if (path === "worker/claim") {
    const lease = crypto.randomUUID();
    const job = await sql.begin(async (tx) => {
      await tx`insert into memomind.worker_heartbeat (singleton, seen_at) values (true, now())
        on conflict (singleton) do update set seen_at = excluded.seen_at`;
      await tx`update memomind.review_jobs set status = 'failed', error = 'The review worker stopped before finishing.'
        where status = 'running' and lease_expires <= now() and attempts >= 3`;
      const [queued] = await tx`
        select j.id, j.source_digest, m.segments
        from memomind.review_jobs j join memomind.meetings m on m.owner = j.owner and m.id = j.meeting
        where j.status = 'queued' or (j.status = 'running' and j.lease_expires <= now() and j.attempts < 3)
        order by j.created limit 1 for update of j skip locked`;
      if (!queued) return null;
      if (queued.source_digest !== await digest(JSON.stringify(queued.segments))) {
        await tx`update memomind.review_jobs set status = 'failed', error = 'The transcript changed. Generate a new review.'
          where id = ${queued.id}`;
        return null;
      }
      await tx`update memomind.review_jobs set status = 'running', attempts = attempts + 1,
        lease = ${lease}, lease_expires = now() + interval '6 minutes' where id = ${queued.id}`;
      return { id: queued.id, lease, segments: queued.segments };
    });
    return reply(200, { job });
  }
  const match = /^worker\/complete\/([^/]+)$/.exec(path);
  if (!match) throw new RequestError(404, "That route was not found.");
  const id = identifier(match[1]);
  const body = await input(req, 256 * 1024);
  const lease = identifier(body.lease);
  const result = body.result as { format?: unknown; sections?: unknown; comparisons?: unknown } | undefined;
  if (!result || result.format !== 3 || !Array.isArray(result.sections) || !Array.isArray(result.comparisons)) {
    throw new RequestError(422, "Invalid review result.");
  }
  await sql.begin(async (tx) => {
    const [job] = await tx`select j.id, j.owner, j.meeting, j.source_digest, m.segments
      from memomind.review_jobs j join memomind.meetings m on m.owner = j.owner and m.id = j.meeting
      where j.id = ${id} and j.lease = ${lease} and j.lease_expires > now() and j.status = 'running'
      for update of j, m`;
    if (!job) throw new RequestError(409, "This review job is no longer assigned.");
    if (job.source_digest !== await digest(JSON.stringify(job.segments))) {
      await tx`update memomind.review_jobs set status = 'failed', error = 'The transcript changed. Generate a new review.'
        where id = ${id}`;
      return;
    }
    await tx`insert into memomind.agent_reviews (meeting, owner, source_digest, result)
      values (${job.meeting}, ${job.owner}, ${job.source_digest}, ${JSON.stringify(result)}::text::jsonb)
      on conflict (meeting) do update set source_digest = excluded.source_digest, result = excluded.result`;
    await tx`update memomind.review_jobs set status = 'complete', lease = null, lease_expires = null, error = null
      where id = ${id}`;
  });
  return reply(200, { ok: true });
}

async function handle(req: Request) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/(?:functions\/v1\/)?memomind(?:\/|$)/, "");
  const method = req.method;
  if (method === "POST" && path.startsWith("worker/")) return await workerRequest(req, path);
  if (method !== "GET" && method !== "HEAD" && req.headers.get("origin") !== website) {
    throw new RequestError(403, "Open MemoMind from its configured address.");
  }
  if (path === "session" && method === "GET") {
    return reply(200, { user: await authenticatedUser(req), hosted: true });
  }
  if (method === "POST" && (path === "signup" || path === "login")) return await signupOrLogin(req, path === "signup");
  if (method === "POST" && path === "auth/resend-confirmation") return await resendConfirmation(req);
  const user = await authenticatedUser(req);
  if (!user) throw new RequestError(401, "Sign in to access your workspace.");
  const owner = user.id;

  if (path === "logout" && method === "POST") {
    await authRequest("logout?scope=local", { method: "POST" }, token(req));
    return reply(200, { ok: true }, { "set-cookie": sessionCookie("", 0) });
  }
  if (path === "workspace" && method === "GET") return reply(200, await workspace(owner));
  if (path === "health" && method === "GET") {
    const health = await workerHealth();
    return reply(200, { status: "ok", database: "supabase", speech: health.ready ? "ready" : "offline",
      detailed: health.detailed, voice: health.ready });
  }
  if (path === "consent" && method === "POST") return await captureConsent(req, owner);
  if (path === "live-caption" && method === "POST") return await queueCaption(req, owner, url.searchParams);
  if (path === "audio-uploads" && method === "POST") return await prepareSpeechUpload(req, owner);
  const upload = /^audio-uploads\/([^/]+)$/.exec(path);
  if (upload && method === "POST") return await submitSpeechUpload(owner, identifier(upload[1]));
  const audioJob = /^speech-jobs\/([^/]+)$/.exec(path);
  if (audioJob && method === "GET") return await speechStatus(owner, identifier(audioJob[1]));
  if (path === "voice" && method === "DELETE") {
    await sql.begin(async (tx) => {
      const cancelled = await tx`update memomind.speech_jobs set status = 'failed', lease = null,
          result = '{"error":"Voice enrollment cancelled."}'::jsonb
        where owner = ${owner} and kind = 'enroll' and status in ('uploading','queued','running') returning paths`;
      for (const job of cancelled) {
        for (const path of job.paths) await tx`insert into memomind.audio_removals (path) values (${path}) on conflict do nothing`;
      }
      await tx`update memomind.advisers set voice_profile = null where id = ${owner}`;
      await tx`insert into memomind.audit (owner, event) values (${owner}, 'Voice profile deleted')`;
    });
    return reply(200, { ok: true });
  }
  if (path === "meetings" && method === "POST") return await createMeeting(req, owner);
  const job = /^jobs\/([^/]+)$/.exec(path);
  if (job && method === "GET") return await reviewStatus(owner, identifier(job[1]));
  const followup = /^actions\/([^/]+)\/approve$/.exec(path);
  if (followup && method === "POST") return await approveFollowup(req, owner, identifier(followup[1]));
  const match = /^meetings\/([^/]+)(?:\/(audio|review|delete-intent|export|agentic-review|reprocess|recognize-speakers))?$/.exec(path);
  if (match) {
    const meeting = identifier(match[1]);
    const action = match[2];
    if (!action && method === "GET") return reply(200, await detail(owner, meeting));
    if (!action && method === "DELETE") return await deleteMeeting(req, owner, meeting);
    if (action === "audio" && (method === "GET" || method === "HEAD")) return await playRecording(req, owner, meeting);
    if (action === "reprocess" && method === "POST") return await queueSpeechRetry(req, owner, meeting, "reprocess");
    if (action === "recognize-speakers" && method === "POST") return await queueSpeechRetry(req, owner, meeting, "recognize");
    if (action === "review" && method === "POST") return await saveReview(req, owner, meeting);
    if (action === "delete-intent" && method === "POST") return await deleteIntent(req, owner, meeting);
    if (action === "agentic-review" && method === "POST") return await queueReview(req, owner, meeting);
    if (action === "export" && method === "GET") {
      const current = await detail(owner, meeting);
      const versions = await sql`select version, created, digest, note, segments from memomind.versions
        where owner = ${owner} and meeting = ${meeting} order by version`;
      if (!versions.length) throw new RequestError(409, "Approve a record before exporting it.");
      await sql`insert into memomind.audit (owner, event, ref) values (${owner}, 'Evidence exported', ${meeting})`;
      const { segments: _segments, actions: _actions, draftNote: _draftNote, agentReview: _review,
        agentReviewStale: _stale, ...source } = current;
      return reply(200, { ...source, versions }, {
        "content-disposition": 'attachment; filename="memomind-evidence.json"',
      });
    }
  }
  if (path === "clients" && method === "POST") {
    const body = await input(req);
    const name = text(body.name, 100);
    const email = text(body.email, 254, false);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RequestError(422, "Enter a valid email.");
    const id = await sql.begin(async (tx) => {
      const [client] = await tx`insert into memomind.households (owner, name, email)
        values (${owner}, ${name}, ${email}) returning id`;
      await tx`insert into memomind.audit (owner, event, ref) values (${owner}, 'Household created', ${client.id})`;
      return client.id;
    });
    return reply(201, { id });
  }
  if (path === "resources" && method === "POST") {
    const body = await input(req);
    const title = text(body.title, 160);
    const link = youtube(text(body.url, 2048));
    if (!link) throw new RequestError(422, "Enter a direct HTTPS YouTube video link.");
    await sql`insert into memomind.video_resources (owner, title, url) values (${owner}, ${title}, ${link})`;
    return reply(201, { title, url: link });
  }
  if (path === "password" && method === "POST") {
    const body = await input(req);
    const current = password(body.currentPassword);
    const next = password(body.newPassword);
    if (current === next) throw new RequestError(422, "Choose a different password.");
    const checked = await authRequest("token?grant_type=password", {
      method: "POST", body: JSON.stringify({ email: user.email, password: current }),
    });
    if (checked.status === 429) throw new RequestError(429, "Wait a minute before trying again.");
    if (!checked.ok) throw new RequestError(401, "Current password is incorrect.");
    const session = await checked.json();
    const changed = await authRequest("user", { method: "PUT", body: JSON.stringify({ password: next }) }, session.access_token);
    if (!changed.ok) {
      await authRequest("logout?scope=local", { method: "POST" }, session.access_token);
      throw new RequestError(422, "Could not update the password.");
    }
    await authRequest("logout?scope=global", { method: "POST" }, session.access_token);
    await sql`insert into memomind.audit (owner, event) values (${owner}, 'Password changed')`;
    return reply(200, { ok: true }, { "set-cookie": sessionCookie("", 0) });
  }
  throw new RequestError(404, "That route was not found.");
}

Deno.serve(async (req) => {
  try {
    return await handle(req);
  } catch (error) {
    if (error instanceof RequestError) {
      return reply(error.status, { error: error.message, code: error.code },
        error.retryAfter === undefined ? {} : { "retry-after": String(error.retryAfter) });
    }
    console.error("MemoMind request failed", error instanceof Error ? error.name : "Unknown error", error instanceof Error && "code" in error ? error.code : "");
    return reply(500, { error: "MemoMind could not complete this request." });
  }
});
