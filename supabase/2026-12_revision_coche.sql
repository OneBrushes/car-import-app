-- «Revisión del coche»: checklist de inspección en el concesionario para coches en negociación o reservados
-- (se abre desde Operaciones → Comprados, columnas «Negociando» y «Reservado»).
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
-- Para deshacerlo: 2026-12_revision_coche_deshacer.sql
--
--   1) Estado nuevo «negociacion» en Guardados por Claude (entre contactado y reservado)
--   2) Plantilla editable (secciones y puntos) cargada con las 17 secciones y 185 puntos iniciales
--   3) Revisiones por coche: copia de la plantilla al crearlas, con estado, nota, coste y fotos por punto
--   4) Permisos iguales que coches_claude: solo el dueño de Claude (is_claude_owner) y sus propias filas
--   5) Bucket privado «revisiones-coches» para fotos e informes PDF (ruta "<user_id>/<revision_id>/…")
--   6) Al pasar un coche a Comprados (desde Importación o desde Guardados), sus revisiones se enlazan solas a él
begin;

-- 1) Estado «negociacion» ----------------------------------------------------------------------------------------------
alter table public.coches_claude drop constraint if exists coches_claude_estado_check;
alter table public.coches_claude add constraint coches_claude_estado_check
  check (estado in ('candidato', 'nuevo', 'interesante', 'contactado', 'negociacion', 'descartado', 'reservado', 'comprado', 'retirado'));

