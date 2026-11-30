-- Espacio que ocupan los coches de Claude en la base de datos (para decir cuánto se ahorra al limpiar descartados y vendidos)
-- y marca de «coche compactado» (sin fotos o con fotos reducidas y solo los datos básicos). Lo usa workers/nordrive-mcp/src/limpieza.ts.
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
begin;

alter table public.coches_claude add column if not exists compactado_en timestamptz;

-- Bytes de esos coches y de todo lo que cuelga de ellos (comparables, historial de precios, revisiones, mensajes, cola)
create or replace function public.espacio_coches(ids uuid[])
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select
    coalesce((select sum(pg_column_size(c.*)) from public.coches_claude c where c.id = any(ids)), 0)
  + coalesce((select sum(pg_column_size(x.*)) from public.comparables_espana x where x.coche_id = any(ids)), 0)
  + coalesce((select sum(pg_column_size(x.*)) from public.precio_venta_historial x where x.coche_id = any(ids)), 0)
  + coalesce((select sum(pg_column_size(x.*)) from public.revisiones_anuncios x where x.coche_id = any(ids)), 0)
  + coalesce((select sum(pg_column_size(x.*)) from public.contactos_claude x where x.coche_id = any(ids)), 0)
  + coalesce((select sum(pg_column_size(x.*)) from public.recalculos_cola x where x.coche_id = any(ids)), 0)
$$;
revoke all on function public.espacio_coches(uuid[]) from public, anon, authenticated;
grant execute on function public.espacio_coches(uuid[]) to service_role;

commit;
