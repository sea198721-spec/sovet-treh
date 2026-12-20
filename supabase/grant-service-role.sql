-- Fix permissions for the backend service role.
-- Run this in Supabase SQL Editor after the initial schema.sql.
grant usage on schema public to service_role;
grant all privileges on table public.discussions to service_role;
grant all privileges on table public.messages to service_role;
grant usage, select on all sequences in schema public to service_role;
