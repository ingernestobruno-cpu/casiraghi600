-- Aggiornamento 3.7.0. Da incollare in Supabase > SQL Editor > Run. Non tocca i dati e si può rieseguire.
-- Comprende anche le regole della 3.6.0 (rettifica.sql).

-- 1. i consiglieri gestiscono numeri utili e spazi comuni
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

-- 2. allegati dei messaggi privati riservati ai due interlocutori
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
drop policy if exists files_read on storage.objects;
create policy files_read on storage.objects for select to authenticated using (
  bucket_id = 'files' and private.can_read_file(name));

-- 3. notifica per i nuovi guasti (con la funzione notify aggiornata)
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
