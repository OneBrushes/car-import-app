-- Precio de venta en España: particulares y profesionales por separado.
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada. Hasta que se ejecute, el recálculo funciona
-- igual pero sin guardar estas columnas.
--
--   · coches_claude.precios_vendedor y precio_venta_historial.precios_vendedor (jsonb):
--       { "base": "particulares" | "todos",
--         "particulares": { "n", "p25", "mediana" } | null,
--         "profesionales": { "n", "p25", "mediana" } | null,
--         "sin_saber": n }
--     Con 4 o más particulares el precio sale solo de ellos («base»: «particulares»); los profesionales quedan para comparar.
--   · comparables_espana.profesional (boolean, null = no se sabe) y comparables_espana.vendedor (nombre del concesionario).
--
-- Para deshacerlo:
--   alter table public.coches_claude drop column if exists precios_vendedor;
--   alter table public.precio_venta_historial drop column if exists precios_vendedor;
--   alter table public.comparables_espana drop column if exists profesional, drop column if exists vendedor;
--
-- Antes de cambiar nada, copia de seguridad de coches_claude en el esquema «copias» (no se ve desde la app ni desde la API).
-- Si se repite el script, la copia no se vuelve a hacer (se queda la primera).
begin;

create schema if not exists copias;
revoke all on schema copias from public, anon, authenticated;
create table if not exists copias.coches_claude_2026_12_11_vendedor as table public.coches_claude;

alter table public.coches_claude add column if not exists precios_vendedor jsonb;
alter table public.precio_venta_historial add column if not exists precios_vendedor jsonb;
alter table public.comparables_espana add column if not exists profesional boolean;
alter table public.comparables_espana add column if not exists vendedor text;

comment on column public.coches_claude.precios_vendedor is
  'Recálculo: p25 y mediana de particulares y de profesionales, y de quién sale el precio (base: particulares si hay 4 o más)';
comment on column public.comparables_espana.profesional is 'Vendedor profesional (true), particular (false) o no se sabe (null)';

commit;

notify pgrst, 'reload schema';
