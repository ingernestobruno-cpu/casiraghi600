-- Aggiornamento 3.7.0: i consiglieri possono aggiungere, modificare ed eliminare numeri utili e spazi comuni.
-- Da incollare in Supabase > SQL Editor > Run. Non tocca i dati e si può rieseguire.
-- Comprende anche le regole della 3.6.0 (rettifica.sql).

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
