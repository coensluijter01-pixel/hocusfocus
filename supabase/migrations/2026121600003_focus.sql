-- HocusFocus 003: Focus (één website voor iedereen), bord toont het nieuwste onderdeel, kf_ping.
-- Draai na 002. Veilig om opnieuw te draaien.

alter table public.rooms    add column if not exists focus jsonb;               -- {title, url, at}
alter table public.students add column if not exists focus_opened_at timestamptz;
alter table public.rooms    add column if not exists timer_started_at timestamptz;

-- Timer en snelle check onthouden wanneer ze startten (voor het bord).
create or replace function public.kf_timer(p_room uuid, p_token text, p_action text, p_seconds int, p_label text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select * into r from public.rooms where id = p_room;
  if p_action = 'start' then
    update public.rooms set timer_total = least(greatest(coalesce(p_seconds, 0), 5), 5400),
      timer_ends_at = now() + make_interval(secs => least(greatest(coalesce(p_seconds, 0), 5), 5400)),
      timer_paused_left = null, timer_label = left(coalesce(p_label, ''), 60), timer_started_at = now()
    where id = p_room;
  elsif p_action = 'pause' and r.timer_ends_at is not null and r.timer_paused_left is null then
    update public.rooms set timer_paused_left = greatest(0, ceil(extract(epoch from r.timer_ends_at - now())))::int
    where id = p_room;
  elsif p_action = 'resume' and r.timer_paused_left is not null then
    update public.rooms set timer_ends_at = now() + make_interval(secs => r.timer_paused_left), timer_paused_left = null
    where id = p_room;
  elsif p_action = 'add' and (r.timer_ends_at is not null or r.timer_paused_left is not null) then
    update public.rooms set
      timer_ends_at = case when r.timer_paused_left is null
                      then greatest(r.timer_ends_at, now()) + make_interval(secs => coalesce(p_seconds, 60)) else r.timer_ends_at end,
      timer_paused_left = case when r.timer_paused_left is not null then r.timer_paused_left + coalesce(p_seconds, 60) end,
      timer_total = r.timer_total + coalesce(p_seconds, 60)
    where id = p_room;
  elsif p_action = 'stop' then
    update public.rooms set timer_ends_at = null, timer_paused_left = null, timer_total = null, timer_label = ''
    where id = p_room;
  end if;
end $$;

create or replace function public.kf_poll_start(p_room uuid, p_token text, p_kind text, p_question text, p_options jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_opts jsonb := '[]'::jsonb; e text;
begin
  perform public.kf_check_teacher(p_room, p_token);
  if p_kind not in ('choice', 'scale', 'text') then raise exception 'onbekend soort vraag'; end if;
  if p_kind = 'choice' then
    for e in select btrim(x) from jsonb_array_elements_text(coalesce(p_options, '[]')) with ordinality t(x, i)
             where btrim(x) <> '' order by i loop
      continue when v_opts ? left(e, 80);
      v_opts := v_opts || to_jsonb(left(e, 80));
      exit when jsonb_array_length(v_opts) >= 6;
    end loop;
    if jsonb_array_length(v_opts) < 2 then raise exception 'geef minstens twee antwoorden'; end if;
  end if;
  update public.rooms set poll = jsonb_build_object(
    'id', gen_random_uuid(), 'kind', p_kind,
    'question', left(coalesce(btrim(p_question), ''), 200),
    'options', v_opts, 'open', true, 'show', false, 'at', now())
  where id = p_room;
  delete from public.poll_answers where room_id = p_room;
end $$;

-- Lichte controle of de database wakker is (alleen lezen, geen gegevens).
create or replace function public.kf_ping() returns text
language sql stable set search_path = '' as $$ select 'ok'::text $$;


-- ---------- docent: focus zetten of opheffen ----------
create or replace function public.kf_set_focus(p_room uuid, p_token text, p_title text, p_url text)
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
  v_title := coalesce(nullif(left(btrim(coalesce(p_title, '')), 60), ''),
                      regexp_replace(v_url, '^https?://(www\.)?([^/]+).*$', '\2'));
  update public.rooms set focus = jsonb_build_object('title', v_title, 'url', v_url, 'at', now())
  where id = p_room;
end $$;

-- ---------- leerling: focus-website geopend ----------
create or replace function public.kf_student_focus_opened(p_student uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.students set focus_opened_at = now(), last_seen = now()
  where id = p_student and token_hash = public.kf_hash(p_token);
end $$;

-- ---------- standen opnieuw, nu met focus ----------
create or replace function public.kf_teacher_state(p_room uuid, p_token text)
returns json language plpgsql security definer set search_path = '' as $$
declare r public.rooms; v json;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select * into r from public.rooms where id = p_room;
  select json_build_object(
    'room', json_build_object('id', r.id, 'code', r.code, 'name', r.name,
               'active_config_id', r.active_config_id, 'frozen', r.frozen,
               'freeze_message', r.freeze_message, 'has_board', r.board_key is not null),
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
    'picked_me', r.picked_student_id = s.id and r.picked_at > now() - interval '60 seconds',
    'group', case when s.group_no is null then null else json_build_object(
      'no', s.group_no,
      'members', (select json_agg(x.name order by lower(x.name)) from public.students x
                  where x.room_id = s.room_id and x.group_no = s.group_no and x.id <> s.id)) end
  );
end $$;

create or replace function public.kf_board_state(p_key text)
returns json language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  select * into r from public.rooms where board_key = p_key and p_key is not null;
  if not found then raise exception 'onbekend bord' using errcode = 'P0002'; end if;
  return json_build_object(
    'code', r.code, 'name', r.name, 'frozen', r.frozen,
    'present', (select count(*) from public.kf_present(r.id)),
    'signals', (select json_build_object(
        'groen', count(*) filter (where signal = 'groen'),
        'oranje', count(*) filter (where signal = 'oranje'),
        'rood', count(*) filter (where signal = 'rood'))
      from public.kf_present(r.id)),
    'focus', case when r.focus is null then null else json_build_object('title', r.focus->'title', 'url', r.focus->'url') end,
    -- hoe lang geleden elk onderdeel startte: het bord toont het nieuwste
    'ago', json_build_object(
      'beurt',    case when r.picked_at is not null then extract(epoch from now() - r.picked_at)::int end,
      'check',    case when r.poll is not null then extract(epoch from now() - coalesce((r.poll->>'at')::timestamptz, now() - interval '1 day'))::int end,
      'focus',    case when r.focus is not null then extract(epoch from now() - (r.focus->>'at')::timestamptz)::int end,
      'groepjes', case when r.groups_at is not null and r.groups_size is not null then extract(epoch from now() - r.groups_at)::int end,
      'timer',    case when r.timer_ends_at is not null or r.timer_paused_left is not null
                    then extract(epoch from now() - coalesce(r.timer_started_at, now() - interval '1 day'))::int end),
    'queue', (select count(*) from public.students where room_id = r.id and question_at is not null),
    'timer', public.kf_timer_json(r),
    'poll', case when r.poll is null then null else json_build_object(
      'id', r.poll->'id', 'kind', r.poll->'kind', 'question', r.poll->'question',
      'options', r.poll->'options', 'open', r.poll->'open', 'show', r.poll->'show') end,
    'results', case when r.poll is not null and (r.poll->>'show')::boolean
               then public.kf_poll_results(r)
               else json_build_object('answered',
                 (select count(*) from public.poll_answers a where a.poll_id = (r.poll->>'id')::uuid)) end,
    'picked', case when r.picked_student_id is null then null
              else json_build_object('name', r.picked_name, 'seconds', extract(epoch from now() - r.picked_at)::int) end,
    'groups', case when r.groups_size is null then null else (
      select json_agg(json_build_object('no', g.group_no, 'members', g.members) order by g.group_no) from (
        select group_no, json_agg(name order by lower(name)) members from public.students
        where room_id = r.id and group_no is not null group by group_no) g) end
  );
end $$;

-- ---------- rechten ----------
revoke all on function public.kf_set_focus(uuid, text, text, text), public.kf_student_focus_opened(uuid, text), public.kf_ping() from public;
grant execute on function public.kf_set_focus(uuid, text, text, text), public.kf_student_focus_opened(uuid, text), public.kf_ping() to anon, authenticated;
