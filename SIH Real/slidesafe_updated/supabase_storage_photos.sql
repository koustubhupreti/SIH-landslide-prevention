-- Run this in the Supabase SQL editor to enable photo uploads for reports.
-- Requires: landslide_reports already has a `photo_url` column (text, nullable).

-- 1. Create the storage bucket (public read, so photo URLs work directly in <img> tags / map popups)
insert into storage.buckets (id, name, public)
values ('report-photos', 'report-photos', true)
on conflict (id) do nothing;

-- 2. Allow anyone (including anonymous SlideSafe users) to upload a photo
create policy "Anyone can upload report photos"
on storage.objects for insert
to anon, authenticated
with check (bucket_id = 'report-photos');

-- 3. Allow public read access to uploaded photos
create policy "Public can view report photos"
on storage.objects for select
to anon, authenticated
using (bucket_id = 'report-photos');

-- Optional hardening (skip for now, add later once you have real user accounts):
-- - Restrict deletes/updates to the uploader only (requires reported_by = auth.uid() checks)
-- - Add a file-size / MIME-type check via a Postgres trigger or Edge Function,
--   since Storage RLS alone can't enforce that server-side (the 5MB limit in
--   app.js is a client-side check only, not a real guarantee).
