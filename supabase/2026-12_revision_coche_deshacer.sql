-- Deshace 2026-12_revision_coche.sql («Revisión del coche» y estado «negociacion»).
-- ⚠️ Borra TODAS las revisiones y la plantilla. Ejecutar en Supabase → SQL Editor.
-- Las fotos e informes del bucket «revisiones-coches» no se pueden borrar por SQL: vacía y borra el bucket desde
-- Supabase → Storage si ya no los quieres. Los PDF copiados a Documentos (coche_documentos) se quedan.
begin;

-- Coches en negociación vuelven a «contactado» y el CHECK queda como antes
update public.coches_claude set estado = 'contactado', updated_at = now() where estado = 'negociacion';
alter table public.coches_claude drop constraint if exists coches_claude_estado_check;
alter table public.coches_claude add constraint coches_claude_estado_check
  check (estado in ('candidato', 'nuevo', 'interesante', 'contactado', 'descartado', 'reservado', 'comprado', 'retirado'));

drop trigger if exists revisiones_coche_enlazar_comprado on public.inventory_cars;
drop function if exists public.revisiones_coche_enlazar_comprado();

drop policy if exists "revisiones_coches_select" on storage.objects;
drop policy if exists "revisiones_coches_insert" on storage.objects;
drop policy if exists "revisiones_coches_update" on storage.objects;
drop policy if exists "revisiones_coches_delete" on storage.objects;

drop table if exists public.revision_puntos;
drop table if exists public.revision_secciones;
drop table if exists public.revisiones_coche;
drop function if exists public.revisiones_coche_enlace();
drop function if exists public.revisiones_coche_huerfana();
drop table if exists public.revision_plantilla_puntos;
drop table if exists public.revision_plantilla_secciones;

commit;

notify pgrst, 'reload schema';
