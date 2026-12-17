-- HocusFocus 007: docenten met een account, nette namen, vaste websites en focus die iedereen meeneemt.
-- Draai na 006. Veilig om opnieuw te draaien.

-- ======================================================================
-- 1. Docentaccount (Supabase Auth: Microsoft of Google)
-- ======================================================================
-- Een lokaal kan bij een account horen. Dan mag de eigenaar erbij zonder docenttoken,
-- op elk apparaat. De docentlink (token) blijft daarnaast gewoon werken.
alter table public.rooms
  add column if not exists owner_id uuid references auth.users(id) on delete cascade;
create index if not exists rooms_owner_idx on public.rooms(owner_id) where owner_id is not null;

create or replace function public.kf_check_teacher(p_room uuid, p_token text) returns void
language plpgsql set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if not exists (
    select 1 from public.rooms where id = p_room and (
      (p_token is not null and teacher_hash = public.kf_hash(p_token))
      or (v_uid is not null and owner_id = v_uid))
  ) then
    raise exception 'geen toegang' using errcode = '42501';
  end if;
  update public.rooms set used_at = now() where id = p_room and used_at < now() - interval '1 hour';
end $$;

-- Opruimen: leerlingen na 12 uur. Lokalen zonder account na 120 dagen zonder gebruik,
-- lokalen van een account na 400 dagen zonder gebruik (een schooljaar overslaan mag).
create or replace function public.kf_cleanup() returns void
language sql set search_path = '' as $$
  delete from public.students   where last_seen < now() - interval '12 hours';
  delete from public.rooms      where owner_id is null     and used_at < now() - interval '120 days';
  delete from public.rooms      where owner_id is not null and used_at < now() - interval '400 days';
  delete from public.rate_hits  where at        < now() - interval '1 day';
$$;

create or replace function public.kf_create_room(p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_code text; v_token text := public.kf_token(); v_id uuid;
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  perform public.kf_rate('create', 60, interval '1 hour');     -- max 60 nieuwe lokalen per uur per netwerk (hele school)
  perform public.kf_cleanup();
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % 32), 1);
    end loop;
    exit when not exists (select 1 from public.rooms where code = v_code);
  end loop;
  insert into public.rooms(code, name, teacher_hash, owner_id)
  values (v_code, coalesce(nullif(left(btrim(p_name), 40), ''), 'Mijn lokaal'), public.kf_hash(v_token), auth.uid())
  returning id into v_id;

  insert into public.configs(room_id, name, instruction, links, sort) values
    (v_id, 'Kijk naar voren', 'Laptop half dicht. We bespreken samen de stof.', '[]', 0),
    (v_id, 'Zelfstandig werken', 'Werk aan de opdrachten uit de planner.', '[]', 1);

  return json_build_object('room_id', v_id, 'code', v_code, 'teacher_token', v_token);
end $$;

-- Mijn lokalen (ingelogde docent).
create or replace function public.kf_my_rooms()
returns json language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'niet ingelogd' using errcode = '42501'; end if;
  return coalesce((select json_agg(json_build_object('id', id, 'code', code, 'name', name) order by lower(name), created_at)
                   from public.rooms where owner_id = v_uid), '[]'::json);
end $$;

