-- 하루: one row per event, per day's log, and for settings.
-- Run once in the Supabase SQL Editor.

create table if not exists public.haru_items (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('event', 'log', 'settings')),
  key        text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null,           -- when the phone made the change
  synced_at  timestamptz not null default now(), -- when the server got it (used for pulling)
  primary key (user_id, kind, key)
);

create index if not exists haru_items_pull on public.haru_items (user_id, synced_at);

-- Stamp server time, and never let an older change overwrite a newer one.
create or replace function public.haru_items_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null;
  end if;
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists haru_items_touch on public.haru_items;
create trigger haru_items_touch
before insert or update on public.haru_items
for each row execute function public.haru_items_touch();

-- Each person can only see and change their own rows.
alter table public.haru_items enable row level security;

drop policy if exists "own rows: select" on public.haru_items;
drop policy if exists "own rows: insert" on public.haru_items;
drop policy if exists "own rows: update" on public.haru_items;
drop policy if exists "own rows: delete" on public.haru_items;

create policy "own rows: select" on public.haru_items for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "own rows: insert" on public.haru_items for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "own rows: update" on public.haru_items for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows: delete" on public.haru_items for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.haru_items from anon;
grant select, insert, update, delete on public.haru_items to authenticated;
