-- Diagnóstico del Disk IO (solo lee: no cambia nada). Supabase → SQL Editor: ejecuta cada bloque por separado y copia el resultado.

-- 1) Consultas que más disco leen y escriben (desde el último reinicio de estadísticas)
select
  left(regexp_replace(query, '\s+', ' ', 'g'), 160) as consulta,
  calls as veces,
  shared_blks_read  * 8 / 1024 as mb_leidos_disco,
  shared_blks_written * 8 / 1024 as mb_escritos,
  shared_blks_dirtied * 8 / 1024 as mb_modificados,
  wal_bytes / 1024 / 1024 as mb_wal,
  round(total_exec_time::numeric / 1000, 1) as segundos
from extensions.pg_stat_statements
order by shared_blks_dirtied + shared_blks_written + shared_blks_read desc
limit 25;

-- 2) Escrituras y filas muertas por tabla (lo que más cambia y lo que tiene que limpiar el autovacuum)
select relname as tabla, n_tup_ins as insertadas, n_tup_upd as actualizadas, n_tup_hot_upd as act_hot, n_tup_del as borradas,
       n_live_tup as vivas, n_dead_tup as muertas, last_autovacuum, last_autoanalyze,
       pg_size_pretty(pg_total_relation_size(relid)) as tamano_total
from pg_stat_user_tables
where schemaname = 'public'
order by n_tup_ins + n_tup_upd + n_tup_del desc
limit 20;

-- 3) Índices de las tablas de coches, comparables e historial (para ver si falta alguno o alguno no se usa)
select t.relname as tabla, i.relname as indice, s.idx_scan as usos, pg_size_pretty(pg_relation_size(i.oid)) as tamano,
       pg_get_indexdef(i.oid) as definicion
from pg_index x
join pg_class i on i.oid = x.indexrelid
join pg_class t on t.oid = x.indrelid
join pg_stat_user_indexes s on s.indexrelid = i.oid
where t.relname in ('coches_claude', 'comparables_espana', 'precio_venta_historial', 'busquedas_cache', 'contactos_claude',
                    'revisiones_anuncios', 'recalculos_cola', 'clasificaciones_cache', 'comparables_equipamiento', 'mcp_logs')
order by t.relname, i.relname;