-- Lokalen van dit apparaat (met docenttoken) aan het account koppelen. p_rooms: [{id, token}]
create or replace function public.kf_claim_rooms(p_rooms jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); e jsonb; n int := 0;
begin
  if v_uid is null then raise exception 'niet ingelogd' using errcode = '42501'; end if;
  if jsonb_typeof(p_rooms) is distinct from 'array' then return 0; end if;
  perform public.kf_rate('claim', 300, interval '10 minutes');
  for e in select x from jsonb_array_elements(p_rooms) x limit 100 loop
    continue when coalesce(e->>'id', '') !~ '^[0-9a-f-]{36}$' or coalesce(e->>'token', '') = '';
    update public.rooms set owner_id = v_uid
    where id = (e->>'id')::uuid and teacher_hash = public.kf_hash(e->>'token')
      and (owner_id is null or owner_id = v_uid);
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Nieuwe docentlink maken (de oude werkt daarna niet meer).
create or replace function public.kf_new_teacher_token(p_room uuid, p_token text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_token text := public.kf_token();
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set teacher_hash = public.kf_hash(v_token) where id = p_room;
  return v_token;
end $$;

-- Account en alle lokalen ervan verwijderen (AVG: recht op verwijdering).
create or replace function public.kf_delete_account()
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'niet ingelogd' using errcode = '42501'; end if;
  delete from public.rooms where owner_id = v_uid;
  delete from auth.users where id = v_uid;
end $$;

-- ======================================================================
-- 2. Nette namen
-- ======================================================================
-- Geeft de opgeschoonde naam terug, of null als de naam niet kan.
-- Controle gebeurt op een "sleutel": kleine letters, cijfers als letters (k4nk3r), zonder accenten
-- en zonder dubbele letters, zodat kaaaanker en k a n k e r ook opvallen.
create or replace function public.kf_clean_name(p text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text; k text; joined text; words text[]; v_first text; v_last text;
  -- woord begint hiermee (ook samenstellingen als kankerlijer)
  bad_prefix constant text[] := array[
    'kanker', 'tering', 'tyfus', 'typhus', 'kolere', 'klere', 'neuk', 'mongool', 'debiel', 'flikker', 'pedo',
    'hitler', 'fuck', 'bitch', 'penis', 'vagina', 'porn', 'dildo', 'retard', 'klootzak', 'hoer', 'piemel',
    'tieten', 'kontgat', 'sukkel', 'lesbo', 'faggot', 'poep', 'schijt', 'kakker', 'downie', 'autist',
    'motherf', 'asshole', 'onlyfans', 'pornhub', 'kutk', 'kutw', 'kutj', 'kuth', 'kutz', 'kuts'];
  -- precies dit woord (korte woorden die ook in echte namen voorkomen, zoals Kutlu of Lulu)
  bad_word constant text[] := array[
    'kut', 'lul', 'pik', 'sex', 'seks', 'sexy', 'slet', 'homo', 'gay', 'tiet', 'pis', 'shit', 'nazi', 'neger',
    'nigger', 'nigga', 'nikker', 'drol', 'reet', 'aars', 'eikel', 'dombo', 'loser', 'noob', 'cock', 'cunt',
    'ass', 'butt', 'idioot', 'debiel', 'kak', 'scheet',
    -- zich voordoen als docent of geen naam
    'docent', 'leraar', 'lerares', 'meester', 'juf', 'juffrouw', 'meneer', 'mevrouw', 'mr', 'mevr', 'dhr',
    'admin', 'teacher', 'anoniem', 'niemand', 'naam', 'voornaam', 'hocusfocus'];
  -- hele naam (bekende grapnamen)
  bad_full constant text[] := array['bendover', 'mikehunt', 'mikeoxlong', 'hughjass', 'hughmungus', 'amandahugandkis'];
begin
  -- sleutel
  k := translate(lower(coalesce(p, '')), '0134578@$!|', 'oieastbasil');
  k := translate(k, 'àáâäãåèéêëìíîïòóôöõùúûüýÿçñşğı', 'aaaaaaeeeeiiiiooooouuuuyycnsgi');
  k := regexp_replace(k, '[^a-z ]', ' ', 'g');
  k := btrim(regexp_replace(regexp_replace(k, '(.)\1+', '\1', 'g'), '\s+', ' ', 'g'));
  words := string_to_array(k, ' ');
  joined := replace(k, ' ', '');
  if exists (select 1 from unnest(words) w, unnest(bad_prefix) b
             where w like regexp_replace(b, '(.)\1+', '\1', 'g') || '%')
     or exists (select 1 from unnest(words) w, unnest(bad_word) b
                where w = regexp_replace(b, '(.)\1+', '\1', 'g'))
     or exists (select 1 from unnest(bad_word || bad_full) b
                where joined = regexp_replace(b, '(.)\1+', '\1', 'g'))
     or exists (select 1 from unnest(bad_prefix) b
                where joined like regexp_replace(b, '(.)\1+', '\1', 'g') || '%')
  then
    return null;
  end if;

  -- naam zoals hij getoond wordt: alleen letters (ook é, ü, ş), spatie, punt, koppelteken en apostrof
  v := regexp_replace(coalesce(p, ''), '[^A-Za-zÀ-ÖØ-öø-ÿĀ-ž .''’-]', '', 'g');
  v := regexp_replace(v, '([^. ])\1{2,}', '\1\1', 'g');        -- Saaaam -> Saam
  v := regexp_replace(v, '\s*-\s*', '-', 'g');
  v := regexp_replace(v, '\.{2,}', '.', 'g');
  v := btrim(regexp_replace(v, '\s+', ' ', 'g'), ' -''’');
  -- Alleen de voornaam, met hooguit de eerste letter van de achternaam (AVG, en zo zijn twee
  -- Sams uit elkaar te houden): Anna de Vries -> Anna V.
  words := string_to_array(v, ' ');
  v_first := left(btrim(words[1], '.-''’'), 20);
  if length(regexp_replace(v_first, '[^A-Za-zÀ-ÖØ-öø-ÿĀ-ž]', '', 'g')) < 2 then return null; end if;
  if v_first = upper(v_first) and length(v_first) > 3 then v_first := initcap(lower(v_first)); end if;   -- SAMIRA -> Samira
  v_first := upper(left(v_first, 1)) || substr(v_first, 2);
  if cardinality(words) = 1 then return v_first; end if;
  v_last := left(regexp_replace(words[cardinality(words)], '[^A-Za-zÀ-ÖØ-öø-ÿĀ-ž]', '', 'g'), 1);
  if v_last = '' then return v_first; end if;
  return v_first || ' ' || upper(v_last) || '.';
end $$;

create or replace function public.kf_join(p_code text, p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare v_room public.rooms; v_token text := public.kf_token(); v_id uuid; v_name text;
begin
  perform public.kf_cleanup();
  if btrim(coalesce(p_name, '')) = '' then raise exception 'vul je naam in'; end if;
  perform public.kf_rate('join', 2000, interval '10 minutes'); -- alleen tegen overspoelen: een hele school deelt vaak één adres
  select * into v_room from public.rooms where code = upper(btrim(p_code));
  if not found then
    -- codes raden afremmen; geen fout gooien, anders telt de poging niet mee (rollback)
    perform public.kf_rate('badcode', 200, interval '10 minutes');
    return json_build_object('error', 'onbekende code');
  end if;
  v_name := public.kf_clean_name(p_name);
  if v_name is null then raise exception 'naam niet toegestaan' using errcode = 'P0001'; end if;
  if v_room.join_locked then raise exception 'lokaal op slot' using errcode = 'P0001'; end if;
  if (select count(*) from public.students where room_id = v_room.id) >= 60 then
    raise exception 'lokaal is vol';
  end if;
  -- niemand kan meedoen onder de naam van iemand die nu in de les zit
  if exists (select 1 from public.students where room_id = v_room.id and lower(name) = lower(v_name)
             and last_seen > now() - interval '2 minutes') then
    raise exception 'naam bezet' using errcode = 'P0001';
  end if;
  insert into public.students(room_id, name, token_hash)
  values (v_room.id, v_name, public.kf_hash(v_token)) returning id into v_id;
  return json_build_object('student_id', v_id, 'student_token', v_token,
                           'room_name', v_room.name, 'code', v_room.code, 'name', v_name);
end $$;

-- Docent past de naam van een leerling aan.
create or replace function public.kf_rename_student(p_room uuid, p_token text, p_student uuid, p_name text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_name text := public.kf_clean_name(p_name);
begin
  perform public.kf_check_teacher(p_room, p_token);
  if v_name is null then raise exception 'naam niet toegestaan' using errcode = 'P0001'; end if;
  update public.students set name = v_name where id = p_student and room_id = p_room;
  update public.rooms set picked_name = v_name where id = p_room and picked_student_id = p_student;
  return v_name;
end $$;

-- ======================================================================
-- 3. Vaste websites ("Altijd toegestaan"), tot 80 per lokaal
-- ======================================================================
create or replace function public.kf_host(p_room uuid, p_token text, p_host text, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare h text := public.kf_clean_host(p_host);
begin
  perform public.kf_check_teacher(p_room, p_token);
  if h is null then raise exception 'ongeldige website'; end if;
  if p_action = 'allow' then
    if (select cardinality(extra_hosts) >= 80 and not (h = any(extra_hosts)) from public.rooms where id = p_room) then
      raise exception 'de lijst is vol (80 websites)';
    end if;
    update public.rooms set
      extra_hosts = case when h = any(extra_hosts) then extra_hosts else extra_hosts || h end,
      blocked_hosts = coalesce((select jsonb_agg(e) from jsonb_array_elements(blocked_hosts) e where e->>'host' <> h), '[]'::jsonb)
    where id = p_room;
  elsif p_action = 'remove' then
    update public.rooms set extra_hosts = array_remove(extra_hosts, h) where id = p_room;
  elsif p_action = 'dismiss' then
    update public.rooms set
      blocked_hosts = coalesce((select jsonb_agg(e) from jsonb_array_elements(blocked_hosts) e where e->>'host' <> h), '[]'::jsonb)
    where id = p_room;
  end if;
end $$;

-- De hele lijst in één keer zetten (pakketten aan- en uitzetten). Volgorde blijft staan, dubbele weg.
create or replace function public.kf_hosts_set(p_room uuid, p_token text, p_hosts text[])
returns json language plpgsql security definer set search_path = '' as $$
declare v text[];
begin
  perform public.kf_check_teacher(p_room, p_token);
  select coalesce(array_agg(h order by first_pos), '{}') into v from (
    select h, min(pos) first_pos from (
      select public.kf_clean_host(x) h, pos from unnest(coalesce(p_hosts, '{}')) with ordinality t(x, pos)
    ) a where h is not null and h like '%.%' group by h order by min(pos) limit 80
  ) b;
  update public.rooms set
    extra_hosts = v,
    blocked_hosts = coalesce((select jsonb_agg(e) from jsonb_array_elements(blocked_hosts) e where not (e->>'host' = any(v))), '[]'::jsonb)
  where id = p_room;
  return to_json(v);
end $$;

-- ======================================================================
-- 4. Focus: iedereen naar dezelfde website, desnoods alleen die website
-- ======================================================================
create or replace function public.kf_set_focus(p_room uuid, p_token text, p_title text, p_url text, p_strict boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_url text := btrim(coalesce(p_url, '')); v_title text;
begin
  perform public.kf_check_teacher(p_room, p_token);
  if v_url = '' then
    update public.rooms set focus = null where id = p_room;
    return;
  end if;
  if v_url !~* '^https?://' then v_url := 'https://' || v_url; end if;
  if length(v_url) > 600 then raise exception 'adres is te lang'; end if;
  if public.kf_clean_host(v_url) is null then raise exception 'ongeldige website'; end if;
  v_title := coalesce(nullif(left(btrim(coalesce(p_title, '')), 60), ''),
                      regexp_replace(v_url, '^https?://(www\.)?([^/]+).*$', '\2'));
  update public.rooms set focus = jsonb_build_object('title', v_title, 'url', v_url, 'at', now(),
                                                     'strict', coalesce(p_strict, false))
  where id = p_room;
end $$;

-- Oude aanroep (zonder p_strict) blijft werken.
create or replace function public.kf_set_focus(p_room uuid, p_token text, p_title text, p_url text)
returns void language sql security definer set search_path = '' as $$
  select public.kf_set_focus(p_room, p_token, p_title, p_url, false)
$$;

-- Wat de extensie mag openen. Bij focus met "alleen deze website": alleen die website
-- en de vaste websites. Bij bevriezen: niets. 'focus' laat de extensie de website openen.
create or replace function public.kf_lock_json(r public.rooms) returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    -- alleen vergrendeld als het docentenscherm de afgelopen 10 minuten open was (de les loopt)
    'on', r.browser_lock and r.teacher_seen_at > now() - interval '10 minutes',
    'frozen', r.frozen,
    'strict', r.focus is not null and coalesce((r.focus->>'strict')::boolean, false),
    'focus', case when r.focus is null or r.frozen then null
                  else json_build_object('url', r.focus->>'url', 'at', r.focus->>'at') end,
    'allowed', case when r.frozen then '[]'::json else coalesce((
      select json_agg(distinct h) from (
        select lower(regexp_replace(substring(l->>'url' from '^https?://([^/:?#]+)'), '^www\.', '')) h
        from public.configs c, jsonb_array_elements(c.links) l
        where c.id = r.active_config_id
          and not (r.focus is not null and coalesce((r.focus->>'strict')::boolean, false))
        union
        select lower(regexp_replace(substring(r.focus->>'url' from '^https?://([^/:?#]+)'), '^www\.', ''))
        where r.focus is not null
        union
        select unnest(r.extra_hosts)
      ) x where h is not null and h <> ''), '[]'::json) end)
$$;

-- ======================================================================
-- Standen opnieuw: met naam (docent kan hem aanpassen), focus.strict en eigenaar
-- ======================================================================
create or replace function public.kf_student_poll(p_student uuid, p_token text, p_status text, p_label text)
returns json language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.rooms; c public.configs; v_status text;
begin
  select * into s from public.students where id = p_student and token_hash = public.kf_hash(p_token);
  if not found then
    return json_build_object('removed', true);
  end if;
  v_status := case when p_status in ('focus', 'link', 'weg') then p_status else 'focus' end;
  update public.students set
    last_seen = now(),
    status = v_status,
    status_label = case when v_status = 'link' then left(coalesce(p_label, ''), 60) else '' end,
    status_since = case when status is distinct from v_status then now() else status_since end,
    away_count = away_count + case when v_status = 'weg' and status <> 'weg' then 1 else 0 end
  where id = p_student
  returning * into s;

  select * into r from public.rooms where id = s.room_id;
  select * into c from public.configs where id = r.active_config_id;
  return json_build_object(
    'removed', false,
    'name', s.name,
    'room_name', r.name,
    'frozen', r.frozen,
    'freeze_message', r.freeze_message,
    'config', case when c.id is null then null else
      json_build_object('id', c.id, 'name', c.name, 'instruction', c.instruction, 'links', c.links) end,
    'signal', s.signal,
    'in_queue', s.question_at is not null,
    'queue_position', case when s.question_at is null then null else
      (select count(*) from public.students x where x.room_id = s.room_id and x.question_at is not null
         and x.question_at <= s.question_at) end,
    'timer', public.kf_timer_json(r),
    'poll', case when r.poll is null then null else json_build_object(
      'id', r.poll->'id', 'kind', r.poll->'kind', 'question', r.poll->'question',
      'options', r.poll->'options', 'open', r.poll->'open',
      'my_answer', (select a.answer from public.poll_answers a where a.student_id = s.id and a.poll_id = (r.poll->>'id')::uuid)) end,
    'focus', case when r.focus is null then null else json_build_object(
      'title', r.focus->'title', 'url', r.focus->'url', 'at', r.focus->'at',
      'strict', coalesce((r.focus->>'strict')::boolean, false),
      'opened', s.focus_opened_at >= (r.focus->>'at')::timestamptz) end,
    'lock', public.kf_lock_json(r),
    'picked_me', r.picked_student_id = s.id and r.picked_at > now() - interval '60 seconds',
    'group', case when s.group_no is null then null else json_build_object(
      'no', s.group_no,
      'members', (select json_agg(x.name order by lower(x.name)) from public.students x
                  where x.room_id = s.room_id and x.group_no = s.group_no and x.id <> s.id)) end
  );
end $$;

create or replace function public.kf_teacher_state(p_room uuid, p_token text)
returns json language plpgsql security definer set search_path = '' as $$
declare r public.rooms; v json;
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set teacher_seen_at = now()
  where id = p_room and (teacher_seen_at is null or teacher_seen_at < now() - interval '20 seconds');
  select * into r from public.rooms where id = p_room;
  select json_build_object(
    'room', json_build_object('id', r.id, 'code', r.code, 'name', r.name,
               'active_config_id', r.active_config_id, 'frozen', r.frozen,
               'freeze_message', r.freeze_message, 'has_board', r.board_key is not null,
               'join_locked', r.join_locked, 'browser_lock', r.browser_lock,
               'extra_hosts', to_json(r.extra_hosts), 'blocked_hosts', r.blocked_hosts,
               'owned', r.owner_id is not null, 'mine', r.owner_id is not distinct from auth.uid() and r.owner_id is not null),
    'configs', coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name,
               'instruction', c.instruction, 'links', c.links) order by c.sort, c.created_at)
             from public.configs c where c.room_id = p_room), '[]'),
    'students', coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name,
               'status', s.status, 'status_label', s.status_label,
               'away_seconds', extract(epoch from now() - s.status_since)::int,
               'away_count', s.away_count,
               'seen_seconds', extract(epoch from now() - s.last_seen)::int,
               'signal', s.signal,
               'question_seconds', case when s.question_at is null then null
                                   else extract(epoch from now() - s.question_at)::int end,
               'question_at', s.question_at,
               'group_no', s.group_no,
               'protected', s.ext_at > now() - interval '75 seconds',
               'blocked_count', s.blocked_count,
               'focus_opened', r.focus is not null and s.focus_opened_at >= (r.focus->>'at')::timestamptz,
               'answer', (select a.answer from public.poll_answers a
                          where a.student_id = s.id and a.poll_id = (r.poll->>'id')::uuid))
             order by lower(s.name))
             from public.students s where s.room_id = p_room), '[]'),
    'timer', public.kf_timer_json(r),
    'poll', r.poll,
    'results', public.kf_poll_results(r),
    'picked', case when r.picked_student_id is null then null
              else json_build_object('id', r.picked_student_id, 'name', r.picked_name,
                                     'seconds', extract(epoch from now() - r.picked_at)::int) end,
    'groups_size', r.groups_size,
    'focus', r.focus,
    'now', now()
  ) into v;
  return v;
end $$;

-- ---------- rechten ----------
revoke all on function public.kf_clean_name(text) from public, anon, authenticated;
revoke all on function
  public.kf_rename_student(uuid, text, uuid, text), public.kf_hosts_set(uuid, text, text[]),
  public.kf_set_focus(uuid, text, text, text, boolean), public.kf_new_teacher_token(uuid, text),
  public.kf_my_rooms(), public.kf_claim_rooms(jsonb), public.kf_delete_account()
from public;
grant execute on function
  public.kf_rename_student(uuid, text, uuid, text), public.kf_hosts_set(uuid, text, text[]),
  public.kf_set_focus(uuid, text, text, text, boolean), public.kf_new_teacher_token(uuid, text)
to anon, authenticated;
-- Supabase geeft nieuwe functies standaard ook aan anon: alleen ingelogde docenten
revoke all on function public.kf_my_rooms(), public.kf_claim_rooms(jsonb), public.kf_delete_account() from anon;
grant execute on function public.kf_my_rooms(), public.kf_claim_rooms(jsonb), public.kf_delete_account() to authenticated;
