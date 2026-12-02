-- Equipamiento en el precio de venta en España (fase 1: texto + chips manuales + niveles A/B/C)
-- ANTES DE EJECUTARLO: haz una copia de seguridad de coches_claude (Supabase → Table editor → coches_claude → Export → CSV,
-- o Database → Backups). Este script solo AÑADE columnas y tablas; no cambia ni borra datos que ya existan.
begin;

-- 1. Coches: equipamiento leído del anuncio, corrección a mano y lo que hizo el último recálculo -------------------------
alter table public.coches_claude
  add column if not exists equipamiento jsonb,          -- { valores: {techo_panoramico: true|false|null…}, fuente, origen, fecha }
  add column if not exists equipamiento_manual jsonb,   -- lo corregido a mano (app o MCP): manda sobre lo leído
  add column if not exists ajuste_equipamiento jsonb;   -- último recálculo: nivel A/B/C, nº con el mismo equipamiento, ajuste por extra…

-- 2. Comparables: su equipamiento y el ajuste aplicado -------------------------------------------------------------------
alter table public.comparables_espana
  add column if not exists equipamiento jsonb,
  add column if not exists ajuste_equipamiento numeric;

-- 3. Precio nuevo de cada extra (editable; se puede sobrescribir por marca o por marca + modelo) -------------------------
create table if not exists public.extras_precios (
  id bigint generated always as identity primary key,
  extra text not null,              -- techo_panoramico | cuero | asientos_cubo | head_up | matrix_led | sonido_premium | …
  marca text,                       -- null = todas
  modelo text,                      -- null = todos los de la marca
  precio_nuevo numeric not null check (precio_nuevo >= 0),
  updated_at timestamptz not null default now()
);
create unique index if not exists extras_precios_un on public.extras_precios (extra, (coalesce(lower(marca), '')), (coalesce(lower(modelo), '')));

insert into public.extras_precios (extra, precio_nuevo) values
  ('techo_panoramico', 1100), ('cuero', 1500), ('asientos_cubo', 1800), ('head_up', 700), ('matrix_led', 1000),
  ('sonido_premium', 800), ('suspension_adaptativa', 900), ('camara_360', 700), ('acc', 600), ('gancho', 700),
  ('paquete_performance', 1500), ('llantas_19_mas', 600)
on conflict do nothing;

-- 4. Caché del equipamiento leído de la ficha de los comparables (AutoScout24.es) ----------------------------------------
create table if not exists public.comparables_equipamiento (
  clave text primary key,           -- autoscout24:<id>
  valores jsonb not null,
  fuente jsonb,
  completo boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists comparables_equipamiento_created_idx on public.comparables_equipamiento(created_at);

-- 5. Permisos: precios de los extras editables desde la app (cuenta dueña); la caché, solo el Worker -----------------------
alter table public.extras_precios enable row level security;
alter table public.comparables_equipamiento enable row level security;
drop policy if exists "extras_precios_owner" on public.extras_precios;
create policy "extras_precios_owner" on public.extras_precios for all to authenticated
  using (public.is_claude_owner()) with check (public.is_claude_owner());

commit;
