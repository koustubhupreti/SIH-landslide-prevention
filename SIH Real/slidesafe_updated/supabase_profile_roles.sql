-- Run this in the Supabase SQL editor.
-- Adds the `role` column that js/app.js already expects (fetchCurrentUserRole /
-- isAuthorityUser) but which supabase_auth_accounts.sql never created.

alter table profiles
  add column if not exists role text not null default 'citizen'
  check (role in ('citizen', 'shopkeeper', 'driver', 'authority', 'admin'));

-- Everyone signs up as a plain 'citizen' by default — nobody can promote
-- themselves through the app (the existing "Users can update own profile"
-- policy only lets someone touch their own row, and there's no UI for it
-- anyway). Granting 'authority'/'admin' is a manual step you do here in the
-- SQL editor for accounts you trust, e.g.:

-- update profiles set role = 'authority' where email = 'you@example.com';
