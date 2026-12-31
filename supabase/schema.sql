-- =====================================================================
--  App condominio Casiraghi 600 · struttura del database (Supabase)
--  Da incollare UNA volta in Supabase > SQL Editor > New query > Run.
--  Si può rieseguire senza perdere dati.
-- =====================================================================

-- ---------- configurazione ----------
create table if not exists public.app_config(
  key   text primary key,
  value text not null
);
-- email che possono entrare come amministratore (separate da virgola)
insert into public.app_config(key, value)
values ('admin_emails', 'ing.ernestobruno@gmail.com')
on conflict (key) do nothing;

-- ---------- dispositivi collegati a ogni persona ----------
create table if not exists public.members(
  uid        uuid primary key references auth.users(id) on delete cascade,
  person_id  text not null,
  created_at timestamptz not null default now()
);
create index if not exists members_person_idx on public.members(person_id);

create table if not exists public.login_attempts(
  uid uuid not null,
  ts  timestamptz not null default now()
);
create index if not exists login_attempts_idx on public.login_attempts(uid, ts);

-- ---------- tutti i dati dell'app ----------
create table if not exists public.docs(
  col        text not null,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (col, id)
);
alter table public.docs drop constraint if exists docs_col_ok;
alter table public.docs add constraint docs_col_ok check (col in (
  'people','share','notices','messages','readings','settings','acks','docs',
  'tickets','spaces','bookings','contacts','pdata','adminlog','rtrash','polls','votes'));

alter table public.app_config     enable row level security;
alter table public.members        enable row level security;
alter table public.login_attempts enable row level security;
alter table public.docs           enable row level security;

revoke all on public.app_config, public.members, public.login_attempts from anon, authenticated;
revoke all on public.docs from anon;
grant select, insert, update, delete on public.docs to authenticated;

-- ---------- funzioni di controllo (non esposte) ----------
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.my_pid() returns text
language sql stable security definer set search_path = '' as $$
  select person_id from public.members where uid = auth.uid()
$$;

create or replace function private.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(d.data->>'ruolo',''), 'condomino')
  from public.members m
  join public.docs d on d.col = 'people' and d.id = m.person_id
  where m.uid = auth.uid()
$$;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.my_role() = 'amministratore', false)
$$;

create or replace function private.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(private.my_role() in ('amministratore','consigliere'), false)
$$;

-- stessa regola di unitKey() nell'app
create or replace function private.unit_of(d jsonb) returns text
language sql immutable set search_path = '' as $$
  select case when coalesce(d->>'codice','') <> '' then d->>'codice'
              else coalesce(d->>'scala','') || '-' || coalesce(d->>'interno','') end
$$;

-- stessa regola di safeId() nell'app (per codici unità semplici)
create or replace function private.safe(t text) returns text
language sql immutable set search_path = '' as $$
  select left(regexp_replace(coalesce(t,''), '[^A-Za-z0-9_.~:@+-]', '_', 'g'), 120)
$$;

create or replace function private.my_unit() returns text
language sql stable security definer set search_path = '' as $$
  select private.unit_of(d.data)
  from public.members m
  join public.docs d on d.col = 'people' and d.id = m.person_id
  where m.uid = auth.uid()
$$;

create or replace function private.in_dm(ch text, pid text) returns boolean
language sql immutable set search_path = '' as $$
  select ch like 'dm~%' and pid = any(string_to_array(substr(ch, 4), '~'))
$$;

