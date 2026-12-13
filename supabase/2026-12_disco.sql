-- Menos Disk IO en Supabase (13/12/2026). Ejecutar una vez en Supabase → SQL Editor, DESPUÉS de publicar el Worker nuevo.
-- Se puede repetir sin romper nada. Hasta que se ejecute, el Worker funciona como antes (borra e inserta los comparables).
--
--   · comparables_espana.firma (text): huella de cada fila. El recálculo solo escribe los comparables nuevos o cambiados y
--     borra los que ya no salen; si salen los mismos que la vez anterior, no escribe nada.
--   · Índice único (coche_id, fuente, anuncio_id) en comparables_espana: para escribir solo las filas cambiadas (upsert).
--     Antes se quitan las filas repetidas de un mismo anuncio en un mismo coche (se queda la más reciente; copia en «copias»).
--   · Índice (coche_id) en recalculos_cola: «Recalcular» de un coche busca si ya está en la cola.
--   · busquedas_cache se vacía: la caché de páginas de los portales va ahora en Cloudflare KV (Postgres solo si KV se llena
--     un día). Es solo caché: lo que falte se vuelve a pedir al portal.
--
-- NO se crea índice en coches_claude.updated_at a propósito: cambia en cada escritura, así que el índice se reescribiría
-- siempre y Postgres no podría hacer actualizaciones HOT (más disco, no menos). Con ~900 filas, filtrar sin índice no cuesta.
-- coches_claude ya tiene índices para estado + fecha de creación, estado + última comprobación del anuncio y url (única);
-- comparables_espana y precio_venta_historial, para coche_id.
--
-- Para deshacerlo:
--   alter table public.comparables_espana drop column if exists firma;
--   drop index if exists public.comparables_espana_coche_anuncio_uidx;
--   drop index if exists public.recalculos_cola_coche_idx;
begin;

create schema if not exists copias;
revoke all on schema copias from public, anon, authenticated;

alter table public.comparables_espana add column if not exists firma text;

-- Repetidos (mismo coche y mismo anuncio): copia y se borran, menos el más reciente
create table if not exists copias.comparables_espana_repetidos_2026_12_13 as
  select c.* from public.comparables_espana c
  where exists (
    select 1 from public.comparables_espana d
    where d.coche_id = c.coche_id and d.fuente = c.fuente and d.anuncio_id = c.anuncio_id and d.id > c.id
  );
delete from public.comparables_espana c
using public.comparables_espana d
where d.coche_id = c.coche_id and d.fuente = c.fuente and d.anuncio_id = c.anuncio_id and d.id > c.id;

create unique index if not exists comparables_espana_coche_anuncio_uidx
  on public.comparables_espana (coche_id, fuente, anuncio_id);

create index if not exists recalculos_cola_coche_idx on public.recalculos_cola (coche_id);

comment on column public.comparables_espana.firma is 'Huella de la fila: el recálculo solo reescribe los comparables que cambian';

-- Caché de portales: ahora en Cloudflare KV
truncate table public.busquedas_cache;

commit;

analyze public.comparables_espana;
analyze public.recalculos_cola;

notify pgrst, 'reload schema';
