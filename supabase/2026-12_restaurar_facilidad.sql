-- Restaura la facilidad de venta (el número) que se perdió el 10-11/12/2026. Dos fallos:
--   1) Un recálculo sin datos la dejaba vacía.
--   2) Desde el despliegue del 11/12 por la tarde, cuando Claude la ponía (guardar_coche / actualizar_coche) y aún no
--      existía la columna facilidad_venta_fuente, el Worker reintentaba quitando también facilidad_venta: se guardaba el
--      motivo de Claude pero no el número.
-- El número anterior sale de la copia copias.coches_claude_2026_12_10 (la hizo 2026-12_dias_publicado.sql).
-- Ejecutar en Supabase → SQL Editor, en dos pasos.
--
-- PASO 1 (solo mira, no cambia nada): coches sin facilidad cuya copia del 10/12 sí tenía una de Claude o puesta a mano.
select c.id, c.marca, c.modelo, c.facilidad_venta_motivo as motivo_ahora,
       b.facilidad_venta as facilidad_antes, b.facilidad_venta_motivo as motivo_antes,
       (b.facilidad_venta_motivo is not distinct from c.facilidad_venta_motivo) as mismo_motivo
from public.coches_claude c
join copias.coches_claude_2026_12_10 b on b.id = c.id
where c.facilidad_venta is null
  and b.facilidad_venta is not null
  and coalesce(btrim(b.facilidad_venta_motivo), '') !~* '^(Los comparables llevan|Días publicado|Sin datos suficientes|Estimada con pocos datos)'
order by mismo_motivo desc, c.marca, c.modelo;

-- PASO 2 (aplica): quita los dos guiones de cada línea de abajo y ejecútalo SOLO si el paso 1 lista coches.
-- Pone el número y el motivo de la copia. Si ya ejecutaste 2026-12_facilidad_fuente.sql, quita también los guiones de la
-- línea de facilidad_venta_fuente.
-- begin;
-- update public.coches_claude c
-- set facilidad_venta = b.facilidad_venta,
--     facilidad_venta_motivo = b.facilidad_venta_motivo,
--     -- facilidad_venta_fuente = 'claude',
--     updated_at = now()
-- from copias.coches_claude_2026_12_10 b
-- where b.id = c.id
--   and c.facilidad_venta is null
--   and b.facilidad_venta is not null
--   and coalesce(btrim(b.facilidad_venta_motivo), '') !~* '^(Los comparables llevan|Días publicado|Sin datos suficientes|Estimada con pocos datos)';
-- commit;
--
-- Los coches que queden sin facilidad (no estaban en la copia o nunca la tuvieron) la reciben en el próximo recálculo:
-- ahora, con pocos datos, el recálculo da una estimada.
