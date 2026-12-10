-- Deshace 2026-12_dias_publicado.sql: quita las columnas dias_publicado_n y portales_faltan de coches_claude.
-- La app sigue funcionando sin ellas (el recálculo guarda lo demás).
-- La copia de seguridad (copias.coches_claude_2026_12_10) NO se borra. Cuando ya no la quieras:
--   drop table copias.coches_claude_2026_12_10;
begin;

alter table public.coches_claude drop column if exists dias_publicado_n;
alter table public.coches_claude drop column if exists portales_faltan;
comment on column public.coches_claude.dias_publicado_mediana is null;

commit;

notify pgrst, 'reload schema';
