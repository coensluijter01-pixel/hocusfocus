-- HocusFocus 004: beveiliging (limieten, lokaal op slot) en browservergrendeling via de extensie.
-- Draai na 003. Veilig om opnieuw te draaien.

alter table public.rooms
  add column if not exists join_locked  boolean not null default false,   -- geen nieuwe leerlingen
  add column if not exists browser_lock boolean not null default false;   -- extensie sluit andere tabbladen
alter table public.students
  add column if not exists ext_at        timestamptz,                     -- laatste teken van de extensie
  add column if not exists blocked_count int not null default 0;

-- ---------- limieten tegen misbruik ----------
create table if not exists public.rate_hits (
  key  text not null,
  at   timestamptz not null default now()
);
create index if not exists rate_hits_key_idx on public.rate_hits(key, at);
alter table public.rate_hits enable row level security;
revoke all on public.rate_hits from anon, authenticated;

-- Netwerkadres van de aanvrager (zoals Supabase het doorgeeft); lokaal: 'lokaal'.
create or replace function public.kf_client() returns text
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(current_setting('request.headers', true), '')::json->>'cf-connecting-ip',
    nullif(current_setting('request.headers', true), '')::json->>'x-real-ip',
    split_part(nullif(current_setting('request.headers', true), '')::json->>'x-forwarded-for', ',', 1),
    'lokaal')
$$;

-- Gooit een fout als er in het venster al te veel pogingen waren. p_note: deze poging meetellen.
create or replace function public.kf_rate(p_action text, p_max int, p_window interval, p_note boolean default true)
returns void language plpgsql set search_path = '' as $$
declare k text := p_action || ':' || public.kf_client(); n int;
begin
  select count(*) into n from public.rate_hits where key = k and at > now() - p_window;
  if n >= p_max then
    raise exception 'te veel pogingen, probeer het over een paar minuten opnieuw' using errcode = 'PT429';
  end if;
  if p_note then insert into public.rate_hits(key) values (k); end if;
end $$;

create or replace function public.kf_cleanup() returns void
language sql set search_path = '' as $$
  delete from public.students   where last_seen < now() - interval '12 hours';
  delete from public.rooms      where used_at   < now() - interval '120 days';
  delete from public.rate_hits  where at        < now() - interval '1 day';
$$;

-- ---------- vergrendeling: welke websites mogen er open ----------
-- Alleen de hosts uit de actieve lesstand en de focus-website. Bij bevriezen: niets.
create or replace function public.kf_lock_json(r public.rooms) returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    'on', r.browser_lock,
    'frozen', r.frozen,
    'allowed', case when r.frozen then '[]'::json else coalesce((
      select json_agg(distinct h) from (
        select lower(regexp_replace(substring(l->>'url' from '^https?://([^/:?#]+)'), '^www\.', '')) h
        from public.configs c, jsonb_array_elements(c.links) l
        where c.id = r.active_config_id
        union
        select lower(regexp_replace(substring(r.focus->>'url' from '^https?://([^/:?#]+)'), '^www\.', ''))
        where r.focus is not null
      ) x where h is not null and h <> ''), '[]'::json) end)
$$;

