-- Isolated redesign data. Existing tables and rows remain untouched.
create table if not exists public.opgavehelte_v2 (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null,
  version bigint not null default 1 check (version > 0)
);

alter table public.opgavehelte_v2 enable row level security;

grant select, insert, update on public.opgavehelte_v2 to authenticated;

drop policy if exists "Users read their redesign data" on public.opgavehelte_v2;
drop policy if exists "Users insert their redesign data" on public.opgavehelte_v2;
drop policy if exists "Users update their redesign data" on public.opgavehelte_v2;

create policy "Users read their redesign data" on public.opgavehelte_v2
  for select to authenticated using (auth.uid() = user_id);
create policy "Users insert their redesign data" on public.opgavehelte_v2
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update their redesign data" on public.opgavehelte_v2
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
