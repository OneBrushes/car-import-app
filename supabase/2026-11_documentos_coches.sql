-- Documentos de los coches de Comprados (PDF, fotos, facturas).
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin problema.

-- 1) Bucket privado (máx. 20 MB por archivo; solo PDF e imágenes)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documentos-coches', 'documentos-coches', false, 20971520,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 2) Tabla
create table if not exists public.coche_documentos (
    id uuid primary key default gen_random_uuid(),
    comprado_id uuid not null references public.inventory_cars(id) on delete cascade,
    nombre text not null,
    tipo text not null default 'otro' check (tipo in ('viaje', 'tramites', 'factura', 'informe', 'otro')),
    ruta_storage text not null unique,
    tamano_bytes int,
    creado_en timestamptz not null default now()
);
create index if not exists coche_documentos_comprado_idx on public.coche_documentos (comprado_id);

-- 3) RLS: como car_expenses → quien puede ver el coche en Comprados (se aplican las reglas de inventory_cars)
alter table public.coche_documentos enable row level security;
drop policy if exists "coche_documentos_all" on public.coche_documentos;
create policy "coche_documentos_all" on public.coche_documentos for all to authenticated
  using (public.is_active_user() and exists (select 1 from public.inventory_cars c where c.id = coche_documentos.comprado_id))
  with check (public.is_active_user() and exists (select 1 from public.inventory_cars c where c.id = coche_documentos.comprado_id));

-- 4) Storage: la ruta empieza por el id del coche (36 caracteres), igual que car-documents
drop policy if exists "documentos_coches_select" on storage.objects;
drop policy if exists "documentos_coches_insert" on storage.objects;
drop policy if exists "documentos_coches_delete" on storage.objects;
create policy "documentos_coches_select" on storage.objects for select to authenticated
  using (bucket_id = 'documentos-coches' and public.is_active_user()
         and exists (select 1 from public.inventory_cars c where c.id::text = left(storage.objects.name, 36)));
create policy "documentos_coches_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'documentos-coches' and public.is_active_user()
              and exists (select 1 from public.inventory_cars c where c.id::text = left(storage.objects.name, 36)));
create policy "documentos_coches_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'documentos-coches' and public.is_active_user()
         and exists (select 1 from public.inventory_cars c where c.id::text = left(storage.objects.name, 36)));
