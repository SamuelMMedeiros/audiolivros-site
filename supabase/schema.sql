-- Audiolivros — schema da conta (rodar no SQL Editor do Supabase).
--
-- O projeto é compartilhado com outro site do dono (plano gratuito
-- permite 2 projetos ativos), por isso tudo aqui é prefixado com
-- audiolivros_ e nada existente é alterado. Idempotente: pode rodar
-- de novo sem duplicar nem apagar dados.
--
-- Segurança: RLS ligado nas duas tabelas, policies só do dono,
-- nenhuma policy para anon, grants só para authenticated. A chave
-- publishable do site é pública por design; quem protege é o RLS.

create table if not exists public.audiolivros_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(coalesce(display_name, '')) <= 200),
  avatar_url text check (char_length(coalesce(avatar_url, '')) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.audiolivros_estatisticas_diarias (
  user_id uuid not null references auth.users (id) on delete cascade,
  dia date not null,
  segundos integer not null default 0 check (segundos >= 0 and segundos <= 86400),
  updated_at timestamptz not null default now(),
  primary key (user_id, dia)
);

alter table public.audiolivros_profiles enable row level security;
alter table public.audiolivros_estatisticas_diarias enable row level security;

revoke all on public.audiolivros_profiles from public, anon, authenticated;
revoke all on public.audiolivros_estatisticas_diarias from public, anon, authenticated;
grant select, insert, update on public.audiolivros_profiles to authenticated;
grant select, insert, update on public.audiolivros_estatisticas_diarias to authenticated;

drop policy if exists audiolivros_profiles_select_own on public.audiolivros_profiles;
create policy audiolivros_profiles_select_own
  on public.audiolivros_profiles for select to authenticated
  using (auth.uid() = id);

drop policy if exists audiolivros_profiles_insert_own on public.audiolivros_profiles;
create policy audiolivros_profiles_insert_own
  on public.audiolivros_profiles for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists audiolivros_profiles_update_own on public.audiolivros_profiles;
create policy audiolivros_profiles_update_own
  on public.audiolivros_profiles for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop policy if exists audiolivros_estatisticas_select_own on public.audiolivros_estatisticas_diarias;
create policy audiolivros_estatisticas_select_own
  on public.audiolivros_estatisticas_diarias for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists audiolivros_estatisticas_insert_own on public.audiolivros_estatisticas_diarias;
create policy audiolivros_estatisticas_insert_own
  on public.audiolivros_estatisticas_diarias for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists audiolivros_estatisticas_update_own on public.audiolivros_estatisticas_diarias;
create policy audiolivros_estatisticas_update_own
  on public.audiolivros_estatisticas_diarias for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Sem trigger em auth.users: o projeto é compartilhado com outro
-- site, e perfil do Audiolivros só nasce no primeiro uso daqui
-- (upsert autenticado do próprio usuário, policies acima).

-- Mescla estatísticas locais na conta pelo MAIOR valor de cada dia
-- (reenviar o mesmo dia nunca dobra nem diminui o tempo ouvido).
-- Entrada: [{"dia":"2026-12-22","segundos":1800}, ...]
create or replace function public.audiolivros_mesclar_estatisticas(linhas jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'sem sessão';
  end if;
  if jsonb_typeof(coalesce(linhas, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(linhas, '[]'::jsonb)) > 4000 then
    raise exception 'lote inválido';
  end if;
  insert into public.audiolivros_estatisticas_diarias (user_id, dia, segundos, updated_at)
  select auth.uid(),
         (item ->> 'dia')::date,
         least(86400, greatest(0, coalesce((item ->> 'segundos')::integer, 0))),
         now()
  from jsonb_array_elements(coalesce(linhas, '[]'::jsonb)) as item
  where (item ->> 'dia') ~ '^\d{4}-\d{2}-\d{2}$'
    and (item ->> 'dia')::date between date '2000-01-01' and current_date + 1
  on conflict (user_id, dia) do update
    set segundos = greatest(
          public.audiolivros_estatisticas_diarias.segundos,
          excluded.segundos),
        updated_at = now();
end;
$$;

revoke all on function public.audiolivros_mesclar_estatisticas(jsonb) from public, anon;
grant execute on function public.audiolivros_mesclar_estatisticas(jsonb) to authenticated;
