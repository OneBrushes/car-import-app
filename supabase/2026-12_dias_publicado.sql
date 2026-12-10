-- Días publicado fiables y portales que faltaron en el recálculo de venta en España (Guardados por Claude).
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
-- Para deshacerlo: 2026-12_dias_publicado_deshacer.sql
--
--   · dias_publicado_n: cuántos anuncios entran en dias_publicado_mediana (solo Wallapop: es la única fecha fiable;
--     coches.net la reinicia al renovar el anuncio y AutoScout24 no la da)
--   · portales_faltan: portales que no se pudieron consultar (bloqueo o error): el resultado está incompleto
--
-- Antes de cambiar nada, copia de seguridad de coches_claude en el esquema «copias» (no se ve desde la app ni desde la API).
-- Si se repite el script, la copia no se vuelve a hacer (se queda la primera).
begin;

create schema if not exists copias;
revoke all on schema copias from public, anon, authenticated;
create table if not exists copias.coches_claude_2026_12_10 as table public.coches_claude;

alter table public.coches_claude add column if not exists dias_publicado_n int
  check (dias_publicado_n is null or dias_publicado_n >= 0);
alter table public.coches_claude add column if not exists portales_faltan text[];

comment on column public.coches_claude.dias_publicado_mediana is
  'Días publicado (mediana) de los anuncios activos de Wallapop parecidos. No es tiempo de venta.';
comment on column public.coches_claude.dias_publicado_n is 'Anuncios (Wallapop, fecha fiable) que entran en dias_publicado_mediana';
comment on column public.coches_claude.portales_faltan is 'Portales que no se pudieron consultar en el último recálculo';

commit;

notify pgrst, 'reload schema';