-- ---------- docent: slot en vergrendeling ----------
create or replace function public.kf_set_room_flags(p_room uuid, p_token text, p_join_locked boolean, p_browser_lock boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set
    join_locked  = coalesce(p_join_locked, join_locked),
    browser_lock = coalesce(p_browser_lock, browser_lock)
  where id = p_room;
end $$;

-- ---------- extensie: teken van leven + geblokkeerde pogingen ----------
create or replace function public.kf_ext_ping(p_student uuid, p_token text, p_blocked int)
returns json language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.rooms;
begin
  update public.students set
    ext_at = now(),
    blocked_count = blocked_count + least(greatest(coalesce(p_blocked, 0), 0), 50)
  where id = p_student and token_hash = public.kf_hash(p_token)
  returning * into s;
  if not found then return json_build_object('removed', true); end if;
  select * into r from public.rooms where id = s.room_id;
  return json_build_object('removed', false, 'lock', public.kf_lock_json(r));
end $$;

-- ---------- bestaande functies, nu met limieten en vergrendeling ----------
create or replace function public.kf_create_room(p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_code text; v_token text := public.kf_token(); v_id uuid;
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  perform public.kf_rate('create', 15, interval '1 hour');     -- max 15 nieuwe lokalen per uur per netwerk
  perform public.kf_cleanup();
  loop
    v_code := '';
    for i in 1..6 loop
      v_code := v_code || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % 32), 1);
    end loop;
    exit when not exists (select 1 from public.rooms where code = v_code);
  end loop;
  insert into public.rooms(code, name, teacher_hash)
  values (v_code, coalesce(nullif(left(btrim(p_name), 40), ''), 'Mijn lokaal'), public.kf_hash(v_token))
  returning id into v_id;

  insert into public.configs(room_id, name, instruction, links, sort) values
    (v_id, 'Kijk naar voren', 'Laptop half dicht. We bespreken samen de stof.', '[]', 0),
    (v_id, 'Zelfstandig werken', 'Werk aan de opdrachten uit de planner.', '[]', 1);

  return json_build_object('room_id', v_id, 'code', v_code, 'teacher_token', v_token);
end $$;

create or replace function public.kf_join(p_code text, p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare v_room public.rooms; v_token text := public.kf_token(); v_id uuid; v_name text;
begin
  perform public.kf_cleanup();
  v_name := left(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 30);
  if v_name = '' then raise exception 'vul je naam in'; end if;
  perform public.kf_rate('join', 150, interval '10 minutes');  -- een hele school achter één netwerk past erin
  select * into v_room from public.rooms where code = upper(btrim(p_code));
  if not found then
    -- codes raden afremmen; geen fout gooien, anders telt de poging niet mee (rollback)
    perform public.kf_rate('badcode', 40, interval '10 minutes');
    return json_build_object('error', 'onbekende code');
  end if;
  if v_room.join_locked then raise exception 'lokaal op slot' using errcode = 'P0001'; end if;
  if (select count(*) from public.students where room_id = v_room.id) >= 60 then
    raise exception 'lokaal is vol';
  end if;
  insert into public.students(room_id, name, token_hash)
  values (v_room.id, v_name, public.kf_hash(v_token)) returning id into v_id;
  return json_build_object('student_id', v_id, 'student_token', v_token,
                           'room_name', v_room.name, 'code', v_room.code);
end $$;

create or replace function public.kf_teacher_state(p_room uuid, p_token text)
returns json language plpgsql security definer set search_path = '' as $$
declare r public.rooms; v json;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select * into r from public.rooms where id = p_room;
  select json_build_object(
    'room', json_build_object('id', r.id, 'code', r.code, 'name', r.name,
               'active_config_id', r.active_config_id, 'frozen', r.frozen,
               'freeze_message', r.freeze_message, 'has_board', r.board_key is not null,
               'join_locked', r.join_locked, 'browser_lock', r.browser_lock),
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
      'opened', s.focus_opened_at >= (r.focus->>'at')::timestamptz) end,
    'lock', public.kf_lock_json(r),
    'picked_me', r.picked_student_id = s.id and r.picked_at > now() - interval '60 seconds',
    'group', case when s.group_no is null then null else json_build_object(
      'no', s.group_no,
      'members', (select json_agg(x.name order by lower(x.name)) from public.students x
                  where x.room_id = s.room_id and x.group_no = s.group_no and x.id <> s.id)) end
  );
end $$;

-- ---------- rechten ----------
revoke all on function
  public.kf_client(), public.kf_rate(text, int, interval, boolean),
  public.kf_lock_json(public.rooms)
from public, anon, authenticated;
revoke all on function public.kf_set_room_flags(uuid, text, boolean, boolean), public.kf_ext_ping(uuid, text, int) from public;
grant execute on function public.kf_set_room_flags(uuid, text, boolean, boolean), public.kf_ext_ping(uuid, text, int) to anon, authenticated;