create or replace function private.can_read(c text, i text, d jsonb) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare pid text := private.my_pid(); r text; sh_vis text;
begin
  if pid is null then return false; end if;
  -- messaggi privati: solo chi partecipa alla conversazione (anche per l'amministratore)
  if c = 'messages' then
    return d->>'ch' = 'generale' or private.in_dm(d->>'ch', pid);
  end if;
  r := private.my_role();
  if r = 'amministratore' then return true; end if;
  case c
    when 'people','notices','acks','settings','docs','tickets','spaces','bookings','contacts','polls' then
      return true;
    when 'votes' then
      return d->>'person' = pid;   -- il voto di ciascuno lo vede solo lui (e l'amministratore)
    when 'share' then
      sh_vis := d->>'vis';
      return i = pid or sh_vis = 'tutti' or (sh_vis = 'consiglieri' and r = 'consigliere');
    when 'messages' then
      return d->>'ch' = 'generale' or private.in_dm(d->>'ch', pid);
    when 'readings' then
      return d->>'unit' = private.my_unit();
    else
      return false;   -- pdata, adminlog, rtrash: solo amministratore
  end case;
end $$;

create or replace function private.can_write(c text, i text, d jsonb) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare pid text := private.my_pid(); r text; u text;
begin
  if pid is null then return false; end if;
  r := private.my_role();
  if r = 'amministratore' then return true; end if;
  case c
    when 'people','share' then return i = pid;
    when 'notices','docs','polls','spaces','contacts' then return r = 'consigliere';
    when 'acks' then return d->>'person' = pid;
    when 'votes' then
      return d->>'person' = pid and i = (d->>'poll') || '~' || pid
        and exists (select 1 from public.docs p where p.col = 'polls' and p.id = d->>'poll'
                    and coalesce((p.data->>'closed')::boolean, false) = false
                    and (coalesce(p.data->>'closesAt','') = '' or p.data->>'closesAt' >= to_char(now() at time zone 'Europe/Rome','YYYY-MM-DD')));
    when 'messages' then
      return d->>'from' = pid and (d->>'ch' = 'generale' or private.in_dm(d->>'ch', pid));
    when 'readings' then
      u := private.my_unit();
      return d->>'unit' = u
         and i = 'r-' || private.safe(u) || '-' || coalesce(d->>'period','')
         and not (d ? 'rettifica');   -- una lettura rettificata la modifica solo l'amministratore
    when 'rtrash' then return d->>'unit' = private.my_unit();
    when 'tickets','bookings' then return r = 'consigliere' or d->>'by' = pid;
    else return false;
  end case;
end $$;

create or replace function private.can_delete(c text, i text, d jsonb) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare pid text := private.my_pid(); r text;
begin
  if pid is null then return false; end if;
  r := private.my_role();
  if r = 'amministratore' then return not (c = 'people' and i = 'p-amministrazione'); end if;
  case c
    when 'notices','docs','tickets','bookings','polls' then return r = 'consigliere' or d->>'by' = pid;
    when 'spaces' then return r = 'consigliere';
    when 'messages' then return d->>'from' = pid;
    when 'acks' then return d->>'person' = pid;
    when 'readings' then return d->>'unit' = private.my_unit() and not (d ? 'rettifica');
    else return false;
  end case;
end $$;

grant execute on all functions in schema private to authenticated;

-- ---------- regole di accesso (RLS) ----------
drop policy if exists docs_select on public.docs;
drop policy if exists docs_insert on public.docs;
drop policy if exists docs_update on public.docs;
drop policy if exists docs_delete on public.docs;

create policy docs_select on public.docs for select to authenticated
  using (private.can_read(col, id, data));
create policy docs_insert on public.docs for insert to authenticated
  with check (private.can_write(col, id, data));
create policy docs_update on public.docs for update to authenticated
  using (private.can_write(col, id, data) and (col <> 'rtrash' or private.is_admin()))
  with check (private.can_write(col, id, data) and (col <> 'rtrash' or private.is_admin()));
create policy docs_delete on public.docs for delete to authenticated
  using (private.can_delete(col, id, data));

-- ---------- protezione dei campi della propria scheda ----------
-- (security invoker: deve vedere il ruolo reale di chi scrive)
create or replace function private.docs_guard() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare allowed text[] := array['consentAt','share','lastSeen'];
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  -- le funzioni dell'app (claim_admin ecc.) e la console Supabase non sono soggette al controllo
  if current_user not in ('authenticated','anon') or private.is_admin() then return new; end if;
  if new.col = 'people' then
    if tg_op = 'INSERT' then
      -- un "salva" su una scheda esistente arriva qui come INSERT ... ON CONFLICT:
      -- il controllo vero lo fa il trigger di UPDATE che scatta subito dopo
      if exists (select 1 from public.docs where col = 'people' and id = new.id) then return new; end if;
      raise exception 'Solo l''amministratore può aggiungere persone';
    end if;
    if (new.data - allowed) is distinct from (old.data - allowed) then
      raise exception 'Puoi modificare solo le tue preferenze';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists docs_guard on public.docs;
create trigger docs_guard before insert or update on public.docs
  for each row execute function private.docs_guard();

-- ---------- funzioni chiamate dall'app ----------
create or replace function public.whoami() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('pid', private.my_pid(), 'role', private.my_role())
$$;

-- il condomino apre il link personale: il dispositivo viene collegato alla sua scheda
create or replace function public.claim_code(code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); pid text; n int;
begin
  if me is null then raise exception 'Sessione non valida'; end if;
  select count(*) into n from public.login_attempts where uid = me and ts > now() - interval '15 minutes';
  if n >= 8 then raise exception 'Troppi tentativi: riprova tra 15 minuti'; end if;
  select id into pid from public.docs
   where col = 'pdata' and lower(data->>'code') = lower(regexp_replace(coalesce(code,''), '\s', '', 'g'))
     and length(coalesce(data->>'code','')) >= 6
   limit 1;
  if pid is null then
    insert into public.login_attempts(uid) values (me);
    return jsonb_build_object('pid', null);
  end if;
  insert into public.members(uid, person_id) values (me, pid)
    on conflict (uid) do update set person_id = excluded.person_id, created_at = now();
  delete from public.login_attempts where uid = me;
  return public.whoami();
end $$;

-- l'amministratore entra con email e password
create or replace function public.claim_admin() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); em text; ok boolean;
begin
  if me is null then raise exception 'Sessione non valida'; end if;
  select lower(email) into em from auth.users where id = me and email_confirmed_at is not null;
  select em is not null and em = any(string_to_array(lower(replace(value,' ','')), ','))
    into ok from public.app_config where key = 'admin_emails';
  if not coalesce(ok, false) then
    return jsonb_build_object('pid', null, 'error', 'Questa email non è abilitata come amministratore');
  end if;
  insert into public.docs(col, id, data)
    values ('people', 'p-amministrazione', '{"nome":"Amministrazione","cognome":"","ruolo":"amministratore"}')
    on conflict (col, id) do update set data = public.docs.data || '{"ruolo":"amministratore"}';
  insert into public.docs(col, id, data)
    values ('settings', 'app', jsonb_build_object('name','Casiraghi 600','period',to_char(now(),'YYYY-MM')))
    on conflict do nothing;
  insert into public.members(uid, person_id) values (me, 'p-amministrazione')
    on conflict (uid) do update set person_id = 'p-amministrazione';
  return public.whoami();
end $$;

-- "Rigenera codice": scollega i dispositivi della persona
create or replace function public.revoke_person(person text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then raise exception 'Solo amministratore'; end if;
  delete from public.members where person_id = person;
end $$;

-- per i consiglieri: quali unità hanno inviato la lettura, senza valori né foto
create or replace function public.readings_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_staff() then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'unit', data->>'unit', 'period', data->>'period', 'ts', data->>'ts', 'by', data->>'by',
      'flags', case when jsonb_array_length(coalesce(data->'flags','[]'::jsonb)) > 0
                    then '["Da verificare"]'::jsonb else '[]'::jsonb end))
    from public.docs where col = 'readings'), '[]'::jsonb);
