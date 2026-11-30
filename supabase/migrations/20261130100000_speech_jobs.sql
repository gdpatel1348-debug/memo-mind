update storage.buckets set file_size_limit = 20971520
where id = 'memomind-recordings';

alter table memomind.worker_heartbeat add column speech_seen_at timestamptz;
alter table memomind.worker_heartbeat add column detailed_speech boolean not null default false;
alter table memomind.meetings add column audio_type text;
create trigger preserve_audio_type before update of audio_type on memomind.meetings
  for each row execute procedure memomind.reject_evidence_change();

create table memomind.speech_jobs (
  id uuid primary key,
  owner uuid not null references memomind.advisers(id),
  kind text not null check (kind in ('caption','enroll','meeting','reprocess','recognize')),
  status text not null check (status in ('uploading','queued','running','complete','failed')),
  args jsonb not null,
  paths text[] not null default '{}',
  pcm text,
  result jsonb,
  lease uuid,
  lease_until timestamptz,
  attempts integer not null default 0,
  created timestamptz not null default now(),
  expires timestamptz not null default (now() + interval '125 minutes')
);
create index speech_jobs_claim on memomind.speech_jobs(kind,status,created);
create index speech_jobs_owner on memomind.speech_jobs(owner,created);
create index speech_jobs_expiry on memomind.speech_jobs(expires);
alter table memomind.speech_jobs enable row level security;
grant select, insert, update, delete on memomind.speech_jobs to service_role;

create table memomind.audio_removals (
  path text primary key,
  delete_after timestamptz not null default now()
);
alter table memomind.audio_removals enable row level security;
grant select, insert, update, delete on memomind.audio_removals to service_role;