-- 2) Plantilla ---------------------------------------------------------------------------------------------------------
create table if not exists public.revision_plantilla_secciones (
    id uuid primary key default gen_random_uuid(),
    orden int not null default 0,
    titulo text not null check (char_length(titulo) between 1 and 200),
    activa boolean not null default true,
    creado_en timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.revision_plantilla_puntos (
    id uuid primary key default gen_random_uuid(),
    seccion_id uuid not null references public.revision_plantilla_secciones(id) on delete cascade,
    orden int not null default 0,
    texto text not null check (char_length(texto) between 1 and 500),
    ayuda text check (ayuda is null or char_length(ayuda) <= 1000),
    clave boolean not null default false,
    activo boolean not null default true,
    creado_en timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists revision_plantilla_puntos_seccion_idx on public.revision_plantilla_puntos (seccion_id, orden);

-- 3) Revisiones --------------------------------------------------------------------------------------------------------
create table if not exists public.revisiones_coche (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
    coche_claude_id uuid references public.coches_claude(id) on delete set null,
    comprado_id uuid references public.inventory_cars(id) on delete set null,
    nombre text not null default 'Revisión' check (char_length(nombre) between 1 and 80),
    fecha date not null default current_date,
    titulo_coche text check (titulo_coche is null or char_length(titulo_coche) <= 300),
    km_cuadro int check (km_cuadro is null or km_cuadro between 0 and 2000000),
    -- [{ "centralita": "17 Cuadro", "km": 95000 }, …]
    xtool_km jsonb not null default '[]'::jsonb check (jsonb_typeof(xtool_km) = 'array' and jsonb_array_length(xtool_km) <= 40),
    -- { "capo": 120, "techo": 110, … } en µm
    espesor jsonb not null default '{}'::jsonb check (jsonb_typeof(espesor) = 'object'),
    veredicto text check (veredicto is null or veredicto in ('ok', 'revisar', 'no_comprar')),
    porcentaje int check (porcentaje is null or porcentaje between 0 and 100),
    finalizada_en timestamptz,
    pdf_ruta text,
    pdf_documento_id uuid references public.coche_documentos(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
-- Coche de Importación (columna «Negociando» del tablero de Comprados)
alter table public.revisiones_coche add column if not exists importado_id uuid references public.imported_cars(id) on delete set null;
create index if not exists revisiones_coche_claude_idx on public.revisiones_coche (coche_claude_id);
create index if not exists revisiones_coche_importado_idx on public.revisiones_coche (importado_id);
create index if not exists revisiones_coche_comprado_idx on public.revisiones_coche (comprado_id);

create table if not exists public.revision_secciones (
    id uuid primary key default gen_random_uuid(),
    revision_id uuid not null references public.revisiones_coche(id) on delete cascade,
    orden int not null default 0,
    titulo text not null check (char_length(titulo) between 1 and 200),
    notas text check (notas is null or char_length(notas) <= 4000),
    updated_at timestamptz not null default now()
);
create index if not exists revision_secciones_revision_idx on public.revision_secciones (revision_id);

create table if not exists public.revision_puntos (
    id uuid primary key default gen_random_uuid(),
    revision_id uuid not null references public.revisiones_coche(id) on delete cascade,
    seccion_id uuid not null references public.revision_secciones(id) on delete cascade,
    orden int not null default 0,
    texto text not null check (char_length(texto) between 1 and 500),
    ayuda text check (ayuda is null or char_length(ayuda) <= 1000),
    clave boolean not null default false,
    estado text not null default 'pendiente' check (estado in ('pendiente', 'ok', 'fallo', 'na')),
    nota text check (nota is null or char_length(nota) <= 2000),
    coste_estimado int check (coste_estimado is null or coste_estimado between 0 and 1000000),
    fotos text[] not null default '{}' check (cardinality(fotos) <= 20),
    updated_at timestamptz not null default now()
);
create index if not exists revision_puntos_revision_idx on public.revision_puntos (revision_id);

-- Una revisión siempre va enlazada a un coche (de Importación, de Guardados o de Comprados). Si se borran todos, se borra.
create or replace function public.revisiones_coche_enlace()
returns trigger
language plpgsql
as $$
begin
  if new.coche_claude_id is null and new.comprado_id is null and new.importado_id is null then
    raise exception 'La revisión tiene que ir enlazada a un coche';
  end if;
  return new;
end;
$$;
drop trigger if exists revisiones_coche_enlace on public.revisiones_coche;
create trigger revisiones_coche_enlace
  before insert on public.revisiones_coche
  for each row execute function public.revisiones_coche_enlace();

-- Al borrar el coche (on delete set null) la revisión que se queda sin ningún coche se borra
create or replace function public.revisiones_coche_huerfana()
returns trigger
language plpgsql
as $$
begin
  if new.coche_claude_id is null and new.comprado_id is null and new.importado_id is null then
    delete from public.revisiones_coche where id = new.id;
  end if;
  return null;
end;
$$;
drop trigger if exists revisiones_coche_huerfana on public.revisiones_coche;
create trigger revisiones_coche_huerfana
  after update of coche_claude_id, comprado_id, importado_id on public.revisiones_coche
  for each row execute function public.revisiones_coche_huerfana();

-- 6) Al pasar a Comprados (desde Importación con la app, o desde Guardados con pasar_a_comprados), las revisiones del
--    coche de origen se enlazan al comprado.
--    security definer: se enlazan aunque quien lo haga no vea las revisiones (solo toca las de ese mismo coche).
create or replace function public.revisiones_coche_enlazar_comprado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.coche_claude_id is not null then
    update public.revisiones_coche
       set comprado_id = new.id, updated_at = now()
     where coche_claude_id = new.coche_claude_id
       and comprado_id is null;
  end if;
  if new.imported_car_id is not null then
    update public.revisiones_coche
       set comprado_id = new.id, updated_at = now()
     where importado_id = new.imported_car_id
       and comprado_id is null;
  end if;
  return new;
end;
$$;
drop trigger if exists revisiones_coche_enlazar_comprado on public.inventory_cars;
create trigger revisiones_coche_enlazar_comprado
  after insert or update of coche_claude_id, imported_car_id on public.inventory_cars
  for each row execute function public.revisiones_coche_enlazar_comprado();

-- Coches que ya estaban en Comprados (por si se repite el script con revisiones creadas)
update public.revisiones_coche r
   set comprado_id = i.id
  from public.inventory_cars i
 where i.coche_claude_id = r.coche_claude_id
   and r.comprado_id is null;
update public.revisiones_coche r
   set comprado_id = i.id
  from public.inventory_cars i
 where i.imported_car_id = r.importado_id
   and r.comprado_id is null;

-- 4) Permisos (como coches_claude) -------------------------------------------------------------------------------------
alter table public.revision_plantilla_secciones enable row level security;
alter table public.revision_plantilla_puntos enable row level security;
alter table public.revisiones_coche enable row level security;
alter table public.revision_secciones enable row level security;
alter table public.revision_puntos enable row level security;

drop policy if exists "revision_plantilla_secciones_owner" on public.revision_plantilla_secciones;
create policy "revision_plantilla_secciones_owner" on public.revision_plantilla_secciones for all to authenticated
  using (public.is_claude_owner())
  with check (public.is_claude_owner());

drop policy if exists "revision_plantilla_puntos_owner" on public.revision_plantilla_puntos;
create policy "revision_plantilla_puntos_owner" on public.revision_plantilla_puntos for all to authenticated
  using (public.is_claude_owner())
  with check (public.is_claude_owner());

-- La revisión es del dueño y, si se enlaza a un coche, ese coche tiene que poder verlo (reglas de cada tabla)
drop policy if exists "revisiones_coche_owner" on public.revisiones_coche;
create policy "revisiones_coche_owner" on public.revisiones_coche for all to authenticated
  using (public.is_claude_owner() and user_id = auth.uid())
  with check (
    public.is_claude_owner() and user_id = auth.uid()
    and (coche_claude_id is null or exists (select 1 from public.coches_claude c where c.id = revisiones_coche.coche_claude_id))
    and (comprado_id is null or exists (select 1 from public.inventory_cars i where i.id = revisiones_coche.comprado_id))
    and (importado_id is null or exists (select 1 from public.imported_cars m where m.id = revisiones_coche.importado_id))
  );

drop policy if exists "revision_secciones_owner" on public.revision_secciones;
create policy "revision_secciones_owner" on public.revision_secciones for all to authenticated
  using (public.is_claude_owner() and exists (select 1 from public.revisiones_coche r where r.id = revision_secciones.revision_id and r.user_id = auth.uid()))
  with check (public.is_claude_owner() and exists (select 1 from public.revisiones_coche r where r.id = revision_secciones.revision_id and r.user_id = auth.uid()));

drop policy if exists "revision_puntos_owner" on public.revision_puntos;
create policy "revision_puntos_owner" on public.revision_puntos for all to authenticated
  using (public.is_claude_owner() and exists (select 1 from public.revisiones_coche r where r.id = revision_puntos.revision_id and r.user_id = auth.uid()))
  with check (
    public.is_claude_owner()
    and exists (select 1 from public.revisiones_coche r where r.id = revision_puntos.revision_id and r.user_id = auth.uid())
    and exists (select 1 from public.revision_secciones s where s.id = revision_puntos.seccion_id and s.revision_id = revision_puntos.revision_id)
  );

-- 5) Fotos e informes: bucket privado ----------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('revisiones-coches', 'revisiones-coches', false, 15728640, array['image/jpeg', 'image/webp', 'image/png', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "revisiones_coches_select" on storage.objects;
drop policy if exists "revisiones_coches_insert" on storage.objects;
drop policy if exists "revisiones_coches_update" on storage.objects;
drop policy if exists "revisiones_coches_delete" on storage.objects;
create policy "revisiones_coches_select" on storage.objects for select to authenticated
  using (bucket_id = 'revisiones-coches' and public.is_claude_owner() and (storage.foldername(name))[1] = auth.uid()::text);
create policy "revisiones_coches_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'revisiones-coches' and public.is_claude_owner() and (storage.foldername(name))[1] = auth.uid()::text);
create policy "revisiones_coches_update" on storage.objects for update to authenticated
  using (bucket_id = 'revisiones-coches' and public.is_claude_owner() and (storage.foldername(name))[1] = auth.uid()::text);
create policy "revisiones_coches_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'revisiones-coches' and public.is_claude_owner() and (storage.foldername(name))[1] = auth.uid()::text);

-- 2b) Plantilla inicial (solo si está vacía: no pisa los cambios hechos desde la app) ----------------------------------
-- Generado con: npx tsx scripts/revision-plantilla-sql.ts (desde lib/revision-plantilla.ts)
-- >>> plantilla
do $plantilla$
declare s uuid;
begin
  if exists (select 1 from public.revision_plantilla_secciones) then return; end if;
  insert into public.revision_plantilla_secciones (orden, titulo) values (1, 'Qué llevar') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'XTOOL D8S cargada al 100 % y cable OBD', null, true),
    (s, 2, 'Espesómetro (medidor de pintura) con pilas', null, true),
    (s, 3, 'Linterna potente o frontal', 'Bajos, pasos de rueda, motor, bajo los asientos', false),
    (s, 4, 'Espejo telescópico o el móvil para fotos de los bajos', null, false),
    (s, 5, 'Guantes, trapo o papel de cocina', 'Comprobar aceite y fugas', false),
    (s, 6, 'Imán pequeño envuelto en un trapo', 'Si no se pega en una zona de chapa, hay masilla', false),
    (s, 7, 'Cartón o esterilla para tumbarte en el suelo y mirar los bajos', null, false),
    (s, 8, 'Ropa vieja o mono', null, false),
    (s, 9, 'Termómetro de cocina (opcional)', 'Para medir el frío del aire acondicionado en la rejilla', false),
    (s, 10, 'Power bank y cable del móvil', null, false),
    (s, 11, 'DNI y forma de pago preparada (transferencia ya dada de alta)', null, true),
    (s, 12, 'Contrato de compraventa bilingüe impreso por si el concesionario no lo da', null, false),
    (s, 13, 'Chaleco reflectante y triángulos para el viaje de vuelta', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (2, 'Antes de ir (por teléfono o email)') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Confirmar que el coche sigue disponible y el precio final', null, false),
    (s, 2, 'Pedir fotos del libro de mantenimiento y de las facturas', null, false),
    (s, 3, 'Preguntar si tiene COC (certificado de conformidad) o si lo pueden conseguir', 'Lo necesitas para matricular en España', true),
    (s, 4, 'Preguntar si tiene accidentes, pintura o reparaciones (pedirlo por escrito)', null, true),
    (s, 5, 'Pedir que NO arranquen el coche antes de que llegues', 'Para comprobarlo en frío', false),
    (s, 6, 'Consultar el VIN en un informe de historial (carVertical o similar)', 'Km registrados y daños', false),
    (s, 7, 'Preguntar por placas de exportación o de traslado y seguro', null, true),
    (s, 8, 'Preguntar por neumáticos de invierno (diciembre)', 'En Alemania son obligatorios con nieve o hielo', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (3, 'Papeles e historial') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Zulassungsbescheinigung Teil I y Teil II originales; el titular coincide con el vendedor', null, true),
    (s, 2, 'El VIN de los papeles es el mismo que el del coche', 'Parabrisas, pilar de la puerta y chasis', true),
    (s, 3, 'Libro de mantenimiento (Scheckheft) o impresión del historial digital de VW', 'Un concesionario VW puede imprimirlo con el VIN', false),
    (s, 4, 'Los km de facturas e informes de TÜV van subiendo en orden', 'Un salto atrás = km manipulados', true),
    (s, 5, 'Aceite del DSG cambiado cada 60.000 km aprox.', 'Pedir factura; si no consta, negociarlo', false),
    (s, 6, 'Correa de distribución y bomba de agua: cuándo se cambiaron', 'Pedir factura', false),
    (s, 7, 'Fecha de la HU/TÜV y último informe (Prüfbericht)', 'Mirar los defectos anotados', false),
    (s, 8, 'Campañas de revisión (Rückruf) pendientes', 'Un concesionario VW lo consulta con el VIN', false),
    (s, 9, 'Dos llaves que abran y arranquen; tuerca antirrobo de llantas en el coche', null, false),
    (s, 10, 'Código de radio y navegación, si lo pide', null, false),
    (s, 11, 'Contrato (Kaufvertrag) con «unfallfrei», km y precio por escrito', null, true);
  insert into public.revision_plantilla_secciones (orden, titulo) values (4, 'Primer vistazo (antes de tocar nada)') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Ver el coche de día o con buena luz, en suelo llano y seco', 'Con lluvia o de noche no se ven defectos de pintura', false),
    (s, 2, 'Desde unos metros, a la altura del coche: ¿está recto o cae hacia un lado?', 'Muelle roto o suspensión cambiada', false),
    (s, 3, 'Mirar cada lateral en ángulo rasante: ondulaciones o reflejos raros', 'Chapa reparada', false),
    (s, 4, 'Altura de suspensión de serie (no rebajado)', 'Muelles no originales = problema de ITV', true),
    (s, 5, 'Spoiler delantero y bajos del paragolpes: roces fuertes o roturas', null, false),
    (s, 6, 'Llantas y escape de serie, sin piezas tuning a la vista', null, false),
    (s, 7, 'Vinilos o láminas (Folierung): preguntar qué hay debajo', 'Pueden tapar golpes o pintura mala', false),
    (s, 8, 'Parabrisas sin impactos ni grietas en el campo de visión', 'No pasa la ITV', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (5, 'Carrocería y espesómetro') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Medir cada pieza en 3-4 puntos: capó, techo, portón, aletas, puertas, paragolpes', 'De fábrica suele salir entre 90 y 180 µm aprox.', true),
    (s, 2, 'Comparar lado izquierdo con derecho: deben dar valores parecidos', null, true),
    (s, 3, '>250-300 µm = repintado; >500 µm = masilla debajo', 'Un repintado de un paragolpes es normal; el de varias piezas, no', true),
    (s, 4, 'Techo y pilares originales', 'Pintura o masilla aquí = golpe fuerte. Descartar', true),
    (s, 5, 'Huecos entre paneles iguales a ambos lados', 'Capó, puertas, portón', true),
    (s, 6, 'Mismo tono de pintura; sin restos de pintura en gomas o plásticos', 'Mirar con luz de lado', false),
    (s, 7, 'Tornillos de bisagras de capó, puertas y aletas sin marcas de llave', 'Marcas = piezas desmontadas', false),
    (s, 8, 'Interior del maletero, bajo la moqueta y hueco de la rueda: sin soldaduras ni arrugas', 'Golpe trasero', true),
    (s, 9, 'Travesaño delantero y soportes de los faros sin soldaduras ni pintura nueva', 'Golpe delantero', true),
    (s, 10, 'Lunas con la misma marca y año', 'Una distinta puede indicar golpe', false),
    (s, 11, 'Faros y pilotos sin condensación, roturas ni amarilleo', 'Pilotos traseros: mirar si entra agua', false),
    (s, 12, 'Llantas sin golpes fuertes ni grietas; tapacubos y logos completos', null, false),
    (s, 13, 'Piedras y picotazos en capó y frontal acordes con los km', 'Frontal impecable con muchos km = repintado', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (6, 'Puertas, cristales y juntas') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Las puertas abren y cierran con suavidad, sin descolgarse', null, false),
    (s, 2, 'Cristales sin marco: bajan un poco al abrir y suben al cerrar', 'Si no lo hacen, falla el elevalunas o su ajuste', false),
    (s, 3, 'Todas las ventanillas suben y bajan enteras, sin ruidos', null, false),
    (s, 4, 'Juntas de puertas y portón sin grietas ni despegadas', null, false),
    (s, 5, 'Portón: abre con el logo o tirador, se mantiene arriba y cierra bien', null, false),
    (s, 6, 'Tapa del depósito abre y cierra', null, false),
    (s, 7, 'Desagües y bajos de puertas sin barro ni óxido', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (7, 'Vano motor a fondo') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Capó frío al llegar: el motor no se ha calentado antes', 'Si está caliente, preguntar por qué', false),
    (s, 2, 'Vano motor limpio pero no recién lavado a presión', 'Lavado reciente puede esconder fugas', false),
    (s, 3, 'Nivel y color del aceite correctos', null, false),
    (s, 4, 'Tapón de aceite sin mayonesa; refrigerante limpio, sin aceite', 'Mayonesa = posible junta de culata', true),
    (s, 5, 'Refrigerante en nivel y del color correcto (rosa o lila en VW)', 'Bajo nivel sin fuga visible = sospecha', false),
    (s, 6, 'Líquido de frenos en nivel y no muy oscuro', null, false),
    (s, 7, 'Sin fugas de aceite alrededor de culata, bomba de agua y turbo', null, false),
    (s, 8, 'Manguitos del intercooler sin aceite abundante', 'Mucho aceite = turbo gastado', false),
    (s, 9, 'Manguitos y correa auxiliar sin grietas', null, false),
    (s, 10, 'Sin olor a gasolina en el vano', null, false),
    (s, 11, 'Sin piezas no originales: filtro de admisión, intercooler, válvula de descarga', 'Indican reprogramación', true),
    (s, 12, 'Sin cables añadidos ni cajas de potencia (tuning box)', null, true),
    (s, 13, 'Batería en buen estado y sin bornes sulfatados', null, false),
    (s, 14, 'Preguntar si se cambió el empujador de la bomba de alta (cam follower)', 'Pieza de desgaste conocida en estos 2.0 TFSI', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (8, 'Arranque en frío') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Testigos del cuadro se encienden al dar contacto', 'Si el del motor o airbag no se enciende, puede estar anulado', true),
    (s, 2, 'Arranque rápido, sin dar muchas vueltas', null, false),
    (s, 3, 'Encender el aire acondicionado al ralentí: las vueltas suben un poco y se quedan estables', null, false),
    (s, 4, 'Sin traqueteos largos tras arrancar', null, true),
    (s, 5, 'Escape sin humo azul (aceite) ni negro; vapor blanco que desaparece es normal', 'Humo blanco que sigue = refrigerante', true),
    (s, 6, 'Ralentí estable, sin tirones ni vibraciones', null, false),
    (s, 7, 'Con el capó abierto: sin silbidos, golpeteos ni ruidos metálicos', null, false),
    (s, 8, 'Interior del tubo de escape: hollín seco, no aceitoso', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (9, 'Bajos sin elevador (tumbado con linterna)') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Mirar el suelo donde estaba aparcado: sin manchas de aceite o líquido', null, false),
    (s, 2, 'Bajos, estribos y largueros sin óxido fuerte, golpes ni soldaduras', 'Mirar por delante, por detrás y por los laterales', true),
    (s, 3, 'Pasos de rueda por dentro sin óxido ni restos de golpe', 'Girar el volante a tope para ver los delanteros', false),
    (s, 4, 'Sin fugas en cárter, caja DSG ni bajo el motor', 'Mirar desde delante con la linterna', false),
    (s, 5, 'Escape: sin óxido grave, golpes ni piezas no originales', 'Escapes de competición = problema de ITV', false),
    (s, 6, 'Escape bien sujeto: empujarlo con la mano en frío, sin golpes', null, false),
    (s, 7, 'Protectores de bajos completos, sin roces fuertes', null, false),
    (s, 8, 'Amortiguadores sin aceite por fuera (mirar detrás de cada rueda)', null, false),
    (s, 9, 'Empujar fuerte cada esquina hacia abajo: sube y para, sin rebotar', 'Si rebota, amortiguador gastado', false),
    (s, 10, 'Muelles sin roturas (visibles con la rueda girada)', null, false),
    (s, 11, 'Guardapolvos de transmisiones delanteras sin roturas ni grasa salpicada', 'Girar el volante a tope', false),
    (s, 12, 'Latiguillos de freno sin grietas', null, false),
    (s, 13, 'Sin tierra, hierba o golpes raros en los bajos', 'Coche usado fuera de carretera o en circuito', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (10, 'Frenos y ruedas') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Pastillas: mirar el grosor por la llanta', 'Menos de 3-4 mm = cambiar pronto, negociar', false),
    (s, 2, 'Discos sin labio grande ni surcos profundos', null, false),
    (s, 3, 'Pinzas de freno de serie y sin fugas', null, false),
    (s, 4, 'Freno de mano sujeta el coche en pendiente', null, false),
    (s, 5, 'Neumáticos: profundidad de 3 mm o más', null, false),
    (s, 6, 'Neumáticos: fecha DOT de menos de 6 años', 'Los 4 dígitos del flanco: semana y año', false),
    (s, 7, 'Neumáticos: misma marca por eje, desgaste uniforme, sin bultos', 'Desgaste por dentro = alineación o suspensión', false),
    (s, 8, 'Medida de neumáticos igual a la de la ficha', null, false),
    (s, 9, 'Kit antipinchazos o rueda de repuesto, gato y llave de ruedas', null, false),
    (s, 10, 'Herramientas, triángulo y anilla de remolque del coche en su sitio', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (11, 'XTOOL: diagnóstico') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Contacto puesto, Escaneo automático hecho e informe guardado sin borrar averías', null, true),
    (s, 2, 'Km de cada avería apuntados (motor 01, DSG 02, ABS 03)', null, false),
    (s, 3, 'Leer kilometraje: ningún valor mayor que el del cuadro', null, true),
    (s, 4, 'Airbag (15) sin averías', null, true),
    (s, 5, 'DSG (02) sin averías de embragues ni de mecatrónica', null, true),
    (s, 6, 'Motor (01) sin averías de turbo, presión, mezcla o encendido', null, false),
    (s, 7, 'Averías borradas hace muy poco: preguntar por qué', 'Contadores a cero o muy pocos ciclos', false),
    (s, 8, 'Fotos del escaneo y de los km enviadas a Claude', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (12, 'XTOOL: datos en vivo (motor 01)') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Batería: 12,4-12,7 V con el motor apagado y 13,8-14,5 V en marcha', 'Menos = batería o alternador', false),
    (s, 2, 'Temperatura del refrigerante sube hasta unos 90 °C y se mantiene', null, false),
    (s, 3, 'Fallos de encendido por cilindro a cero en ralentí', 'Si sube en uno, bujía, bobina o inyector', false),
    (s, 4, 'Correcciones de mezcla (fuel trims) dentro de ±10 % aprox.', null, false),
    (s, 5, 'Presión de turbo pedida y real parecidas a fondo (en la prueba, con acompañante)', 'Que lo mire otra persona, no el conductor', false),
    (s, 6, 'Temperatura del aceite del DSG normal tras la prueba (canal 02)', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (13, 'Interior y electrónica') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Desgaste de volante, pomo, pedales y asiento acorde con los km', 'Muy gastado con pocos km = sospecha', true),
    (s, 2, 'Orejeta lateral del asiento del conductor sin roturas', 'Desgaste típico al entrar y salir', false),
    (s, 3, 'Testigos se apagan al arrancar y ninguno se queda encendido', null, true),
    (s, 4, 'Aviso de servicio del cuadro coherente con el historial', 'Km y días hasta la próxima revisión', false),
    (s, 5, 'Aire acondicionado: sale frío en pocos minutos (menos de 10 °C en la rejilla)', null, false),
    (s, 6, 'Calefacción, ventilador en todas las velocidades y desempañado', null, false),
    (s, 7, 'Luces: cortas, largas, posición, intermitentes, freno, marcha atrás, antiniebla', null, false),
    (s, 8, 'Cierre centralizado y mandos de la llave; retrovisores eléctricos y plegado', null, false),
    (s, 9, 'Navegación: pantalla sin píxeles muertos y táctil que responde', null, false),
    (s, 10, 'Radio, Bluetooth, USB y todos los altavoces', null, false),
    (s, 11, 'Limpiaparabrisas, lavaparabrisas y lavafaros', null, false),
    (s, 12, 'Claxon, cinturones (que recojan bien) y ajuste de asientos', null, false),
    (s, 13, 'Sensores de aparcamiento, techo y asientos calefactados si los lleva', null, false),
    (s, 14, 'Techo interior sin manchas de agua', null, false),
    (s, 15, 'Sin olor a humedad, tabaco o animales; moqueta seca bajo las alfombrillas', null, false),
    (s, 16, 'Maletero seco y sin agua en el hueco de la rueda', null, false),
    (s, 17, 'Bajo el volante: sin cables añadidos ni aparatos raros', 'Localizadores o tuning', false),
    (s, 18, 'Sin agujeros de accesorios quitados en salpicadero o consola', null, false),
    (s, 19, 'Airbags sin tapas cambiadas y volante original', null, false),
    (s, 20, 'Etiquetas de los cinturones y fecha de las lunas acordes con el año del coche', 'Piezas más nuevas = posible golpe', false),
    (s, 21, 'Pegatina del último cambio de aceite (puerta, vano motor o libro)', null, false),
    (s, 22, 'Guantera, reposabrazos, parasoles y tapas sin roturas', null, false),
    (s, 23, 'Luneta térmica, luz de matrícula, luces interiores y toma de 12 V', null, false),
    (s, 24, 'Abrir y cerrar con la llave en la cerradura de la puerta', null, false),
    (s, 25, 'Manual del coche y documentación de la radio o navegación', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (14, 'Prueba en carretera (20 min mínimo)') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Con el freno pisado en D: arranca suave, sin golpe al meter la marcha', null, false),
    (s, 2, 'DSG: cambios suaves, sin tirones en 1-2 ni al reducir', null, true),
    (s, 3, 'Arrancar en pendiente y maniobrar despacio sin vibraciones', 'Vibración = embrague del DSG gastado', false),
    (s, 4, 'Marcha atrás entra suave y sin golpe', null, false),
    (s, 5, 'Modo manual y levas del volante funcionan', null, false),
    (s, 6, 'El turbo empuja con fuerza y sin humo al acelerar a fondo', null, false),
    (s, 7, 'Sin tirones ni fallos al acelerar en marchas largas a pocas vueltas', 'Fallos de encendido o carbonilla', false),
    (s, 8, 'Frena recto, sin vibración en el volante ni en el pedal', null, false),
    (s, 9, 'Dirección recta: suelta un momento el volante en recta', null, false),
    (s, 10, 'Sin ruidos en baches, badenes ni curvas', null, false),
    (s, 11, 'Sin zumbido que cambia con la velocidad en autopista', 'Rodamiento de rueda', false),
    (s, 12, 'Sin silbidos raros del turbo', null, false),
    (s, 13, 'Temperatura del motor estable', null, false),
    (s, 14, 'Velocidad de crucero, ESP y limitador funcionan', null, false),
    (s, 15, 'Giros cerrados a tope en un aparcamiento: sin chasquidos', 'Chasquidos = transmisiones', false),
    (s, 16, 'Volante girado a tope en parado: sin crujidos ni ruidos de la dirección', null, false),
    (s, 17, 'Frenada fuerte (con seguridad): el ABS actúa y el coche no se va de lado', null, false),
    (s, 18, 'Aceleración fuerte en 2.ª y 3.ª: sin tirones ni cortes', null, false),
    (s, 19, 'En llano, al soltar el freno en D avanza suave, sin sacudidas', null, false),
    (s, 20, 'Sin ruidos de viento o golpeteos de plásticos raros', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (15, 'Después de la prueba') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Repetir escaneo XTOOL: sin averías nuevas', null, true),
    (s, 2, 'Ningún testigo encendido', null, false),
    (s, 3, 'Mirar debajo del coche parado: sin goteos', null, false),
    (s, 4, 'Sin olor a quemado, aceite o refrigerante', null, false),
    (s, 5, 'Ventilador del radiador funciona con el motor caliente', null, false),
    (s, 6, 'Arrancar de nuevo en caliente: arranque rápido y ralentí estable', null, false),
    (s, 7, 'Nivel de aceite otra vez, con el coche parado unos minutos', null, false),
    (s, 8, 'Tocar las llantas: todas igual de calientes', 'Una mucho más caliente = freno agarrotado', false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (16, 'Negociación y pago') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Lista de defectos encontrados con su coste para negociar', 'Neumáticos, pastillas, aceite DSG…', false),
    (s, 2, 'Precio final, garantía y lo que incluye, todo por escrito', null, true),
    (s, 3, 'Recibo de la señal y de cada pago', null, true),
    (s, 4, 'Pago por transferencia al titular o al concesionario, nunca en efectivo sin recibo', null, true),
    (s, 5, 'Recibir: Teil I, Teil II, COC, Kaufvertrag, factura, libro y facturas, 2 llaves', null, true),
    (s, 6, 'Fotos del coche entero y del cuadro con los km el día de la entrega', null, false);
  insert into public.revision_plantilla_secciones (orden, titulo) values (17, 'Viaje de vuelta a España') returning id into s;
  insert into public.revision_plantilla_puntos (seccion_id, orden, texto, ayuda, clave) values
    (s, 1, 'Placas de exportación o de traslado montadas y seguro en vigor', null, true),
    (s, 2, 'Todos los papeles dentro del coche (copias en el móvil)', null, true),
    (s, 3, 'Chaleco reflectante y triángulos', null, false),
    (s, 4, 'Neumáticos de invierno o all season, o cadenas', 'En diciembre hay zonas con obligación en Alemania y Francia', false),
    (s, 5, 'Ruta revisada: peajes y zonas de bajas emisiones (ZFE) en Francia', null, false),
    (s, 6, 'Niveles, presión de neumáticos y depósito lleno antes de salir', 'Gasolina de 98', false),
    (s, 7, 'XTOOL en el coche por si sale un testigo durante el viaje', null, false);
end
$plantilla$;
-- <<< plantilla

commit;

notify pgrst, 'reload schema';
