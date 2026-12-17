-- HocusFocus: docent bepaalt wat leerlingen in de les zien.
-- Alle tabellen zijn dicht (RLS aan, geen policies). Toegang loopt alleen via
-- de kf_-functies hieronder; docentacties vereisen het geheime docenttoken.

create extension if not exists pgcrypto with schema extensions;

create table public.rooms (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique,
  name             text not null,
  teacher_hash     text not null,
  active_config_id uuid,
  frozen           boolean not null default false,
  freeze_message   text not null default '',
  created_at       timestamptz not null default now(),
  used_at          timestamptz not null default now()
);

create table public.configs (
  id          uuid primary key default gen_random_uuid(),
  room_id     uuid not null references public.rooms(id) on delete cascade,
  name        text not null,
  instruction text not null default '',
  links       jsonb not null default '[]'::jsonb,
  sort        int not null default 0,
  created_at  timestamptz not null default now()
);
create index configs_room_idx on public.configs(room_id);

alter table public.rooms
  add constraint rooms_active_config_fk foreign key (active_config_id)
  references public.configs(id) on delete set null;

create table public.students (
  id           uuid primary key default gen_random_uuid(),
  room_id      uuid not null references public.rooms(id) on delete cascade,
  name         text not null,
  token_hash   text not null,
  status       text not null default 'focus',   -- focus | link | weg
  status_label text not null default '',
  status_since timestamptz not null default now(),
  away_count   int not null default 0,
  last_seen    timestamptz not null default now(),
  joined_at    timestamptz not null default now()
);
create index students_room_idx on public.students(room_id);

alter table public.rooms    enable row level security;
alter table public.configs  enable row level security;
alter table public.students enable row level security;
revoke all on public.rooms, public.configs, public.students from anon, authenticated;

-- ---------- hulpfuncties (niet aanroepbaar van buitenaf) ----------

create or replace function public.kf_hash(p text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(p, 'sha256'), 'hex')
$$;

create or replace function public.kf_token() returns text
language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/=', '-_')
$$;

create or replace function public.kf_check_teacher(p_room uuid, p_token text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_token is null or not exists (
    select 1 from public.rooms where id = p_room and teacher_hash = public.kf_hash(p_token)
  ) then
    raise exception 'geen toegang' using errcode = '42501';
  end if;
  update public.rooms set used_at = now() where id = p_room and used_at < now() - interval '1 hour';
end $$;

-- Opruimen: leerlingen na 12 uur weg, lokalen na 120 dagen zonder gebruik.
create or replace function public.kf_cleanup() returns void
language sql set search_path = '' as $$
  delete from public.students where last_seen < now() - interval '12 hours';
  delete from public.rooms    where used_at   < now() - interval '120 days';
$$;

create or replace function public.kf_clean_links(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare r jsonb := '[]'::jsonb; e jsonb; u text; t text;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return r; end if;
  for e in select * from jsonb_array_elements(p) loop
    u := btrim(coalesce(e->>'url', ''));
    t := left(btrim(coalesce(e->>'title', '')), 60);
    if u = '' then continue; end if;
    if u !~* '^https?://' then u := 'https://' || u; end if;
    if length(u) > 600 then continue; end if;
    if t = '' then t := regexp_replace(u, '^https?://(www\.)?([^/]+).*$', '\2'); end if;
    r := r || jsonb_build_array(jsonb_build_object('title', t, 'url', u));
    exit when jsonb_array_length(r) >= 24;
  end loop;
  return r;
end $$;

-- ---------- docent ----------

create or replace function public.kf_create_room(p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_code text; v_token text := public.kf_token(); v_id uuid;
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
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

create or replace function public.kf_teacher_state(p_room uuid, p_token text)
returns json language plpgsql security definer set search_path = '' as $$
declare v json;
begin
  perform public.kf_check_teacher(p_room, p_token);
  select json_build_object(
    'room', (select json_build_object('id', r.id, 'code', r.code, 'name', r.name,
               'active_config_id', r.active_config_id, 'frozen', r.frozen,
               'freeze_message', r.freeze_message)
             from public.rooms r where r.id = p_room),
    'configs', coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name,
               'instruction', c.instruction, 'links', c.links) order by c.sort, c.created_at)
             from public.configs c where c.room_id = p_room), '[]'),
    'students', coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name,
               'status', s.status, 'status_label', s.status_label,
               'away_seconds', extract(epoch from now() - s.status_since)::int,
               'away_count', s.away_count,
               'seen_seconds', extract(epoch from now() - s.last_seen)::int) order by lower(s.name))
             from public.students s where s.room_id = p_room), '[]'),
    'now', now()
  ) into v;
  return v;
end $$;

