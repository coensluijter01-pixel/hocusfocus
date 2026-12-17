-- HocusFocus 002: stoplicht + hulpvragen, gedeelde timer, snelle check,
-- beurtkiezer, groepjes en een alleen-lezen bordsleutel.
-- Veilig om opnieuw te draaien: gebruikt "if not exists" en "create or replace".

-- ---------- nieuwe kolommen ----------
alter table public.rooms
  add column if not exists board_key         text,          -- alleen-lezen sleutel voor de bordpagina
  add column if not exists timer_ends_at     timestamptz,
  add column if not exists timer_paused_left int,           -- seconden over tijdens pauze
  add column if not exists timer_total       int,
  add column if not exists timer_label       text not null default '',
  add column if not exists poll              jsonb,         -- {id, kind, question, options, open, show}
  add column if not exists picked_student_id uuid,
  add column if not exists picked_name       text,
  add column if not exists picked_at         timestamptz,
  add column if not exists picked_history    uuid[] not null default '{}',
  add column if not exists groups_size       int,
  add column if not exists groups_at         timestamptz;

alter table public.students
  add column if not exists signal      text not null default '',  -- '' | groen | oranje | rood
  add column if not exists signal_at   timestamptz,
  add column if not exists question_at timestamptz,                -- in de wachtrij als niet null
  add column if not exists group_no    int;

create unique index if not exists rooms_board_key_idx on public.rooms(board_key) where board_key is not null;

create table if not exists public.poll_answers (
  poll_id    uuid not null,
  room_id    uuid not null references public.rooms(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  answer     text not null,
  created_at timestamptz not null default now(),
  primary key (poll_id, student_id)
);
create index if not exists poll_answers_room_idx on public.poll_answers(room_id);
alter table public.poll_answers enable row level security;
revoke all on public.poll_answers from anon, authenticated;

-- ---------- hulpfuncties ----------
create or replace function public.kf_timer_json(r public.rooms) returns json
language sql stable set search_path = '' as $$
  select case
    when r.timer_paused_left is not null then json_build_object(
      'running', false, 'paused', true, 'left', r.timer_paused_left,
      'total', r.timer_total, 'label', r.timer_label)
    when r.timer_ends_at is not null then json_build_object(
      'running', r.timer_ends_at > now(), 'paused', false,
      'left', greatest(0, ceil(extract(epoch from r.timer_ends_at - now())))::int,
      'total', r.timer_total, 'label', r.timer_label)
    else null end
$$;

-- Uitslag van de snelle check: aantallen per antwoord (geen namen).
create or replace function public.kf_poll_results(r public.rooms) returns json
language sql stable set search_path = '' as $$
  select case when r.poll is null then null else json_build_object(
    'answered', (select count(*) from public.poll_answers a where a.poll_id = (r.poll->>'id')::uuid),
    'counts', coalesce((select json_object_agg(answer, n) from (
        select a.answer, count(*) n from public.poll_answers a
        where a.poll_id = (r.poll->>'id')::uuid and r.poll->>'kind' <> 'text'
        group by a.answer) x), '{}'::json),
    'texts', case when r.poll->>'kind' = 'text' then coalesce((select json_agg(a.answer order by a.created_at)
        from public.poll_answers a where a.poll_id = (r.poll->>'id')::uuid), '[]'::json) end
  ) end
$$;

-- Leerlingen die de afgelopen 30 seconden iets van zich lieten horen.
create or replace function public.kf_present(p_room uuid) returns setof public.students
language sql stable set search_path = '' as $$
  select * from public.students where room_id = p_room and last_seen > now() - interval '30 seconds'
$$;

-- ---------- docentstand (vervangt versie 001) ----------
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
    'now', now()
  ) into v;
  return v;
end $$;

-- ---------- leerlingstand (vervangt versie 001) ----------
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
    'picked_me', r.picked_student_id = s.id and r.picked_at > now() - interval '60 seconds',
    'group', case when s.group_no is null then null else json_build_object(
      'no', s.group_no,
      'members', (select json_agg(x.name order by lower(x.name)) from public.students x
                  where x.room_id = s.room_id and x.group_no = s.group_no and x.id <> s.id)) end
  );
