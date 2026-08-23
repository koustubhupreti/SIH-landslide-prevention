-- Run this in the Supabase SQL editor.
-- Makes report_confirmations fully wired up: one confirmation per user per
-- report, and landslide_reports.confirmations always reflects the real count.
-- Safe to run even if some of this already exists.

-- 1. Prevent the same user confirming the same report twice.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'report_confirmations_report_user_unique'
  ) then
    alter table report_confirmations
      add constraint report_confirmations_report_user_unique
      unique (report_id, confirmed_by);
  end if;
end $$;

-- 2. Keep landslide_reports.confirmations in sync automatically, so the
--    frontend can just read the existing `confirmations` column instead of
--    counting rows itself every time.
create or replace function public.sync_report_confirmations()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  update landslide_reports
  set confirmations = (
    select count(*) from report_confirmations
    where report_id = coalesce(new.report_id, old.report_id)
  )
  where id = coalesce(new.report_id, old.report_id);
  return null;
end;
$$;

drop trigger if exists report_confirmations_sync_insert on report_confirmations;
create trigger report_confirmations_sync_insert
  after insert on report_confirmations
  for each row execute procedure public.sync_report_confirmations();

drop trigger if exists report_confirmations_sync_delete on report_confirmations;
create trigger report_confirmations_sync_delete
  after delete on report_confirmations
  for each row execute procedure public.sync_report_confirmations();

-- 3. RLS: any signed-in user can read confirmations (to know if THEY already
--    confirmed something), insert their own, and remove their own (toggle
--    off). Guests can't confirm — has to be a real account.
alter table report_confirmations enable row level security;

drop policy if exists "Anyone can view confirmations" on report_confirmations;
create policy "Anyone can view confirmations"
on report_confirmations for select
to anon, authenticated
using (true);

drop policy if exists "Users can confirm a report" on report_confirmations;
create policy "Users can confirm a report"
on report_confirmations for insert
to authenticated
with check (auth.uid() = confirmed_by);

drop policy if exists "Users can remove their own confirmation" on report_confirmations;
create policy "Users can remove their own confirmation"
on report_confirmations for delete
to authenticated
using (auth.uid() = confirmed_by);

-- 4. One-time backfill, in case any confirmations already exist without the
--    trigger having been in place to count them.
update landslide_reports r
set confirmations = (
  select count(*) from report_confirmations c where c.report_id = r.id
);