create or replace function public.kf_save_config(p_room uuid, p_token text, p_config uuid,
  p_name text, p_instruction text, p_links jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public.kf_check_teacher(p_room, p_token);
  if p_config is null then
    if (select count(*) from public.configs where room_id = p_room) >= 30 then
      raise exception 'maximaal 30 configuraties';
    end if;
    insert into public.configs(room_id, name, instruction, links, sort)
    values (p_room, coalesce(nullif(left(btrim(p_name), 40), ''), 'Naamloos'),
            left(coalesce(p_instruction, ''), 500), public.kf_clean_links(p_links),
            coalesce((select max(sort) + 1 from public.configs where room_id = p_room), 0))
    returning id into v_id;
  else
    update public.configs set
      name = coalesce(nullif(left(btrim(p_name), 40), ''), 'Naamloos'),
      instruction = left(coalesce(p_instruction, ''), 500),
      links = public.kf_clean_links(p_links)
    where id = p_config and room_id = p_room
    returning id into v_id;
  end if;
  return v_id;
end $$;

create or replace function public.kf_delete_config(p_room uuid, p_token text, p_config uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  delete from public.configs where id = p_config and room_id = p_room;
end $$;

create or replace function public.kf_set_active(p_room uuid, p_token text, p_config uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set active_config_id =
    (select id from public.configs where id = p_config and room_id = p_room)
  where id = p_room;
end $$;

create or replace function public.kf_set_frozen(p_room uuid, p_token text, p_frozen boolean, p_message text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set frozen = coalesce(p_frozen, false),
    freeze_message = left(coalesce(p_message, ''), 140)
  where id = p_room;
end $$;

create or replace function public.kf_rename_room(p_room uuid, p_token text, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  update public.rooms set name = coalesce(nullif(left(btrim(p_name), 40), ''), name) where id = p_room;
end $$;

create or replace function public.kf_remove_students(p_room uuid, p_token text, p_student uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  -- p_student null = alle leerlingen uit het lokaal (nieuwe les)
  delete from public.students where room_id = p_room and (p_student is null or id = p_student);
end $$;

create or replace function public.kf_delete_room(p_room uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.kf_check_teacher(p_room, p_token);
  delete from public.rooms where id = p_room;
end $$;

-- ---------- leerling ----------

create or replace function public.kf_join(p_code text, p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare v_room public.rooms; v_token text := public.kf_token(); v_id uuid; v_name text;
begin
  perform public.kf_cleanup();
  v_name := left(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 30);
  if v_name = '' then raise exception 'vul je naam in'; end if;
  select * into v_room from public.rooms where code = upper(btrim(p_code));
  if not found then raise exception 'onbekende code' using errcode = 'P0002'; end if;
  if (select count(*) from public.students where room_id = v_room.id) >= 60 then
    raise exception 'lokaal is vol';
  end if;
  insert into public.students(room_id, name, token_hash)
  values (v_room.id, v_name, public.kf_hash(v_token)) returning id into v_id;
  return json_build_object('student_id', v_id, 'student_token', v_token,
                           'room_name', v_room.name, 'code', v_room.code);
end $$;

-- Leerling meldt elke paar seconden zijn status en krijgt de lesstand terug.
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
  where id = p_student;

  select * into r from public.rooms where id = s.room_id;
  select * into c from public.configs where id = r.active_config_id;
  return json_build_object(
    'removed', false,
    'room_name', r.name,
    'frozen', r.frozen,
    'freeze_message', r.freeze_message,
    'config', case when c.id is null then null else
      json_build_object('id', c.id, 'name', c.name, 'instruction', c.instruction, 'links', c.links) end
  );
end $$;

create or replace function public.kf_leave(p_student uuid, p_token text)
returns void language sql security definer set search_path = '' as $$
  delete from public.students where id = p_student and token_hash = public.kf_hash(p_token);
$$;

-- ---------- rechten ----------
revoke all on function
  public.kf_hash(text), public.kf_token(), public.kf_check_teacher(uuid, text),
  public.kf_cleanup(), public.kf_clean_links(jsonb)
from public, anon, authenticated;

revoke all on function
  public.kf_create_room(text), public.kf_teacher_state(uuid, text),
  public.kf_save_config(uuid, text, uuid, text, text, jsonb),
  public.kf_delete_config(uuid, text, uuid), public.kf_set_active(uuid, text, uuid),
  public.kf_set_frozen(uuid, text, boolean, text), public.kf_rename_room(uuid, text, text),
  public.kf_remove_students(uuid, text, uuid), public.kf_delete_room(uuid, text),
  public.kf_join(text, text), public.kf_student_poll(uuid, text, text, text),
  public.kf_leave(uuid, text)
from public;

grant execute on function
  public.kf_create_room(text), public.kf_teacher_state(uuid, text),
  public.kf_save_config(uuid, text, uuid, text, text, jsonb),
  public.kf_delete_config(uuid, text, uuid), public.kf_set_active(uuid, text, uuid),
  public.kf_set_frozen(uuid, text, boolean, text), public.kf_rename_room(uuid, text, text),
  public.kf_remove_students(uuid, text, uuid), public.kf_delete_room(uuid, text),
  public.kf_join(text, text), public.kf_student_poll(uuid, text, text, text),
  public.kf_leave(uuid, text)
to anon, authenticated;
