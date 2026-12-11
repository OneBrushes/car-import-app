-- Restaura la facilidad de venta que un recálculo dejó vacía (fallo del 10-11/12/2026: p. ej. el A35 6e1962a2).
-- Ejecutar en Supabase → SQL Editor, en dos pasos. La facilidad anterior sale de la copia copias.coches_claude_2026_12_10
-- (la hizo 2026-12_dias_publicado.sql): es el único historial con los valores.
--
-- PASO 1 (solo mira, no cambia nada): coches recalculados desde el 10/12 con la facilidad vacía que en la copia tenían
-- una facilidad de Claude o puesta a mano (motivo que no es el del recálculo).
select c.id, c.marca, c.modelo, c.fecha_recalculo,
       b.facilidad_venta as facilidad_antes, b.facilidad_venta_motivo as motivo_antes
from public.coches_claude c
join copias.coches_claude_2026_12_10 b on b.id = c.id
where c.fecha_recalculo >= '2026-12-10'
  and c.facilidad_venta is null
  and b.facilidad_venta is not null
  and coalesce(btrim(b.facilidad_venta_motivo), '') <> ''
  and b.facilidad_venta_motivo !~* '^(Los comparables llevan|Días publicado|Sin datos suficientes)';

-- PASO 2 (aplica): quita los dos guiones de cada línea de abajo y ejecútalo SOLO si el paso 1 lista coches.
-- begin;
-- update public.coches_claude c
-- set facilidad_venta = b.facilidad_venta,
--     facilidad_venta_motivo = b.facilidad_venta_motivo,
--     facilidad_venta_fuente = 'claude',
--     updated_at = now()
-- from copias.coches_claude_2026_12_10 b
-- where b.id = c.id
--   and c.fecha_recalculo >= '2026-12-10'
--   and c.facilidad_venta is null
--   and b.facilidad_venta is not null
--   and coalesce(btrim(b.facilidad_venta_motivo), '') <> ''
--   and b.facilidad_venta_motivo !~* '^(Los comparables llevan|Días publicado|Sin datos suficientes)';
-- commit;
