-- HocusFocus 005: "Nieuwe les" wist alles van de vorige klas; ruimere limieten voor grote scholen.
-- Draai na 004. Veilig om opnieuw te draaien.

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
      timer_ends_at = null, timer_paused_left = null, timer_total = null, timer_label = '', timer_started_at = null
    where id = p_room;
    delete from public.poll_answers where room_id = p_room;
  end if;
end $$;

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
  perform public.kf_rate('join', 2000, interval '10 minutes'); -- alleen tegen overspoelen: een hele school deelt vaak één adres
  select * into v_room from public.rooms where code = upper(btrim(p_code));
  if not found then
    -- codes raden afremmen; geen fout gooien, anders telt de poging niet mee (rollback)
    perform public.kf_rate('badcode', 200, interval '10 minutes');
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
