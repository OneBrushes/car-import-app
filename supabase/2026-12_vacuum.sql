-- VACUUM ANALYZE de las tablas principales (13/12/2026). Ejecutar de noche, cuando no haya recálculos.
-- En Supabase → SQL Editor: selecciona UNA línea y pulsa «Run» (o Ctrl+Enter con la línea seleccionada), y así una a una.
-- VACUUM no se puede ejecutar junto con otras sentencias: si lanzas todo el archivo de golpe da el error
-- «VACUUM cannot run inside a transaction block».
-- No bloquea la app (no es VACUUM FULL): limpia las filas muertas y actualiza las estadísticas. Primero las más movidas.

vacuum (analyze) public.comparables_espana;
vacuum (analyze) public.busquedas_cache;
vacuum (analyze) public.coches_claude;
vacuum (analyze) public.precio_venta_historial;
vacuum (analyze) public.recalculos_cola;
vacuum (analyze) public.revisiones_anuncios;
vacuum (analyze) public.contactos_claude;
vacuum (analyze) public.clasificaciones_cache;
vacuum (analyze) public.comparables_equipamiento;
vacuum (analyze) public.fotos_analisis_cache;
vacuum (analyze) public.ia_pendientes;
vacuum (analyze) public.ia_uso;
vacuum (analyze) public.mcp_logs;
