-- 1) Estadísticas del formulario «Pide tu coche» (cuánta gente lo abre, empieza, hasta qué pregunta llega y cuántos lo envían)
-- 2) Reseñas de la web (apartado «Clientes felices con sus coches»), editables desde la app
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin problema.

-- ===== 1) Eventos del formulario ========================================================================================
-- Anónimo, como el contador de visitas (page_views): id aleatorio del navegador, sin cookies ni datos personales.
create table if not exists public.form_events (
  id bigint generated always as identity primary key,
  day date not null default (now() at time zone 'Europe/Madrid')::date,
  visitor text not null,          -- id aleatorio del navegador (el mismo que page_views)
  session text not null,          -- id de esta apertura del formulario
  event text not null check (event in ('abierto', 'empezado', 'paso', 'enviado', 'cerrado')),
  step integer,                   -- pregunta (1..11) en 'paso' y 'cerrado'
  source text,                    -- desde dónde se abrió: botón (hero, menú, flotante…) y página
  created_at timestamptz not null default now()
);
create index if not exists form_events_day_idx on public.form_events(day);
create index if not exists form_events_session_idx on public.form_events(session);

alter table public.form_events enable row level security;
drop policy if exists "form_events_staff_read" on public.form_events;
create policy "form_events_staff_read" on public.form_events for select to authenticated using (public.is_active_user());

-- La web apunta un evento (validado y recortado)
create or replace function public.track_form_event(visitor_id text, session_id text, event_name text, step_number integer default null, source_name text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v text := left(regexp_replace(coalesce(visitor_id, ''), '[^a-zA-Z0-9-]', '', 'g'), 64);
  s text := left(regexp_replace(coalesce(session_id, ''), '[^a-zA-Z0-9-]', '', 'g'), 64);
begin
  if v = '' or s = '' or event_name not in ('abierto', 'empezado', 'paso', 'enviado', 'cerrado') then return; end if;
  -- freno a abusos: como mucho 100 eventos por apertura
  if (select count(*) from form_events where session = s) >= 100 then return; end if;
  insert into form_events (visitor, session, event, step, source)
  values (v, s, event_name, case when step_number between 0 and 50 then step_number end, nullif(left(coalesce(source_name, ''), 80), ''));
end;
$$;
grant execute on function public.track_form_event(text, text, text, integer, text) to anon, authenticated;

-- Estadísticas para la app (últimos N días; 0 = todo)
create or replace function public.form_stats(days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  since date := case when coalesce(days, 0) <= 0 then date '2000-01-01' else (now() at time zone 'Europe/Madrid')::date - days + 1 end;
  result jsonb;
begin
  if not public.is_active_user() then raise exception 'Sin permiso'; end if;
  with ev as (select * from form_events where day >= since),
  ses as (
    select session, min(visitor) as visitor, min(created_at) as opened_at, min(source) filter (where event = 'abierto') as source,
           bool_or(event = 'empezado') as started, bool_or(event = 'enviado') as sent,
           coalesce(max(step) filter (where event = 'paso'), 0) as max_step
      from ev group by session
  )
  select jsonb_build_object(
    'web_visitors', (select count(distinct visitor) from page_views where day >= since),
    'opens', (select count(*) from ses),
    'people_open', (select count(distinct visitor) from ses),
    'started', (select count(*) from ses where started),
    'people_started', (select count(distinct visitor) from ses where started),
    'sent', (select count(*) from ses where sent),
    'people_sent', (select count(distinct visitor) from ses where sent),
    -- personas (aperturas) que llegaron al menos a cada pregunta
    'by_step', coalesce((select jsonb_agg(jsonb_build_object('step', s, 'sessions', (select count(*) from ses where max_step >= s or (sent and s <= 11)))) order by s)
                         from generate_series(1, 11) s), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(d order by d->>'day') from (
        select jsonb_build_object('day', (opened_at at time zone 'Europe/Madrid')::date, 'opens', count(*), 'started', count(*) filter (where started), 'sent', count(*) filter (where sent)) d
          from ses group by (opened_at at time zone 'Europe/Madrid')::date) x), '[]'::jsonb),
    'by_source', coalesce((select jsonb_agg(r order by (r->>'opens')::int desc) from (
        select jsonb_build_object('source', coalesce(source, 'desconocido'), 'opens', count(*), 'sent', count(*) filter (where sent)) r
          from ses group by coalesce(source, 'desconocido')) y), '[]'::jsonb),
    'by_hour', coalesce((select jsonb_agg(h order by (h->>'hour')::int) from (
        select jsonb_build_object('hour', extract(hour from opened_at at time zone 'Europe/Madrid')::int, 'opens', count(*), 'sent', count(*) filter (where sent)) h
          from ses group by extract(hour from opened_at at time zone 'Europe/Madrid')::int) z), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;
grant execute on function public.form_stats(integer) to authenticated;

-- ===== 2) Reseñas de la web =============================================================================================
create table if not exists public.web_reviews (
  id uuid primary key default gen_random_uuid(),
  name text not null,              -- "Carlos M."
  location text,                   -- "Madrid"
  car text,                        -- "BMW 320d"
  rating integer not null default 5 check (rating between 1 and 5),
  text text not null,
  image_url text,                  -- foto (bucket público web-reviews o ruta de la web, p. ej. /client-with-bmw.jpg)
  visible boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists web_reviews_order_idx on public.web_reviews(position, created_at);

alter table public.web_reviews enable row level security;
drop policy if exists "web_reviews_public_read" on public.web_reviews;
drop policy if exists "web_reviews_staff_all" on public.web_reviews;
-- la web (anónima) solo ve las visibles; el equipo lo ve y lo cambia todo
create policy "web_reviews_public_read" on public.web_reviews for select to anon, authenticated using (visible or public.is_active_user());
create policy "web_reviews_staff_all" on public.web_reviews for all to authenticated using (public.is_active_user()) with check (public.is_active_user());

-- Las 4 reseñas que había en la web (solo si la tabla está vacía)
insert into public.web_reviews (name, location, car, rating, text, image_url, position)
select * from (values
  ('Carlos M.', 'Madrid', 'BMW 320d', 5, 'Increíble experiencia. Mi BMW llegó en perfectas condiciones y el ahorro fue considerable.', '/client-with-bmw.jpg', 1),
  ('Pablo G.', 'Barcelona', 'Audi A4 Avant', 5, 'Profesionalidad absoluta. Me mantuvieron informada en todo momento del proceso.', '/client-with-audi.jpg', 2),
  ('Miguel R.', 'Valencia', 'Mercedes C220', 5, 'La mejor decisión. Calidad alemana a precio justo y sin complicaciones.', '/client-with-mercedes.jpg', 3),
  ('Ana P.', 'Sevilla', 'Volkswagen Golf GTI', 5, 'Servicio impecable de principio a fin. Totalmente recomendable.', '/client-with-vw.jpg', 4)
) as v(name, location, car, rating, text, image_url, position)
where not exists (select 1 from public.web_reviews);

-- Fotos de las reseñas: bucket público (máx. 8 MB, solo imágenes); sube y borra el equipo
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('web-reviews', 'web-reviews', true, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "web_reviews_files_insert" on storage.objects;
drop policy if exists "web_reviews_files_delete" on storage.objects;
create policy "web_reviews_files_insert" on storage.objects for insert to authenticated with check (bucket_id = 'web-reviews' and public.is_active_user());
create policy "web_reviews_files_delete" on storage.objects for delete to authenticated using (bucket_id = 'web-reviews' and public.is_active_user());
