-- Coches a la venta en la web (www.nordrivecars.com/coches) y solicitudes de información de cada coche.
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin problema.
--
-- La web NO lee estas tablas directamente: pasa por el Worker nordrive-mcp (/api/web/coches y /api/web/solicitud),
-- que solo devuelve los coches publicados y solo los datos públicos (nunca precio de compra, gastos ni documentos).

-- 1) Comprados: publicar en la web, precio de venta y texto del anuncio
alter table public.inventory_cars add column if not exists publicado_web boolean not null default false;
alter table public.inventory_cars add column if not exists precio_web numeric;
alter table public.inventory_cars add column if not exists descripcion_web text;
alter table public.inventory_cars add column if not exists publicado_web_en timestamptz;
create index if not exists inventory_cars_publicado_web_idx on public.inventory_cars (publicado_web) where publicado_web;

-- 2) Solicitudes de información que llegan desde la web, enlazadas al coche
create table if not exists public.solicitudes_coche (
    id uuid primary key default gen_random_uuid(),
    comprado_id uuid not null references public.inventory_cars(id) on delete cascade,
    nombre text not null,
    email text,
    telefono text,
    mensaje text,
    estado text not null default 'nueva' check (estado in ('nueva', 'atendida', 'descartada')),
    origen text not null default 'web',
    ip_hash text,
    creado_en timestamptz not null default now()
);
create index if not exists solicitudes_coche_comprado_idx on public.solicitudes_coche (comprado_id, creado_en desc);
create index if not exists solicitudes_coche_reciente_idx on public.solicitudes_coche (creado_en desc);

-- 3) RLS: el equipo ve y gestiona las solicitudes de los coches que puede ver (reglas de inventory_cars).
--    Las inserta el Worker con la clave de servicio: desde fuera nadie puede leerlas ni escribirlas.
alter table public.solicitudes_coche enable row level security;
drop policy if exists "solicitudes_coche_select" on public.solicitudes_coche;
drop policy if exists "solicitudes_coche_update" on public.solicitudes_coche;
drop policy if exists "solicitudes_coche_delete" on public.solicitudes_coche;
create policy "solicitudes_coche_select" on public.solicitudes_coche for select to authenticated
  using (public.is_active_user() and exists (select 1 from public.inventory_cars c where c.id = solicitudes_coche.comprado_id));
create policy "solicitudes_coche_update" on public.solicitudes_coche for update to authenticated
  using (public.is_active_user() and exists (select 1 from public.inventory_cars c where c.id = solicitudes_coche.comprado_id));
create policy "solicitudes_coche_delete" on public.solicitudes_coche for delete to authenticated
  using (public.is_active_user() and exists (select 1 from public.inventory_cars c where c.id = solicitudes_coche.comprado_id));
