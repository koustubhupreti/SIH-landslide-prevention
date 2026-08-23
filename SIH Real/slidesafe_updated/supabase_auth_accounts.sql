-- Run this in the Supabase SQL editor.
-- Adds real user accounts (magic-link email auth) on top of the existing
-- anonymous-friendly setup: guests can still browse/view the map with no
-- login, but submitting a report now requires a signed-in user.

-- Before running: in the Supabase dashboard, go to
-- Authentication -> Providers -> Email and make sure "Email" is enabled.
-- Also set your site's URL under Authentication -> URL Configuration
-- (Site URL + Redirect URLs) or the magic link won't redirect back correctly.

-- 1. Profiles table — one row per signed-up user.
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  created_at timestamptz default now()
);

alter table profiles enable row level security;

drop policy if exists "Users can view own profile" on profiles;
create policy "Users can view own profile"
on profiles for select
to authenticated
using (auth.uid() = id);

drop policy if exists "Users can update own profile" on profiles;
create policy "Users can update own profile"
on profiles for update
to authenticated
using (auth.uid() = id);

-- 2. Auto-create a profile row whenever someone signs up / signs in for the
--    first time via magic link.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, split_part(coalesce(new.email, 'user'), '@', 1))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 3. Public-safe view so anyone can see who reported something, without
--    exposing emails.
create or replace view profiles_public
with (security_invoker = true) as
select id, full_name from profiles;

grant select on profiles_public to anon, authenticated;

-- 4. Reports now require a signed-in user to insert (guests can still SELECT
--    to view the map — that policy already exists and is untouched).
alter table landslide_reports alter column reported_by set default auth.uid();

drop policy if exists "Anyone can insert reports" on landslide_reports;
drop policy if exists "Authenticated users can insert reports" on landslide_reports;
create policy "Authenticated users can insert reports"
on landslide_reports for insert
to authenticated
with check (auth.uid() = reported_by);

-- 5. Rebuild the reports view to include the reporter's display name, so the
--    frontend can show a real name instead of a generic "Community" label.
create or replace view landslide_reports_view
with (security_invoker = true) as
select
  r.id,
  r.reported_by,
  p.full_name as reporter_name,
  r.road_name,
  r.description,
  r.severity,
  r.status,
  r.photo_url,
  r.confirmations,
  r.created_at,
  r.updated_at,
  r.expires_at,
  ST_Y(r.location::geometry) as lat,
  ST_X(r.location::geometry) as lng
from landslide_reports r
left join profiles p on p.id = r.reported_by;

grant select on landslide_reports_view to anon, authenticated;

-- Note: if your insert previously relied on a default `reported_by` set by
-- an anonymous session, existing rows with a NULL reported_by (or one
-- pointing to a deleted anonymous user) are unaffected by this migration —
-- they'll just show no reporter name.