end $$;

-- risultati dei sondaggi: solo i conteggi, senza dire chi ha votato cosa
create or replace function public.poll_results() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.my_pid() is null then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(poll, jsonb_build_object('voters', voters, 'counts', counts)) from (
    select t1.poll, t1.voters, coalesce((select jsonb_object_agg(x.o, x.n) from (
              select c.value as o, count(*) as n from public.docs v2, jsonb_array_elements_text(coalesce(v2.data->'choice','[]'::jsonb)) c
              where v2.col = 'votes' and v2.data->>'poll' = t1.poll group by c.value) x), '{}'::jsonb) as counts
    from (select v.data->>'poll' as poll, count(*) as voters from public.docs v where v.col = 'votes' group by v.data->>'poll') t1) t), '{}'::jsonb);
end $$;

-- stato degli inviti: telefoni collegati e ultimo accesso con il link (solo amministratore)
create or replace function public.devices_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(person_id, jsonb_build_object('n', n, 'last', last)) from
    (select person_id, count(*) n, max(created_at) last from public.members group by person_id) t), '{}'::jsonb);
end $$;
revoke execute on function public.devices_info() from public, anon;
grant execute on function public.devices_info() to authenticated;

-- elenco dispositivi collegati (solo amministratore)
create or replace function public.devices_count() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_admin() then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(person_id, n) from
    (select person_id, count(*) n from public.members group by person_id) t), '{}'::jsonb);
