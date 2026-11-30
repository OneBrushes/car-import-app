-- Precio de venta en España con comparables (Wallapop + AutoScout24.es) — lib/spain-prices y workers/nordrive-mcp/src/venta.ts
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
--
--  · coches_claude: carrocería, acabado, confianza y estadísticas de los comparables; de dónde sale el precio de venta
--    (claude / comparables / manual) y, si es manual, la propuesta pendiente de revisar (nunca se pisa tu precio).
--  · comparables_espana: los anuncios españoles del último recálculo de cada coche (usados y descartados, con el motivo).
--  · precio_venta_historial: cada recálculo y cada cambio de precio (nunca se sobrescribe sin dejar rastro).
--  · busquedas_cache (24 h) y clasificaciones_cache (por anuncio): para no repetir peticiones ni pagar dos veces la IA.
--  · recalculos_cola: cola de recálculos (botón, «Recalcular todos», coche nuevo, cada noche); la procesa el Worker cada minuto.
--  · ia_pendientes / ia_lotes: clasificaciones nocturnas por lotes (Message Batches, la mitad de precio).
--  · ia_uso: cada llamada a la IA con sus tokens y su coste.
-- La app solo LEE estas tablas (cuenta dueña); escribe el Worker con la clave de servicio.
begin;

-- 1. Columnas nuevas de coches_claude ---------------------------------------------------------------------------------
alter table public.coches_claude
  add column if not exists carroceria text,
  add column if not exists acabado text,
  add column if not exists traccion text,
  add column if not exists cambio text,
  add column if not exists precio_venta_fuente text,
  add column if not exists confianza_precio text,
  add column if not exists n_comparables integer,
  add column if not exists nivel_comparables smallint,
  add column if not exists comparables_p25 numeric,
  add column if not exists comparables_mediana numeric,
  add column if not exists comparables_p75 numeric,
  add column if not exists dias_publicado_mediana integer,
  add column if not exists resumen_comparables text,
  add column if not exists avisos_recalculo text,
  add column if not exists fecha_recalculo timestamptz,
  -- Precio manual: la propuesta de los comparables se guarda aquí y se marca para revisar
  add column if not exists precio_venta_propuesto numeric,
  add column if not exists beneficio_propuesto numeric,
  add column if not exists revisar_precio boolean not null default false;

alter table public.coches_claude drop constraint if exists coches_claude_precio_venta_fuente_check;
alter table public.coches_claude add constraint coches_claude_precio_venta_fuente_check
  check (precio_venta_fuente is null or precio_venta_fuente in ('claude', 'comparables', 'manual'));
alter table public.coches_claude drop constraint if exists coches_claude_confianza_precio_check;
alter table public.coches_claude add constraint coches_claude_confianza_precio_check
  check (confianza_precio is null or confianza_precio in ('alta', 'media', 'baja'));

-- Los precios que ya hay los puso Claude
update public.coches_claude set precio_venta_fuente = 'claude'
where precio_venta_fuente is null and precio_venta_estimado_espana is not null;

-- 2. Comparables del último recálculo -----------------------------------------------------------------------------------
create table if not exists public.comparables_espana (
  id bigint generated always as identity primary key,
  coche_id uuid not null references public.coches_claude(id) on delete cascade,
  created_at timestamptz not null default now(),
  fuente text not null,                 -- wallapop | autoscout24
  anuncio_id text not null,
  url text not null,
  titulo text,
  version text,
  precio numeric not null,
  anio integer,
  km integer,
  cv integer,
  carroceria text,
  acabado text,
  combustible text,
  dias_publicado integer,
  clasificacion text,                   -- reglas | haiku | sonnet
  usado boolean not null default false,
  peso numeric,
  motivo text                           -- por qué se descartó
);
create index if not exists comparables_espana_coche_idx on public.comparables_espana(coche_id, usado desc, precio);

-- 3. Historial de precios de venta --------------------------------------------------------------------------------------
create table if not exists public.precio_venta_historial (
  id bigint generated always as identity primary key,
  coche_id uuid not null references public.coches_claude(id) on delete cascade,
  created_at timestamptz not null default now(),
  origen text not null,                 -- boton | todos | nuevo | noche | mcp | app (cambio a mano)
  precio_anterior numeric,
  fuente_anterior text,
  precio_nuevo numeric,                 -- null = sin comparables suficientes (no se tocó el precio)
  fuente_nueva text,
  aplicado boolean not null,            -- false = propuesta (precio manual) o sin precio
  beneficio_anterior numeric,
  beneficio_nuevo numeric,
  confianza text,
  n_comparables integer,
  p25 numeric,
  mediana numeric,
  p75 numeric,
  resumen text
);
create index if not exists precio_venta_historial_coche_idx on public.precio_venta_historial(coche_id, created_at desc);

-- 4. Cachés -------------------------------------------------------------------------------------------------------------
create table if not exists public.busquedas_cache (
  url text primary key,
  created_at timestamptz not null default now(),
  status integer not null,
  pagina jsonb not null                 -- { listings, next, pages } ya leídos del portal
);
create index if not exists busquedas_cache_created_idx on public.busquedas_cache(created_at);

create table if not exists public.clasificaciones_cache (
  clave text primary key,               -- wallapop:<id> | autoscout24:<id> | coche:<id>
  created_at timestamptz not null default now(),
  modelo text not null,                 -- haiku | sonnet
  respuesta jsonb                       -- null = la IA no respondió nada útil
);

