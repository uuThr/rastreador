-- Link de leitura: uma chave aleatória no perfil dá acesso SÓ DE LEITURA às atividades do dono,
-- por meio de uma função que devolve só as colunas permitidas (nada do trajeto do GPS).
-- Revogar = apagar ou trocar a chave.

alter table public.profile
  add column if not exists weight_kg   real check (weight_kg is null or (weight_kg between 20 and 300)),
  add column if not exists share_token text unique check (share_token is null or length(share_token) >= 32),
  add column if not exists share_tz    text;   -- fuso do celular de quem gerou o link (pra mostrar as horas certas)

create or replace function public.shared_activities(p_token text)
returns table (
  started_at timestamptz, mode smallint, duration_s integer, distance_m real,
  metrics jsonb, gps_dist real, source text, weight_kg real, tz text
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.started_at, s.mode, s.duration_s, s.distance_m,
         s.metrics - 'series' - 'sv' - 'gps',          -- séries pesadas e qualquer GPS ficam de fora
         nullif(s.gps ->> 'dist', '')::real,            -- só a distância medida pelo GPS, sem o trajeto
         s.source, p.weight_kg, p.share_tz
  from public.profile p
  join public.sessions s on s.user_id = p.user_id
  where p_token is not null and length(p_token) >= 32 and p.share_token = p_token
  order by s.started_at desc;
$$;

revoke all on function public.shared_activities(text) from public;
grant execute on function public.shared_activities(text) to anon, authenticated;
