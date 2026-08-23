-- Migration: rename the waterlogging schema to landslide terminology.
-- Run this once in the Supabase SQL editor for your existing project.
-- This preserves all existing data, RLS policies, indexes, and triggers —
-- renaming a table in Postgres carries all of those over automatically.

alter table if exists waterlogging_reports rename to landslide_reports;

drop view if exists waterlogging_reports_view;

create or replace view landslide_reports_view
with (security_invoker = true) as
select
  id,
  reported_by,
  road_name,
  description,
  severity,
  status,
  photo_url,
  confirmations,
  created_at,
  updated_at,
  expires_at,
  ST_Y(location::geometry) as lat,
  ST_X(location::geometry) as lng
from landslide_reports;

grant select on landslide_reports_view to anon, authenticated;

-- If you had a realtime publication explicitly listing the old table name,
-- update it too (skip if you're using the default `supabase_realtime`
-- publication with "all tables", since that follows the rename automatically):
-- alter publication supabase_realtime drop table waterlogging_reports;
-- alter publication supabase_realtime add table landslide_reports;
