-- Run this AFTER supabase_schema.sql.
-- Exposes landslide_reports with plain lat/lng columns (instead of the
-- raw PostGIS geography type) so the frontend can read them directly.
-- security_invoker ensures the view still respects RLS on the base table.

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
