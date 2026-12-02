-- Análisis de fotos con IA (fase 2 del equipamiento). Solo AÑADE una columna y una tabla; no cambia datos que ya existan.
-- Antes de ejecutarlo, como siempre: copia de seguridad de coches_claude (Table editor → coches_claude → Export → CSV).
begin;

-- Lo visto en las fotos del coche alemán: equipamiento (con su confianza), color, tapicería, daños visibles, fotos usadas,
-- coste y avisos (contradicciones con el anuncio). Los daños solo se muestran: no cambian el precio.
alter table public.coches_claude
  add column if not exists equipamiento_fotos jsonb;

-- Caché del análisis: por anuncio + fotos (coche:<id>:<hash> o comp:<fuente>:<id>:<hash>). Recalcular otra vez no vuelve a pagar.
create table if not exists public.fotos_analisis_cache (
  clave text primary key,
  resultado jsonb not null,
  coste_usd numeric not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists fotos_analisis_cache_created_idx on public.fotos_analisis_cache(created_at);
alter table public.fotos_analisis_cache enable row level security;
-- Sin políticas: solo el Worker (con la clave de servicio)

commit;
