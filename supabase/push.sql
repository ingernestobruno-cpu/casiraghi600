-- =====================================================================
--  Notifiche sul telefono (web push) · da eseguire dopo schema.sql
--  Le chiavi segrete NON sono qui: vanno inserite in app_config a parte.
-- =====================================================================

create extension if not exists pg_net with schema extensions;

-- un'iscrizione per ogni telefono/browser che ha attivato le notifiche
create table if not exists public.push_subs(
  endpoint   text primary key,
  uid        uuid not null references auth.users(id) on delete cascade,
  person_id  text not null,
  sub        jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subs_person_idx on public.push_subs(person_id);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;
grant select, delete on public.push_subs to service_role;
grant select on public.app_config, public.docs to service_role;

create or replace function public.save_push_sub(sub jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare pid text := private.my_pid();
begin
  if pid is null or coalesce(sub->>'endpoint','') = '' then raise exception 'Non autorizzato'; end if;
  insert into public.push_subs(endpoint, uid, person_id, sub)
  values (sub->>'endpoint', auth.uid(), pid, sub)
  on conflict (endpoint) do update set uid = excluded.uid, person_id = excluded.person_id, sub = excluded.sub, created_at = now();
end $$;

create or replace function public.delete_push_sub(endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subs where push_subs.endpoint = delete_push_sub.endpoint and uid = auth.uid()
$$;

create or replace function public.push_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select value from public.app_config where key = 'vapid_public'
$$;

revoke execute on function public.save_push_sub(jsonb), public.delete_push_sub(text), public.push_public_key() from public, anon;
grant execute on function public.save_push_sub(jsonb), public.delete_push_sub(text), public.push_public_key() to authenticated;

-- quando arriva un nuovo messaggio, documento o avviso, avvisa la funzione "notify"
create or replace function private.notify_new() returns trigger
language plpgsql security definer set search_path = '' as $$
declare u text; s text;
begin
  if new.col not in ('messages','docs','notices','tickets') then return new; end if;
  select value into u from public.app_config where key = 'notify_url';
  select value into s from public.app_config where key = 'notify_secret';
  if u is null or s is null then return new; end if;
  perform net.http_post(
    url := u,
    body := jsonb_build_object('col', new.col, 'id', new.id, 'data', new.data),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', s),
    timeout_milliseconds := 5000);
  return new;
exception when others then
  return new;   -- un problema con le notifiche non deve mai bloccare il salvataggio
end $$;

drop trigger if exists docs_notify on public.docs;
create trigger docs_notify after insert on public.docs
  for each row execute function private.notify_new();

-- "Rigenera codice" scollega anche le notifiche dei telefoni di quella persona
create or replace function public.revoke_person(person text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'Solo amministratore'; end if;
  delete from public.members where person_id = person;
  delete from public.push_subs where person_id = person;
end $$;