-- 5. Cola de recálculos -------------------------------------------------------------------------------------------------
create table if not exists public.recalculos_cola (
  id bigint generated always as identity primary key,
  coche_id uuid not null references public.coches_claude(id) on delete cascade,
  created_at timestamptz not null default now(),
  origen text not null check (origen in ('boton', 'mcp', 'nuevo', 'todos', 'noche')),
  prioridad smallint not null default 0,
  lote text,                            -- agrupa un «Recalcular todos» (para la barra de progreso)
  estado text not null default 'pendiente' check (estado in ('pendiente', 'procesando', 'esperando_ia', 'hecho', 'error')),
  fase text,                            -- 'final' = segunda pasada tras el lote nocturno de IA
  intentos smallint not null default 0,
  empezado_en timestamptz,
  terminado_en timestamptz,
  resultado text,
  error text
);
create index if not exists recalculos_cola_estado_idx on public.recalculos_cola(estado, prioridad desc, id);
create index if not exists recalculos_cola_lote_idx on public.recalculos_cola(lote);
-- Un coche no está dos veces en la cola a la vez
create unique index if not exists recalculos_cola_un_coche on public.recalculos_cola(coche_id)
  where estado in ('pendiente', 'procesando', 'esperando_ia');

-- El Worker coge el siguiente (o uno que se quedó colgado más de 10 min), sin que dos ejecuciones cojan el mismo
create or replace function public.tomar_recalculo()
returns setof public.recalculos_cola
language sql
security definer
set search_path = public
as $$
  update public.recalculos_cola q
  set estado = 'procesando', empezado_en = now(), intentos = q.intentos + 1
  where q.id = (
    select id from public.recalculos_cola
    where estado = 'pendiente'
       or (estado = 'procesando' and empezado_en < now() - interval '10 minutes' and intentos < 3)
    order by prioridad desc, id
    limit 1
    for update skip locked
  )
  returning q.*;
$$;
revoke all on function public.tomar_recalculo() from public, anon, authenticated;
grant execute on function public.tomar_recalculo() to service_role;

-- 6. IA por lotes (noche) -----------------------------------------------------------------------------------------------
create table if not exists public.ia_pendientes (
  clave text primary key,
  created_at timestamptz not null default now(),
  prompt text not null,
  modelo text not null default 'haiku', -- haiku | sonnet (segunda ronda si Haiku duda)
  lote_id text
);

create table if not exists public.ia_lotes (
  id text primary key,                  -- id del lote en la API de Anthropic
  created_at timestamptz not null default now(),
  ronda text not null,                  -- haiku | sonnet
  peticiones integer not null,
  claves jsonb not null,                -- custom_id cN → claves[N]
  estado text not null default 'en_curso' check (estado in ('en_curso', 'terminado', 'error')),
  revisado_en timestamptz,
  terminado_en timestamptz,
  resumen text
);

-- 7. Gasto de IA ----------------------------------------------------------------------------------------------------------
create table if not exists public.ia_uso (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  modelo text not null,
  input_tokens integer not null,
  output_tokens integer not null,
  lote boolean not null default false,
  coste_usd numeric not null,
  coche_id uuid,
  motivo text
);
create index if not exists ia_uso_created_idx on public.ia_uso(created_at desc);

-- 8. Ajustes (descuento de negociación, peso de los anuncios viejos) ----------------------------------------------------
insert into public.company_settings (key, value)
values ('venta_espana', '{"negociacion": 0.05, "diasViejo": 60, "pesoViejo": 0.5}'::jsonb)
on conflict (key) do nothing;

-- 9. Seguridad: la cuenta dueña solo lee; escribe el Worker (clave de servicio) -----------------------------------------
alter table public.comparables_espana enable row level security;
alter table public.precio_venta_historial enable row level security;
alter table public.busquedas_cache enable row level security;
alter table public.clasificaciones_cache enable row level security;
alter table public.recalculos_cola enable row level security;
alter table public.ia_pendientes enable row level security;
alter table public.ia_lotes enable row level security;
alter table public.ia_uso enable row level security;

drop policy if exists "comparables_espana_owner" on public.comparables_espana;
create policy "comparables_espana_owner" on public.comparables_espana for select to authenticated using (public.is_claude_owner());
drop policy if exists "precio_venta_historial_owner" on public.precio_venta_historial;
create policy "precio_venta_historial_owner" on public.precio_venta_historial for select to authenticated using (public.is_claude_owner());
drop policy if exists "recalculos_cola_owner" on public.recalculos_cola;
create policy "recalculos_cola_owner" on public.recalculos_cola for select to authenticated using (public.is_claude_owner());
drop policy if exists "ia_uso_owner" on public.ia_uso;
create policy "ia_uso_owner" on public.ia_uso for select to authenticated using (public.is_claude_owner());
drop policy if exists "ia_lotes_owner" on public.ia_lotes;
create policy "ia_lotes_owner" on public.ia_lotes for select to authenticated using (public.is_claude_owner());
-- busquedas_cache, clasificaciones_cache e ia_pendientes: sin políticas (solo el Worker)

-- 10. Tiempo real: la barra de progreso de «Recalcular todos» -------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'recalculos_cola') then
    alter publication supabase_realtime add table public.recalculos_cola;
  end if;
end $$;

commit;