end $$;

revoke execute on function public.whoami(), public.claim_code(text), public.claim_admin(),
  public.revoke_person(text), public.readings_status(), public.devices_count(), public.poll_results() from public, anon;
grant execute on function public.whoami(), public.claim_code(text), public.claim_admin(),
  public.revoke_person(text), public.readings_status(), public.devices_count(), public.poll_results() to authenticated;

-- ---------- aggiornamenti in tempo reale ----------
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- ---------- spazio file (foto contatori, allegati, documenti) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('files', 'files', false, 20971520)
on conflict (id) do nothing;

drop policy if exists files_read on storage.objects;
drop policy if exists files_insert on storage.objects;
drop policy if exists files_delete on storage.objects;

-- chi può aprire un file: r/ foto contatori (unità e amministratore); u/ allegati (chi li ha caricati e chi può
-- leggere l'avviso, il documento, la segnalazione o il messaggio che li contiene). Gli allegati dei messaggi privati
-- li aprono solo i due interlocutori; nemmeno l'amministratore.
create index if not exists docs_att_idx on public.docs using gin ((data->'att') jsonb_path_ops);
create or replace function private.can_read_file(n text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare pid text := private.my_pid(); f text := split_part(n, '/', 1); att jsonb;
begin
  if pid is null then return false; end if;
  if f = 'r' then return private.is_admin() or split_part(n, '/', 2) = private.safe(private.my_unit()); end if;
  if f = 'u' and split_part(n, '/', 2) = pid then return true; end if;
  att := jsonb_build_array(jsonb_build_object('url', 'sb:' || n));
  if exists (select 1 from public.docs d where d.data->'att' @> att
             and d.col in ('notices','docs','tickets','messages') and private.can_read(d.col, d.id, d.data)
             -- in messaggi e segnalazioni vale solo un file caricato dall'autore: citare il file di un altro non lo apre
             and (d.col not in ('messages','tickets') or coalesce(d.data->>'from', d.data->>'by') = split_part(n, '/', 2))) then return true; end if;
  return private.is_admin()
     and not exists (select 1 from public.docs d where d.data->'att' @> att and d.col = 'messages');
end $$;
grant execute on function private.can_read_file(text) to authenticated;
create policy files_read on storage.objects for select to authenticated using (
  bucket_id = 'files' and private.can_read_file(name));
create policy files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'files' and private.my_pid() is not null and (
    private.is_admin()
    or (split_part(name, '/', 1) = 'u' and split_part(name, '/', 2) = private.my_pid())
    or (split_part(name, '/', 1) = 'r' and split_part(name, '/', 2) = private.safe(private.my_unit()))));
create policy files_delete on storage.objects for delete to authenticated using (
  bucket_id = 'files' and private.is_admin());
