-- Совет трёх: durable discussions and messages
create extension if not exists pgcrypto;

create table if not exists public.discussions (
  id uuid primary key default gen_random_uuid(),
  owner_token uuid not null,
  title text not null,
  status text not null default 'active' check (status in ('active','finished','paused','error')),
  next_model integer not null default 0 check (next_model between 0 and 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists discussions_owner_updated_idx
  on public.discussions(owner_token, updated_at desc);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  discussion_id uuid not null references public.discussions(id) on delete cascade,
  role text not null check (role in ('user','assistant','system')),
  model text,
  target text not null default 'all' check (target in ('all','gemini','groq','openrouter')),
  content text not null check (char_length(content) between 1 and 12000),
  created_at timestamptz not null default now()
);

create index if not exists messages_discussion_created_idx
  on public.messages(discussion_id, created_at asc);

alter table public.discussions enable row level security;
alter table public.messages enable row level security;

-- The app accesses these tables only from its backend using the service-role key.
-- Do not expose the service-role key in the browser or add public RLS policies.
