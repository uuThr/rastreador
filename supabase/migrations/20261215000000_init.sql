-- Rastreador: atividades, perfil (calibração da passada) e bucket privado do bruto.
-- Tudo protegido por RLS: cada usuário só enxerga o que é dele.

-- ---------------------------------------------------------------- sessions
create table if not exists public.sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  mode        smallint not null check (mode in (0, 1)),          -- 0 futebol, 1 corrida
  started_at  timestamptz not null,
  duration_s  integer not null default 0,
  distance_m  real,
  metrics     jsonb not null default '{}'::jsonb,                 -- objeto "a" da análise (sem o GPS)
  gps         jsonb,                                              -- trajeto / parciais / pace, se houver
  raw_path    text,                                               -- caminho no bucket "raw"
  source      text check (source in ('stick', 'ao vivo', 'stick+ao vivo')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint sessions_user_start_mode_key unique (user_id, started_at, mode)
);

create index if not exists sessions_user_started_idx on public.sessions (user_id, started_at desc);

create or replace function public.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sessions_touch on public.sessions;
create trigger sessions_touch before update on public.sessions
  for each row execute function public.touch_updated_at();

alter table public.sessions enable row level security;

drop policy if exists "sessions: ler as minhas" on public.sessions;
create policy "sessions: ler as minhas" on public.sessions
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "sessions: criar as minhas" on public.sessions;
create policy "sessions: criar as minhas" on public.sessions
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "sessions: alterar as minhas" on public.sessions;
create policy "sessions: alterar as minhas" on public.sessions
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "sessions: apagar as minhas" on public.sessions;
create policy "sessions: apagar as minhas" on public.sessions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------- profile
create table if not exists public.profile (
  user_id     uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  calib       real not null default 1.0 check (calib > 0),        -- fator da passada (GPS × estimativa)
  updated_at  timestamptz not null default now()
);

alter table public.profile enable row level security;

drop policy if exists "profile: ler o meu" on public.profile;
create policy "profile: ler o meu" on public.profile
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "profile: criar o meu" on public.profile;
create policy "profile: criar o meu" on public.profile
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists "profile: alterar o meu" on public.profile;
create policy "profile: alterar o meu" on public.profile
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------- storage: bruto (.r4)
-- Caminho: {user_id}/{started_at unix}-{arquivo}.r4
insert into storage.buckets (id, name, public)
values ('raw', 'raw', false)
on conflict (id) do nothing;

drop policy if exists "raw: ler os meus" on storage.objects;
create policy "raw: ler os meus" on storage.objects
  for select to authenticated
  using (bucket_id = 'raw' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "raw: enviar os meus" on storage.objects;
create policy "raw: enviar os meus" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'raw' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "raw: substituir os meus" on storage.objects;
create policy "raw: substituir os meus" on storage.objects
  for update to authenticated
  using (bucket_id = 'raw' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'raw' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "raw: apagar os meus" on storage.objects;
create policy "raw: apagar os meus" on storage.objects
  for delete to authenticated
  using (bucket_id = 'raw' and (storage.foldername(name))[1] = (select auth.uid())::text);
