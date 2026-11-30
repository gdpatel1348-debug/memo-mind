create schema memomind;
revoke all on schema memomind from public, anon, authenticated;
grant usage on schema memomind to service_role;

create table memomind.advisers (
  id uuid primary key references auth.users(id) on delete cascade,
  voice_profile bytea
);

create table memomind.households (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references memomind.advisers(id),
  name text not null check (length(trim(name)) between 1 and 100),
  email text not null default '',
  unique (owner, id)
);

create table memomind.capture_consents (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null,
  household uuid not null,
  recorded_at timestamptz not null default now(),
  used_at timestamptz,
  foreign key (owner, household) references memomind.households(owner, id),
  unique (owner, household, id)
);

create table memomind.meetings (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null,
  household uuid not null,
  consent_id uuid,
  client_name text,
  title text not null check (length(trim(title)) between 1 and 160),
  channel text not null check (channel in ('In person', 'Online', 'Phone', 'Import', 'Manual')),
  created timestamptz not null default now(),
  consent_recorded_at timestamptz not null,
  status text not null default 'review' check (status in ('review', 'approved')),
  revision integer not null default 1 check (revision >= 1),
  digest text not null,
  segments jsonb not null default '[]'::jsonb check (jsonb_typeof(segments) = 'array'),
  audio_path text,
  speech_spans jsonb not null default '[]'::jsonb,
  draft_note text,
  foreign key (owner, household) references memomind.households(owner, id),
  foreign key (owner, household, consent_id) references memomind.capture_consents(owner, household, id),
  check (audio_path is null or audio_path = owner::text || '/' || id::text),
  unique (owner, id),
  unique (consent_id)
);

create table memomind.sources (
  meeting uuid primary key,
  owner uuid not null,
  segments jsonb not null check (jsonb_typeof(segments) = 'array'),
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade
);

create table memomind.versions (
  meeting uuid not null,
  version integer not null check (version >= 1),
  owner uuid not null,
  created timestamptz not null default now(),
  digest text not null,
  note text not null,
  segments jsonb not null check (jsonb_typeof(segments) = 'array'),
  primary key (meeting, version),
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade
);

create table memomind.audit (
  id bigint generated always as identity primary key,
  owner uuid not null references memomind.advisers(id),
  event text not null,
  ref uuid,
  reason text,
  created timestamptz not null default now()
);

create table memomind.followups (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null,
  meeting uuid not null,
  kind text not null check (kind in ('video', 'email')),
  subject text not null,
  body text not null,
  url text not null default '',
  status text not null default 'draft' check (status in ('draft', 'approved', 'superseded')),
  source text not null,
  created timestamptz not null default now(),
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade
);

create table memomind.video_resources (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references memomind.advisers(id),
  title text not null,
  url text not null
);

create table memomind.agent_reviews (
  meeting uuid primary key,
  owner uuid not null,
  source_digest text not null,
  result jsonb not null,
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade
);

create table memomind.delete_intents (
  token_hash bytea primary key,
  owner uuid not null,
  meeting uuid not null,
  revision integer not null,
  expires timestamptz not null,
  foreign key (owner, meeting) references memomind.meetings(owner, id) on delete cascade
);

create index meetings_owner_created on memomind.meetings(owner, created desc);
create index audit_owner_newest on memomind.audit(owner, id desc);
create index followups_owner_created on memomind.followups(owner, created desc);
create index delete_intents_expiry on memomind.delete_intents(expires);

create function memomind.reject_evidence_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Source evidence is immutable';
end;
$$;

create trigger preserve_meeting_source
  before update of owner, household, consent_id, consent_recorded_at, digest, audio_path
  on memomind.meetings for each row execute procedure memomind.reject_evidence_change();

create trigger preserve_original
  before update on memomind.sources
  for each row execute procedure memomind.reject_evidence_change();

create trigger preserve_approved_version
  before update on memomind.versions
  for each row execute procedure memomind.reject_evidence_change();

create trigger preserve_audit
  before update or delete on memomind.audit
  for each row execute procedure memomind.reject_evidence_change();

alter table memomind.advisers enable row level security;
alter table memomind.households enable row level security;
alter table memomind.capture_consents enable row level security;
alter table memomind.meetings enable row level security;
alter table memomind.sources enable row level security;
alter table memomind.versions enable row level security;
alter table memomind.audit enable row level security;
alter table memomind.followups enable row level security;
alter table memomind.video_resources enable row level security;
alter table memomind.agent_reviews enable row level security;
alter table memomind.delete_intents enable row level security;

grant select, insert, update, delete on all tables in schema memomind to service_role;
grant usage on all sequences in schema memomind to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('memomind-recordings', 'memomind-recordings', false, 16777244, array['application/octet-stream']);
