-- Preserve legacy tables and rows while replacing the identified public policies.
begin;

alter table public.chores enable row level security;
alter table public.records enable row level security;
alter table public.ui_state enable row level security;
grant select, insert, update, delete on public.chores, public.records, public.ui_state to authenticated;

do $$
declare
  table_name text;
  policy_name text;
  action record;
  existing record;
  clause text;
  owner_expression constant text := 'auth.uid::text=user_id';
begin
  foreach table_name in array array['chores', 'records', 'ui_state'] loop
    for action in
      select * from (values
        ('read', 'SELECT'), ('insert', 'INSERT'), ('update', 'UPDATE'), ('delete', 'DELETE')
      ) as actions(label, command)
    loop
      policy_name := format('Users can %s own %s', action.label, table_name);
      select * into existing from pg_catalog.pg_policies
        where schemaname = 'public' and tablename = table_name and policyname = policy_name;
      if found then
        if existing.cmd <> action.command or existing.permissive <> 'PERMISSIVE'
          or existing.roles <> array['authenticated']::name[]
          or (action.command in ('SELECT', 'UPDATE', 'DELETE') and
            coalesce(regexp_replace(existing.qual, '[[:space:]()]', '', 'g'), '') <> owner_expression)
          or (action.command in ('INSERT', 'UPDATE') and
            coalesce(regexp_replace(existing.with_check, '[[:space:]()]', '', 'g'), '') <> owner_expression)
        then
          raise exception 'Existing policy % on public.% does not match the expected owner scope', policy_name, table_name;
        end if;
      else
        clause := case action.command
          when 'SELECT' then 'USING (auth.uid()::text = user_id)'
          when 'INSERT' then 'WITH CHECK (auth.uid()::text = user_id)'
          when 'UPDATE' then 'USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id)'
          when 'DELETE' then 'USING (auth.uid()::text = user_id)'
        end;
        execute format('CREATE POLICY %I ON public.%I FOR %s TO authenticated %s',
          policy_name, table_name, action.command, clause);
      end if;
    end loop;
  end loop;
end $$;

drop policy if exists "Public can read chores" on public.chores;
drop policy if exists "Public can insert chores" on public.chores;
drop policy if exists "Public can update chores" on public.chores;
drop policy if exists "Public can delete chores" on public.chores;
drop policy if exists "Public can read records" on public.records;
drop policy if exists "Public can insert records" on public.records;
drop policy if exists "Public can update records" on public.records;
drop policy if exists "Public can delete records" on public.records;
drop policy if exists "Public can read ui_state" on public.ui_state;
drop policy if exists "Public can insert ui_state" on public.ui_state;
drop policy if exists "Public can update ui_state" on public.ui_state;
drop policy if exists "Public can delete ui_state" on public.ui_state;

commit;
