-- =====================================================================
--  Lavori automatici (ogni mattina alle 7): invio del file letture a fine raccolta,
--  promemoria a chi non ha ancora inviato la lettura, backup settimanale.
--  Da eseguire dopo schema.sql e push.sql.
-- =====================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- la funzione "jobs" lavora con la chiave di servizio: le servono questi permessi
grant usage on schema public to service_role;
grant select, insert, update, delete on public.docs to service_role;
grant select on public.app_config to service_role;
grant select, delete on public.push_subs to service_role;
grant usage on schema private to service_role;
grant execute on all functions in schema private to service_role;

insert into public.app_config(key, value)
values ('jobs_url', 'https://copnrztqzqtuzhihgwdr.supabase.co/functions/v1/jobs')
on conflict (key) do nothing;

create or replace function private.call_jobs(action text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare u text; s text;
begin
  select value into u from public.app_config where key = 'jobs_url';
  select value into s from public.app_config where key = 'notify_secret';
  if u is null or s is null then return null; end if;
  return net.http_post(
    url := u,
    body := jsonb_build_object('action', action),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', s),
    timeout_milliseconds := 60000);
end $$;

-- pulsanti dell'amministratore: "Invia ora il file letture", "Backup ora"
create or replace function public.run_job(action text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'Solo amministratore'; end if;
  if action not in ('send_readings','backup','daily') then raise exception 'Azione non valida'; end if;
  perform private.call_jobs(action);
end $$;
revoke execute on function public.run_job(text) from public, anon;
grant execute on function public.run_job(text) to authenticated;

do $$ begin perform cron.unschedule('casiraghi600-giornaliero'); exception when others then null; end $$;
select cron.schedule('casiraghi600-giornaliero', '0 6 * * *', $$ select private.call_jobs('daily') $$);
