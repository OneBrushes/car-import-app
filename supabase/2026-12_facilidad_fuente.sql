-- De dónde viene la facilidad de venta de cada coche (Guardados por Claude). Un recálculo sin datos ya no borra la que valoró
-- Claude al guardar el coche ni la que pusiste a mano.
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
-- Para deshacerlo: alter table public.coches_claude drop column if exists facilidad_venta_fuente;
--
--   · facilidad_venta_fuente: «claude» (al guardar el coche), «manual» (en la app) o «recalculo» (días publicado de Wallapop).
--     El recálculo la sobrescribe cuando tiene datos (sea de quien sea); sin datos, deja la que hubiera.
--   · Los coches que ya tienen facilidad: «recalculo» si su motivo es el que escribe el recálculo; si no, «claude».
--
-- Antes de cambiar nada, copia de seguridad de coches_claude en el esquema «copias» (no se ve desde la app ni desde la API).
-- Si se repite el script, la copia no se vuelve a hacer (se queda la primera).
begin;

create schema if not exists copias;
revoke all on schema copias from public, anon, authenticated;
create table if not exists copias.coches_claude_2026_12_11 as table public.coches_claude;

alter table public.coches_claude add column if not exists facilidad_venta_fuente text
  check (facilidad_venta_fuente is null or facilidad_venta_fuente in ('claude', 'manual', 'recalculo'));

update public.coches_claude
set facilidad_venta_fuente = case
  when coalesce(btrim(facilidad_venta_motivo), '') = ''
    or facilidad_venta_motivo ~* '^(Los comparables llevan|Días publicado|Sin datos suficientes|Estimada con pocos datos)' then 'recalculo'
  else 'claude'
end
where facilidad_venta is not null and facilidad_venta_fuente is null;

comment on column public.coches_claude.facilidad_venta_fuente is
  'De dónde viene facilidad_venta: claude, manual o recalculo. Sin datos, el recálculo deja la que hubiera';

commit;

notify pgrst, 'reload schema';
