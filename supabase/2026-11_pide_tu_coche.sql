-- Formulario «Pide tu coche» de la web (sustituye al de Tally): cada respuesta es una fila.
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin problema.
-- Las inserta el Worker nordrive-mcp (POST /api/web/pide-tu-coche) con la clave de servicio; la app las lee en «Solicitudes».

create table if not exists public.solicitudes_importacion (
    id uuid primary key default gen_random_uuid(),
    nombre text not null,
    email text not null,
    telefono text not null,
    region text,                 -- ¿De dónde eres?
    uso text,                    -- ¿Uso personal, alquilar o revender?
    presupuesto text,            -- Presupuesto TOTAL
    coche_buscado text,          -- Marca o modelo
    plazo text,                  -- ¿Cuándo lo quieres en España?
    objetivo text,               -- ¿Qué te gustaría conseguir?
    freno text,                  -- ¿Hay algo que te frena?
    como_nos_conocio text,       -- ¿Dónde nos conociste?
    estado text not null default 'nueva' check (estado in ('nueva', 'contactada', 'cliente', 'descartada')),
    notas text,
    ip_hash text,
    creado_en timestamptz not null default now()
);
create index if not exists solicitudes_importacion_creado_idx on public.solicitudes_importacion (creado_en desc);

-- RLS: el equipo (usuarios activos) las ve y las gestiona; desde fuera nadie puede leerlas ni escribirlas
alter table public.solicitudes_importacion enable row level security;
drop policy if exists "solicitudes_importacion_select" on public.solicitudes_importacion;
drop policy if exists "solicitudes_importacion_update" on public.solicitudes_importacion;
drop policy if exists "solicitudes_importacion_delete" on public.solicitudes_importacion;
create policy "solicitudes_importacion_select" on public.solicitudes_importacion for select to authenticated using (public.is_active_user());
create policy "solicitudes_importacion_update" on public.solicitudes_importacion for update to authenticated using (public.is_active_user());
create policy "solicitudes_importacion_delete" on public.solicitudes_importacion for delete to authenticated using (public.is_active_user());
