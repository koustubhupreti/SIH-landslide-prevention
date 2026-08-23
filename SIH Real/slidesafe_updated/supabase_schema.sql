-- Run this FIRST in the Supabase SQL editor, on a fresh project.
-- Order to run all files in this project:
--   1. supabase_schema.sql              (this file)
--   2. supabase_view.sql
--   3. supabase_auth_accounts.sql
--   4. supabase_storage_photos.sql
-- (supabase_migrate_to_landslide.sql is only for projects that started
--  life with the old "waterlogging_reports" table name — skip it on a
--  fresh project.)

-- PostGIS powers the `location` geography column used for lat/lng + the
-- distance/route math the frontend does client-side.
create extension if not exists postgis;

create table if not exists landslide_reports (
  id uuid primary key default gen_random_uuid(),
  reported_by uuid references auth.users(id) on delete set null,
  road_name text not null,
  description text,
  severity text not null check (severity in ('LOW', 'MEDIUM', 'HIGH')),
  status text not null default 'PENDING' check (status in ('PENDING', 'ACTIVE', 'VERIFIED', 'RESOLVED', 'EXPIRED')),
  photo_url text,
  confirmations int not null default 0,
  location geography(Point, 4326) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz
);

create index if not exists landslide_reports_location_idx on landslide_reports using gist (location);
create index if not exists landslide_reports_status_idx on landslide_reports (status);

-- Keep updated_at current on every edit.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists landslide_reports_set_updated_at on landslide_reports;
create trigger landslide_reports_set_updated_at
  before update on landslide_reports
  for each row execute procedure public.set_updated_at();

alter table landslide_reports enable row level security;

-- Guests and signed-in users can both read reports (the map + table are
-- public). supabase_auth_accounts.sql later restricts INSERT to signed-in
-- users only — this file leaves insert open so the table is usable even
-- before you run that migration.
drop policy if exists "Anyone can view reports" on landslide_reports;
create policy "Anyone can view reports"
on landslide_reports for select
to anon, authenticated
using (true);

drop policy if exists "Anyone can insert reports" on landslide_reports;
create policy "Anyone can insert reports"
on landslide_reports for insert
to anon, authenticated
with check (true);
