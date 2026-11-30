create table memomind.review_jobs (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null,
  meeting uuid not null,
  source_digest text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'complete', 'failed')),
  attempts integer not null default 0,
  lease uuid,
  lease_expires timestamptz,
  error text,
  created timestamptz not null default now(),
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade,
  unique (meeting, source_digest)
);

create index review_job_claim on memomind.review_jobs(status, created);

create table memomind.worker_heartbeat (
  singleton boolean primary key default true check (singleton),
  seen_at timestamptz not null
);

alter table memomind.review_jobs enable row level security;
alter table memomind.worker_heartbeat enable row level security;
grant select, insert, update, delete on memomind.review_jobs, memomind.worker_heartbeat to service_role;
