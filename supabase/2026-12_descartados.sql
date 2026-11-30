-- Cuándo se descartó cada coche de Claude (para borrar sus fotos a los 2 días: workers/nordrive-mcp/src/limpieza.ts).
-- Ejecutar una vez en Supabase → SQL Editor. Se puede repetir sin romper nada.
begin;

alter table public.coches_claude add column if not exists descartado_en timestamptz;
-- Si ya se borraron sus fotos (todas menos la principal)
alter table public.coches_claude add column if not exists fotos_limpiadas_en timestamptz;

-- Se pone solo, venga el cambio de la app, de Claude (MCP) o del descarte en bloque; al recuperar el coche se borra
create or replace function public.coches_claude_descartado_en()
returns trigger
language plpgsql
as $$
begin
  if new.estado = 'descartado' and (tg_op = 'INSERT' or old.estado is distinct from 'descartado') then
    new.descartado_en := now();
  elsif new.estado is distinct from 'descartado' then
    new.descartado_en := null;
  end if;
  return new;
end;
$$;

drop trigger if exists coches_claude_descartado_en on public.coches_claude;
create trigger coches_claude_descartado_en
  before insert or update of estado on public.coches_claude
  for each row execute function public.coches_claude_descartado_en();

-- Los que ya estaban descartados: la última vez que se tocaron
update public.coches_claude set descartado_en = coalesce(updated_at, now())
where estado = 'descartado' and descartado_en is null;

commit;
