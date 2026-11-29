-- Candy Crepas — actualización de la tabla en línea (v6)
-- Córrelo UNA vez en Supabase → SQL Editor → Run (después de supabase-v5.sql).
-- Duelos (jugar con amigos): cada jugador sube una fila al terminar un duelo
-- (ganó, empató o perdió). La pestaña "⚔️ Duelos" de la tabla cuenta las victorias.

create table if not exists public.duelos (
  id bigint generated always as identity primary key,
  envio uuid not null unique,              -- lo genera el juego: evita duplicados al reintentar
  jugador_id uuid not null,
  nombre text not null check (char_length(nombre) between 1 and 20),
  resultado text not null check (resultado in ('gano', 'empate', 'perdio')),
  modo text not null check (modo in ('dinero', 'puntos')),
  personaje jsonb check (personaje is null or octet_length(personaje::text) <= 3000),
  creado timestamptz not null default now()
);
create index if not exists duelos_jugador on public.duelos (jugador_id);

alter table public.duelos enable row level security;
drop policy if exists "todos leen" on public.duelos;
drop policy if exists "todos suben" on public.duelos;
create policy "todos leen" on public.duelos for select to anon, authenticated using (true);
create policy "todos suben" on public.duelos for insert to anon, authenticated with check (true);
revoke update, delete, truncate on public.duelos from anon, authenticated;

-- Victorias por jugador (con su carita más nueva)
create or replace view public.tabla_duelos with (security_invoker = true) as
select
  t.jugador_id, t.nombre, t.victorias, t.duelos,
  coalesce((select c.personaje from public.caras c where c.jugador_id = t.jugador_id order by c.creado desc limit 1), t.personaje) as personaje
from (
  select
    jugador_id,
    (array_agg(nombre order by creado desc))[1] as nombre,
    (count(*) filter (where resultado = 'gano'))::int as victorias,
    count(*)::int as duelos,
    (array_agg(personaje order by creado desc) filter (where personaje is not null))[1] as personaje
  from public.duelos
  group by jugador_id
) t;
grant select on public.tabla_duelos to anon, authenticated;
