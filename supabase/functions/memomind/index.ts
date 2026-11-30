import postgres from "npm:postgres@3.4.9";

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
  return { clients, meetings, actions, events };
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
    if (row.audio_path) throw new RequestError(409, "The recording needs to be removed before deleting this meeting.");
    const [token] = await tx`delete from memomind.delete_intents where token_hash = decode(${tokenHash}, 'hex')
      and owner = ${owner} and meeting = ${meeting} and revision = ${row.revision} and expires > now() returning meeting`;
    if (!token) throw new RequestError(422, "Confirm deletion in both steps before continuing.");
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

async function workerRequest(req: Request, path: string) {
  const auth = /^Bearer ([0-9a-f]{64})$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!auth || !workerTokenHash || await digest(auth) !== workerTokenHash) {
    throw new RequestError(401, "Worker credentials required.");
  }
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
  if (method !== "GET" && req.headers.get("origin") !== website) {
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
    return reply(200, { status: "ok", database: "supabase", speech: "setup", detailed: false, voice: false });
  }
  if (path === "meetings" && method === "POST") return await createMeeting(req, owner);
  const job = /^jobs\/([^/]+)$/.exec(path);
  if (job && method === "GET") return await reviewStatus(owner, identifier(job[1]));
  const followup = /^actions\/([^/]+)\/approve$/.exec(path);
  if (followup && method === "POST") return await approveFollowup(req, owner, identifier(followup[1]));
  const match = /^meetings\/([^/]+)(?:\/(review|delete-intent|export|agentic-review))?$/.exec(path);
  if (match) {
    const meeting = identifier(match[1]);
    const action = match[2];
    if (!action && method === "GET") return reply(200, await detail(owner, meeting));
    if (!action && method === "DELETE") return await deleteMeeting(req, owner, meeting);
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
