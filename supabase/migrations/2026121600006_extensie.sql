-- HocusFocus 006: extensie ontgrendelt na de les, geblokkeerde hosts toestaan.
-- Draai na 005. Veilig om opnieuw te draaien.

alter table public.rooms
  add column if not exists extra_hosts   text[] not null default '{}',   -- altijd toegestaan in dit lokaal (bijv. inlogdomein van een methode)
  add column if not exists blocked_hosts jsonb  not null default '[]',    -- [{host, n, at}] laatst tegengehouden, max 20
  add column if not exists teacher_seen_at timestamptz;                   -- docentenscherm laatst open

-- Alleen een geldige hostnaam (kleine letters, zonder www., zonder pad).
create or replace function public.kf_clean_host(p text) returns text
language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(lower(regexp_replace(btrim(coalesce(p, '')), '^(https?://)?(www\.)?([^/:?#\s]+).*$', '\3')),
                '[^a-z0-9.-]', '', 'g'), '')
$$;

create or replace function public.kf_lock_json(r public.rooms) returns json
language sql stable set search_path = '' as $$
  select json_build_object(
    -- alleen vergrendeld als het docentenscherm de afgelopen 10 minuten open was (de les loopt)
    'on', r.browser_lock and r.teacher_seen_at > now() - interval '10 minutes',
    'frozen', r.frozen,
    'allowed', case when r.frozen then '[]'::json else coalesce((
      select json_agg(distinct h) from (
        select lower(regexp_replace(substring(l->>'url' from '^https?://([^/:?#]+)'), '^www\.', '')) h
        from public.configs c, jsonb_array_elements(c.links) l
        where c.id = r.active_config_id
        union
        select lower(regexp_replace(substring(r.focus->>'url' from '^https?://([^/:?#]+)'), '^www\.', ''))
        where r.focus is not null
        union
        select unnest(r.extra_hosts)
      ) x where h is not null and h <> ''), '[]'::json) end)
$$;

-- Extensie meldt zich. Vergrendeld blijft alleen een leerling die de afgelopen 10 minuten
-- echt in de les was (de pagina ververst dan elke paar seconden). Klapt iemand zijn laptop dicht,
-- dan geeft de server na 10 minuten "niet vergrendeld" en gaat de browser vanzelf open.
create or replace function public.kf_ext_ping(p_student uuid, p_token text, p_blocked int, p_hosts text[])
returns json language plpgsql security definer set search_path = '' as $$
declare s public.students; r public.rooms; v_lock json; h text; v_list jsonb;
begin
  update public.students set
    ext_at = now(),
    blocked_count = blocked_count + least(greatest(coalesce(p_blocked, 0), 0), 50)
  where id = p_student and token_hash = public.kf_hash(p_token)
  returning * into s;
  if not found then return json_build_object('removed', true); end if;
  select * into r from public.rooms where id = s.room_id;

  -- geblokkeerde hosts bijhouden (niet wat al mag), laatste 20
  if p_hosts is not null then
    v_list := r.blocked_hosts;
    foreach h in array p_hosts[1:10] loop
      h := public.kf_clean_host(h);
      continue when h is null or h = any(r.extra_hosts);
      v_list := coalesce((select jsonb_agg(e) from jsonb_array_elements(v_list) e where e->>'host' <> h), '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('host', h, 'at', now(),
             'n', coalesce((select (e->>'n')::int from jsonb_array_elements(v_list) e where e->>'host' = h), 0) + 1));
    end loop;
    select coalesce(jsonb_agg(e order by (e->>'at') desc), '[]'::jsonb) into v_list
    from (select e from jsonb_array_elements(v_list) e order by (e->>'at') desc limit 20) x(e);
    update public.rooms set blocked_hosts = v_list where id = r.id returning * into r;
  end if;

  v_lock := public.kf_lock_json(r);
  if s.last_seen < now() - interval '10 minutes' then
    v_lock := jsonb_set(v_lock::jsonb, '{on}', 'false'::jsonb)::json;
  end if;
  return json_build_object('removed', false, 'lock', v_lock, 'room', r.code);
end $$;

-- Oude extensie (1.0.0) blijft werken.
create or replace function public.kf_ext_ping(p_student uuid, p_token text, p_blocked int)
returns json language sql security definer set search_path = '' as $$
  select public.kf_ext_ping(p_student, p_token, p_blocked, null::text[])
$$;

-- Docent: host toestaan, weer weghalen of uit de lijst "geblokkeerd" halen.
create or replace function public.kf_host(p_room uuid, p_token text, p_host text, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare h text := public.kf_clean_host(p_host);
begin
  perform public.kf_check_teacher(p_room, p_token);
  if h is null then raise exception 'ongeldige website'; end if;
  if p_action = 'allow' then
    update public.rooms set
      extra_hosts = case when h = any(extra_hosts) then extra_hosts else (extra_hosts || h)[greatest(1, cardinality(extra_hosts) - 28):] end,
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
               'extra_hosts', to_json(r.extra_hosts), 'blocked_hosts', r.blocked_hosts),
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

create or replace function public.kf_remove_students(p_room uuid, p_token text, p_student uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  delete from public.students where room_id = p_room and (p_student is null or id = p_student);
  if p_student is null then
    -- nieuwe les: alles van de vorige klas wissen; de lesstanden en het slot blijven staan
    update public.rooms set picked_student_id = null, picked_name = null, picked_at = null,
      picked_history = '{}', groups_size = null, groups_at = null,
      poll = null, focus = null, frozen = false, freeze_message = '',
      timer_ends_at = null, timer_paused_left = null, timer_total = null, timer_label = '', timer_started_at = null,
      blocked_hosts = '[]'
    where id = p_room;
    delete from public.poll_answers where room_id = p_room;
  end if;
end $$;

-- ---------- rechten ----------
revoke all on function public.kf_clean_host(text) from public, anon, authenticated;
revoke all on function public.kf_ext_ping(uuid, text, int, text[]), public.kf_host(uuid, text, text, text) from public;
grant execute on function public.kf_ext_ping(uuid, text, int, text[]), public.kf_host(uuid, text, text, text) to anon, authenticated;