end $$;

-- ---------- leerling: stoplicht, hulpvraag, antwoord ----------
create or replace function public.kf_student_signal(p_student uuid, p_token text, p_signal text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.students set
    signal = case when p_signal in ('groen', 'oranje', 'rood') then p_signal else '' end,
    signal_at = now(), last_seen = now()
  where id = p_student and token_hash = public.kf_hash(p_token);
end $$;

create or replace function public.kf_student_question(p_student uuid, p_token text, p_ask boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.students set
    question_at = case when p_ask then coalesce(question_at, now()) else null end,
    last_seen = now()
  where id = p_student and token_hash = public.kf_hash(p_token);
end $$;

create or replace function public.kf_student_answer(p_student uuid, p_token text, p_poll uuid, p_answer text)
returns void language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.rooms; v text;
begin
  select * into s from public.students where id = p_student and token_hash = public.kf_hash(p_token);
  if not found then raise exception 'geen toegang' using errcode = '42501'; end if;
  select * into r from public.rooms where id = s.room_id;
  if r.poll is null or (r.poll->>'id')::uuid is distinct from p_poll or not (r.poll->>'open')::boolean then
    raise exception 'deze vraag is gesloten';
  end if;
  v := left(btrim(coalesce(p_answer, '')), 200);
  if v = '' then raise exception 'leeg antwoord'; end if;
  if r.poll->>'kind' = 'choice' and not (r.poll->'options') ? v then raise exception 'onbekend antwoord'; end if;
  if r.poll->>'kind' = 'scale' and v not in ('1', '2', '3', '4', '5') then raise exception 'onbekend antwoord'; end if;
  insert into public.poll_answers(poll_id, room_id, student_id, answer)
  values (p_poll, s.room_id, s.id, v)
  on conflict (poll_id, student_id) do update set answer = excluded.answer, created_at = now();
end $$;

-- ---------- docent: stoplicht en wachtrij ----------
create or replace function public.kf_question_done(p_room uuid, p_token text, p_student uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.students set question_at = null
  where room_id = p_room and (p_student is null or id = p_student);
end $$;

create or replace function public.kf_signals_reset(p_room uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.students set signal = '', signal_at = null where room_id = p_room;
end $$;

-- ---------- docent: timer ----------
create or replace function public.kf_timer(p_room uuid, p_token text, p_action text, p_seconds int, p_label text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.rooms;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select * into r from public.rooms where id = p_room;
  if p_action = 'start' then
    update public.rooms set timer_total = least(greatest(coalesce(p_seconds, 0), 5), 5400),
      timer_ends_at = now() + make_interval(secs => least(greatest(coalesce(p_seconds, 0), 5), 5400)),
      timer_paused_left = null, timer_label = left(coalesce(p_label, ''), 60)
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

-- ---------- docent: snelle check ----------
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
    'options', v_opts, 'open', true, 'show', false)
  where id = p_room;
  delete from public.poll_answers where room_id = p_room;
end $$;

create or replace function public.kf_poll_set(p_room uuid, p_token text, p_open boolean, p_show boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set poll = poll
    || case when p_open is null then '{}'::jsonb else jsonb_build_object('open', p_open) end
    || case when p_show is null then '{}'::jsonb else jsonb_build_object('show', p_show) end
  where id = p_room and poll is not null;
end $$;

create or replace function public.kf_poll_clear(p_room uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set poll = null where id = p_room;
  delete from public.poll_answers where room_id = p_room;
end $$;

-- ---------- docent: beurtkiezer ----------
-- Kiest willekeurig uit wie er is, en slaat iemand pas opnieuw over als iedereen geweest is.
create or replace function public.kf_pick(p_room uuid, p_token text)
returns json language plpgsql security definer set search_path = '' as $$
declare r public.rooms; s public.students;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select * into r from public.rooms where id = p_room;
  select * into s from public.kf_present(p_room) x where not (x.id = any(r.picked_history)) order by random() limit 1;
  if not found then
    r.picked_history := '{}';
    select * into s from public.kf_present(p_room) x
      where x.id is distinct from r.picked_student_id order by random() limit 1;
    if not found then select * into s from public.kf_present(p_room) x order by random() limit 1; end if;
  end if;
  if s.id is null then raise exception 'er is nog niemand binnen'; end if;
  update public.rooms set picked_student_id = s.id, picked_name = s.name, picked_at = now(),
    picked_history = r.picked_history || s.id
  where id = p_room;
  return json_build_object('id', s.id, 'name', s.name);
end $$;

create or replace function public.kf_pick_clear(p_room uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set picked_student_id = null, picked_name = null, picked_at = null where id = p_room;
end $$;

-- ---------- docent: groepjes ----------
create or replace function public.kf_groups(p_room uuid, p_token text, p_size int)
returns void language plpgsql security definer set search_path = '' as $$
declare v_size int; v_n int; v_groups int;
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.students set group_no = null where room_id = p_room;
  if p_size is null or p_size < 2 then
    update public.rooms set groups_size = null, groups_at = null where id = p_room;
    return;
  end if;
  v_size := least(p_size, 8);
  select count(*) into v_n from public.kf_present(p_room);
  if v_n < 2 then raise exception 'er zijn te weinig leerlingen binnen'; end if;
  v_groups := greatest(1, v_n / v_size);   -- afronden naar beneden: nooit iemand alleen
  update public.students s set group_no = g.no
  from (select x.id, 1 + ((row_number() over (order by random())) - 1) % v_groups as no
        from public.kf_present(p_room) x) g
  where s.id = g.id;
  update public.rooms set groups_size = v_size, groups_at = now() where id = p_room;
end $$;

-- ---------- bordpagina (alleen lezen) ----------
create or replace function public.kf_board_key(p_room uuid, p_token text, p_new boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select board_key into v from public.rooms where id = p_room;
  if v is null or p_new then
    v := replace(public.kf_token(), '-', 'x');
    update public.rooms set board_key = v where id = p_room;
  end if;
  return v;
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

-- Docent-acties vanaf het bord of de PowerPoint-dia gaan via de gewone kf_-functies
-- met het docenttoken; het bord zelf kan alleen lezen.

-- ---------- opruimen bij leegmaken klas ----------
create or replace function public.kf_remove_students(p_room uuid, p_token text, p_student uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  delete from public.students where room_id = p_room and (p_student is null or id = p_student);
  if p_student is null then
    update public.rooms set picked_student_id = null, picked_name = null, picked_at = null,
      picked_history = '{}', groups_size = null, groups_at = null where id = p_room;
  end if;
end $$;

-- ---------- rechten ----------
revoke all on function
  public.kf_timer_json(public.rooms), public.kf_poll_results(public.rooms), public.kf_present(uuid)
from public, anon, authenticated;

revoke all on function
  public.kf_student_signal(uuid, text, text), public.kf_student_question(uuid, text, boolean),
  public.kf_student_answer(uuid, text, uuid, text), public.kf_question_done(uuid, text, uuid),
  public.kf_signals_reset(uuid, text), public.kf_timer(uuid, text, text, int, text),
  public.kf_poll_start(uuid, text, text, text, jsonb), public.kf_poll_set(uuid, text, boolean, boolean),
  public.kf_poll_clear(uuid, text), public.kf_pick(uuid, text), public.kf_pick_clear(uuid, text),
  public.kf_groups(uuid, text, int), public.kf_board_key(uuid, text, boolean), public.kf_board_state(text)
from public;

grant execute on function
  public.kf_student_signal(uuid, text, text), public.kf_student_question(uuid, text, boolean),
  public.kf_student_answer(uuid, text, uuid, text), public.kf_question_done(uuid, text, uuid),
  public.kf_signals_reset(uuid, text), public.kf_timer(uuid, text, text, int, text),
  public.kf_poll_start(uuid, text, text, text, jsonb), public.kf_poll_set(uuid, text, boolean, boolean),
  public.kf_poll_clear(uuid, text), public.kf_pick(uuid, text), public.kf_pick_clear(uuid, text),
  public.kf_groups(uuid, text, int), public.kf_board_key(uuid, text, boolean), public.kf_board_state(text)
to anon, authenticated;
