-- A scene may be only for some of the players (docs/game-table.md, «Сцена для выбранных игроков»): the others get none of its
-- data and see the waiting screen. A location is known to those who have been in it (docs/materials.md, «Доступ игроков»).
-- Applied before the deploy. The previous version of the site works with it, except «look here»: until the page is
-- reloaded, the point of another participant does not show there.

-- null: everyone plays, also the players who join the game later
alter table public.scenes
  add column player_ids text[] constraint scenes_somebody_plays check (cardinality(player_ids) > 0);
grant insert (player_ids), update (player_ids) on public.scenes to authenticated;

-- Of a scene or of a roll: does the participant belong to this list?
create function public.plays_in(p_player_ids text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_master()
    or (public.current_profile_id() is not null
      and (p_player_ids is null or public.current_profile_id() = any (p_player_ids)));
$$;

alter policy scenes_read_master_or_active on public.scenes
  using ((select public.is_master()) or (status = 'active' and public.plays_in(player_ids)));

-- table_state names the active scene and holds its line. No row: for this participant nothing is on the table.
create function public.can_see_table_state() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.current_profile_id() is not null and not exists (
    select from public.scenes s where s.status = 'active' and not public.plays_in(s.player_ids)
  );
$$;
alter policy table_state_read_authenticated on public.table_state using ((select public.can_see_table_state()));

-- ---------- a location is known to those who have been in it ----------

-- location_materials.is_open_to_players opens a location to everyone. Here are the players who know it while it does not.
create table public.location_players (
  location_id uuid not null references public.locations (id) on delete cascade,
  profile_id text not null references public.profiles (id) on delete cascade,
  primary key (location_id, profile_id)
);
create index location_players_profile_id_idx on public.location_players (profile_id);
alter table public.location_players enable row level security;
revoke all on public.location_players from public, anon, authenticated;
grant select on public.location_players to authenticated;
-- A player does not learn who else knows the place
create policy location_players_read on public.location_players for select to authenticated
  using ((select public.is_master()) or profile_id = (select public.current_profile_id()));

create or replace function public.is_location_open(p_location_id uuid) returns boolean
    language sql stable security definer
    set search_path to 'pg_catalog', 'public'
    as $$
  select public.current_profile_id() is not null and (
    exists (select from public.location_materials m where m.location_id = p_location_id and m.is_open_to_players)
    or exists (
      select from public.location_players p
      where p.location_id = p_location_id and p.profile_id = public.current_profile_id()
    )
  );
$$;

-- Whoever changes the access of everyone, the list starts anew
create function public.forget_location_players() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.location_players where location_id = new.location_id;
  return null;
end;
$$;
create trigger location_materials_forget_players after update of is_open_to_players on public.location_materials
  for each row when (old.is_open_to_players is distinct from new.is_open_to_players)
  execute function public.forget_location_players();
create trigger refresh_materials_on_change after insert or delete on public.location_players
  for each statement execute function public.refresh_materials();

-- Adds to those who know the location already. null: everyone.
create function public.open_location_to(p_location_id uuid, p_profile_ids text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_profile_ids is null then
    update public.location_materials set is_open_to_players = true
    where location_id = p_location_id and not is_open_to_players;
  elsif not exists (
    select from public.location_materials where location_id = p_location_id and is_open_to_players
  ) then
    insert into public.location_players (location_id, profile_id)
    select p_location_id, p.id from public.profiles p where p.id = any (p_profile_ids) and p.id <> 'master'
    on conflict do nothing;
  end if;
end;
$$;

-- The choice of the master in «Материалы»: null opens to everyone, an empty list closes
create function public.set_location_access(p_location_id uuid, p_profile_ids text[]) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform public.require_master();
  perform from public.location_materials where location_id = p_location_id for update;
  if not found then raise exception 'Location not found' using errcode = 'P0002'; end if;
  perform public.check_handout_recipients(coalesce(p_profile_ids, '{}'));
  update public.location_materials set is_open_to_players = p_profile_ids is null
  where location_id = p_location_id and is_open_to_players <> (p_profile_ids is null);
  if p_profile_ids is null then return; end if;
  -- As with handouts: the access of a removed player waits for them, unless the location is closed altogether
  delete from public.location_players
  where location_id = p_location_id and profile_id <> all (p_profile_ids)
    and (cardinality(p_profile_ids) = 0 or not public.is_archived_profile(profile_id));
  perform public.open_location_to(p_location_id, p_profile_ids);
end;
$$;

-- ---------- what a scene does to its players ----------

drop trigger scenes_open_location_on_start on public.scenes;
drop function public.open_location_of_started_scene();

-- In the transaction of the change: a scene that does not start does not give its location away.
-- The master may close the location again while the scene goes on.
create function public.let_players_into_scene() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_starts boolean := old.status <> 'active';
  v_new_players text[] := new.player_ids;
begin
  if new.player_ids is not null and not exists (
    select from public.profiles where id = any (new.player_ids) and id <> 'master' and archived_at is null
  ) then
    raise exception 'Nobody plays in the scene' using errcode = '55000';
  end if;
  if v_starts or old.location_id is distinct from new.location_id then
    perform public.open_location_to(new.location_id, new.player_ids);
    if v_starts then return null; end if;
  end if;
  if old.player_ids is not distinct from new.player_ids then return null; end if;

  -- Everyone was in the scene before, or only the ones who were not
  if new.player_ids is not null then
    v_new_players := case when old.player_ids is null then '{}'
      else array(select unnest(new.player_ids) except select unnest(old.player_ids)) end;
  end if;
  perform public.open_location_to(new.location_id, v_new_players);
  if new.shown_handout_id is not null then
    insert into public.handout_access (handout_id, profile_id)
    select new.shown_handout_id, p.id from public.profiles p
    where p.id <> 'master' and p.archived_at is null and (v_new_players is null or p.id = any (v_new_players))
    on conflict do nothing;
  end if;
  delete from public.map_tokens where scene_id = new.id and profile_id <> all (new.player_ids);
  -- Its label belongs to the scene as well
  delete from public.roll_requests where scene_id = new.id and profile_id <> all (new.player_ids);
  return null;
end;
$$;
create trigger scenes_let_players_in after update of status, location_id, player_ids on public.scenes
  for each row when (
    new.status = 'active' and (
      old.status <> 'active' or old.location_id is distinct from new.location_id
      or old.player_ids is distinct from new.player_ids
    )
  )
  execute function public.let_players_into_scene();

-- Realtime tells a player nothing about a row they may no longer read: a removed one learns from materials_refresh,
-- which says only «read again». An added one gets the event of table_state.
drop trigger refresh_materials_on_scene on public.scenes;
create trigger refresh_materials_on_scene after update on public.scenes
  for each row when (
    (old.status = 'active' or new.status = 'active')
    and (
      old.status is distinct from new.status
      or old.location_id is distinct from new.location_id
      or old.selected_map_id is distinct from new.selected_map_id
      or old.player_ids is distinct from new.player_ids
    )
  )
  execute function public.refresh_materials();
drop trigger scenes_sync_active_table_state on public.scenes;
create trigger scenes_sync_active_table_state after update of selected_map_id, scene_line_text, player_ids on public.scenes
  for each row execute function public.sync_active_scene_to_table_state();

-- ---------- rolls of such a scene ----------

-- Who sees the roll besides its author and the master. null: everyone. Fixed when it is written down.
alter table public.rolls add column player_ids text[];
alter table public.hidden_rolls add column player_ids text[];
-- Rolls are written only by record_roll and reveal_hidden_roll, which set the list
drop policy rolls_insert_own on public.rolls;
revoke insert on public.rolls from authenticated;
revoke insert (profile_id, value) on public.rolls from authenticated;
alter policy rolls_read_authenticated on public.rolls
  using (public.plays_in(player_ids) or profile_id = (select public.current_profile_id()));

-- The scene in which the master asked for the roll. An answer may come after the scene, and its label still belongs there.
-- Empty: asked without a scene. The request goes away with a deleted scene.
alter table public.roll_requests add column scene_id uuid references public.scenes (id) on delete cascade;
create index roll_requests_scene_id_idx on public.roll_requests (scene_id);

create or replace function public.request_rolls(p_profile_ids text[], p_label text, p_stat text default null) returns void
    language plpgsql security definer
    set search_path to 'pg_catalog', 'public'
    as $$
declare
  v_scene_id uuid;
  v_player_ids text[];
begin
  if not public.is_master() then
    raise exception 'Only the master can request a roll' using errcode = '42501';
  end if;
  -- Locked: a player taken out at the same moment must not keep a request of the scene
  select id, player_ids into v_scene_id, v_player_ids from public.scenes where status = 'active' for share;
  if exists (select from unnest(p_profile_ids) as chosen (id) where id <> 'master' and id <> all (v_player_ids)) then
    raise exception 'The player is not in the scene' using errcode = '55000';
  end if;
  -- A new row and a new id: a die thrown for the old request must not close the new one
  delete from public.roll_requests where profile_id = any (p_profile_ids);
  insert into public.roll_requests (profile_id, label, stat, scene_id)
    select id, btrim(p_label), p_stat, v_scene_id from public.profiles
    where id = any (p_profile_ids) and id <> 'master' and archived_at is null;
end;
$$;

-- p_scene_id: the scene the participant saw when they rolled. A roll that waited for the connection may come after it.
create function public.roll_audience(p_profile_id text, p_scene_id uuid) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
  v_player_ids text[];
begin
  if p_scene_id is not null then
    select player_ids into v_player_ids from public.scenes where id = p_scene_id;
    -- Deleted since then, or the site does not know the scene: whose roll it was is not known
    if not found then return array[p_profile_id]; end if;
    return v_player_ids;
  end if;
  select player_ids into v_player_ids from public.scenes where status = 'active';
  -- Those who do not play roll as if there were no scene
  if p_profile_id = 'master' or p_profile_id = any (v_player_ids) then return v_player_ids; end if;
  return null;
end;
$$;

-- Replaced, not overloaded, see 20261228000100_roll_id.sql
drop function public.record_roll(integer, text, text, uuid, uuid);
create function public.record_roll(
  p_value integer, p_label text default null, p_stat text default null, p_request_id uuid default null,
  p_id uuid default null, p_scene_id uuid default null
) returns public.rolls
    language plpgsql security definer
    set search_path to 'pg_catalog', 'public'
    as $$
declare
  v_profile text := public.current_profile_id();
  v_id uuid := coalesce(p_id, gen_random_uuid());
  v_label text := nullif(btrim(p_label), '');
  v_stat text := p_stat;
  v_stat_value smallint;
  v_request public.roll_requests;
  v_roll public.rolls;
begin
  if v_profile is null then
    raise exception 'Only a participant can roll' using errcode = '42501';
  end if;

  -- Sent again: the first time has done everything, a request that is open now is a newer one
  select * into v_roll from public.rolls where id = v_id and profile_id = v_profile;
  if found then
    return v_roll;
  end if;

  if p_request_id is not null then
    delete from public.roll_requests where id = p_request_id and profile_id = v_profile returning * into v_request;
    if v_request.id is not null then
      v_label := v_request.label;
      v_stat := v_request.stat;
    end if;
  end if;

  if v_stat is not null then
    if v_stat not in ('sleep', 'hunger', 'physical', 'mental') then
      raise exception 'Unknown stat' using errcode = '22023';
    end if;
    -- The master has no character: the value stays empty
    select case v_stat when 'sleep' then sleep when 'hunger' then hunger when 'physical' then physical else mental end
      into v_stat_value
      from public.characters where profile_id = v_profile;
  end if;

  insert into public.rolls (id, profile_id, value, label, stat_value, player_ids)
    values (v_id, v_profile, p_value, v_label, v_stat_value, public.roll_audience(v_profile, coalesce(v_request.scene_id, p_scene_id)))
    on conflict (id) do nothing returning * into v_roll;
  if not found then
    -- The same roll sent twice at once
    select * into v_roll from public.rolls where id = v_id and profile_id = v_profile;
    if not found then
      raise exception 'The id belongs to another roll' using errcode = '23505';
    end if;
  end if;
  return v_roll;
end;
$$;

create function public.set_hidden_roll_audience() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.player_ids := public.roll_audience('master', null);
  return new;
end;
$$;
create trigger hidden_rolls_set_audience before insert on public.hidden_rolls
  for each row execute function public.set_hidden_roll_audience();

create or replace function public.reveal_hidden_roll(p_id uuid) RETURNS public.rolls
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_hidden public.hidden_rolls;
  v_roll public.rolls;
begin
  if not public.is_master() then
    raise exception 'Only the master can reveal a roll' using errcode = '42501';
  end if;
  delete from public.hidden_rolls where id = p_id returning * into v_hidden;
  if v_hidden.id is null then
    raise exception 'Hidden roll not found' using errcode = 'P0002';
  end if;
  insert into public.rolls (id, profile_id, value, label, player_ids)
    values (
      v_hidden.id, 'master', v_hidden.value, v_hidden.label,
      coalesce(v_hidden.player_ids, public.roll_audience('master', null))
    ) returning * into v_roll;
  return v_roll;
end;
$$;

-- The log of the others must not get shorter while a scene without them goes on: 30 rolls for every list of players
create or replace function public.delete_old_rolls() returns trigger
    language plpgsql security definer
    set search_path to 'pg_catalog', 'public'
    as $$
begin
  delete from public.rolls
  where id in (
    select id from (
      select id, row_number() over (partition by player_ids order by created_at desc, id desc) as place
      from public.rolls
    ) ranked
    where place > 30
  );
  return null;
end;
$$;

-- ---------- what existed before: the same, but only for those who play ----------

create or replace function public.can_see_scene_npc(p_scene_id uuid, p_npc_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select public.is_master() or exists (
    select from public.scene_npcs sn join public.scenes s on s.id = sn.scene_id
    where sn.scene_id = p_scene_id and sn.npc_id = p_npc_id and s.status = 'active' and public.plays_in(s.player_ids)
      and not exists (select from public.scene_npc_ambush a where a.scene_id = sn.scene_id and a.npc_id = sn.npc_id)
  );
$$;

create or replace function public.list_scene_npcs() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id,
    'name', case when n.revealed then coalesce(nullif(btrim(n.name), ''), public.alias(n)) else '' end,
    'portrait_path', n.portrait_path,
    'revealed', n.revealed
  )), '[]'::jsonb)
  from public.scenes s
  join public.scene_npcs sn on sn.scene_id = s.id
  join public.npcs n on n.id = sn.npc_id
  where s.status = 'active' and public.plays_in(s.player_ids)
    and not exists (select from public.scene_npc_ambush a where a.scene_id = s.id and a.npc_id = n.id);
$$;

create or replace function public.can_see_location_map(p_map_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select public.current_profile_id() is not null and exists (
    select from public.location_maps m
    left join public.scenes s on s.status = 'active' and s.selected_map_id = m.id and public.plays_in(s.player_ids)
    where m.id = p_map_id and m.is_open_to_players
      and (s.id is not null or public.is_location_open(m.location_id))
  );
$$;

create or replace function public.can_see_location_photo(p_photo_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select public.current_profile_id() is not null and exists (
    select from public.location_photos p
    where p.id = p_photo_id and p.is_open_to_players and (
      public.is_location_open(p.location_id)
      or exists (
        select from public.scenes s
        where s.location_id = p.location_id and s.status = 'active' and public.plays_in(s.player_ids)
      )
    )
  );
$$;

create or replace function public.can_read_questroom_asset(p_bucket_id text, p_name text) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'storage'
    AS $$
begin
  if auth.role() is distinct from 'authenticated' or public.current_profile_id() is null then
    return false;
  end if;

  if public.is_master() then
    -- Upload is INSERT ... RETURNING, which needs SELECT before the DB row exists. Deleting needs SELECT too,
    -- after the row and the location or scene of the file are gone.
    if public.can_insert_questroom_asset(p_bucket_id, p_name) or public.can_delete_questroom_asset(p_bucket_id, p_name) then
      return true;
    end if;

    if p_bucket_id = 'scene-photos' then
      return exists (
        select 1 from public.scene_photos p where p.storage_path = p_name
      );
    elsif p_bucket_id = 'location-maps' then
      return exists (
        select 1 from public.location_maps m where m.storage_path = p_name
      ) or public.is_history_map(p_name);
    elsif p_bucket_id = 'location-photos' then
      return exists (
        select 1 from public.location_photos p where p.storage_path = p_name
      );
    elsif p_bucket_id = 'world-images' then
      return exists (
        select 1 from public.world_articles a where a.image_path = p_name
      );
    elsif p_bucket_id = 'handout-images' then
      return exists (
        select 1 from public.handouts h where h.image_path = p_name
      );
    elsif p_bucket_id = 'portraits' then
      return exists (
        select 1 from public.npcs n where n.portrait_path = p_name
      ) or exists (
        select 1 from public.characters c where c.portrait_path = p_name
      ) or public.is_history_portrait(p_name);
    end if;
    return false;
  end if;

  if p_bucket_id = 'scene-photos' then
    return exists (
      select 1
      from public.scene_photos p
      join public.scenes s on s.id = p.scene_id
      where p.storage_path = p_name
        and p.hidden = false
        and s.status = 'active'
        and public.plays_in(s.player_ids)
    );
  elsif p_bucket_id = 'location-maps' then
    return exists (
      select 1 from public.location_maps m
      where m.storage_path = p_name and public.can_see_location_map(m.id)
    );
  elsif p_bucket_id = 'location-photos' then
    return exists (
      select 1 from public.location_photos p
      where p.storage_path = p_name and public.can_see_location_photo(p.id)
    );
  elsif p_bucket_id = 'world-images' then
    return public.current_profile_id() is not null and exists (
      select 1 from public.world_articles a where a.image_path = p_name and a.is_open_to_players
    );
  elsif p_bucket_id = 'handout-images' then
    return exists (
      select 1 from public.handouts h where h.image_path = p_name and public.can_see_handout(h.id)
    );
  elsif p_bucket_id = 'portraits' then
    return public.current_profile_id() is not null and (
      exists (select 1 from public.characters c where c.portrait_path = p_name)
      or exists (
        select 1 from public.npcs n
        where n.portrait_path = p_name and (
          n.revealed
          or exists (
            select 1 from public.scene_npcs sn
            where sn.npc_id = n.id and public.can_see_scene_npc(sn.scene_id, sn.npc_id)
          )
          or exists (
            select 1 from public.phone_contacts pc
            where pc.npc_id = n.id and pc.in_book and pc.profile_id = public.current_profile_id()
          )
        )
      )
    );
  end if;
  return false;
end;
$$;

create or replace function public.place_map_token(p_map_id uuid, p_profile_id text, p_npc_id uuid, p_x real, p_y real) RETURNS public.map_tokens
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_scene public.scenes;
  v_token public.map_tokens;
begin
  if not public.is_master() and (p_npc_id is not null or p_profile_id is distinct from public.current_profile_id()) then
    raise exception 'A player moves only their own token' using errcode = '42501';
  end if;
  if public.is_archived_profile(p_profile_id) then
    raise exception 'The player is removed from the game' using errcode = '55000';
  end if;
  select * into v_scene from public.scenes
  where status = 'active' and selected_map_id = p_map_id and public.plays_in(player_ids)
    and (public.is_master() or public.can_see_location_map(p_map_id))
  for update;
  if not found then
    raise exception 'This map is not on the table' using errcode = '55000';
  end if;
  if p_profile_id <> all (v_scene.player_ids) then
    raise exception 'The player is not in the scene' using errcode = '55000';
  end if;
  if p_npc_id is not null and not exists (
    select from public.scene_npcs where scene_id = v_scene.id and npc_id = p_npc_id
  ) then
    raise exception 'The NPC is not in the scene' using errcode = '55000';
  end if;
  update public.map_tokens set x = p_x, y = p_y
  where scene_id = v_scene.id and map_id = p_map_id
    and profile_id is not distinct from p_profile_id and npc_id is not distinct from p_npc_id
  returning * into v_token;
  if not found then
    insert into public.map_tokens (scene_id, map_id, profile_id, npc_id, x, y)
    values (v_scene.id, p_map_id, p_profile_id, p_npc_id, p_x, p_y)
    returning * into v_token;
  end if;
  return v_token;
end;
$$;

-- Each participant has a channel of their own, so that whoever has just left the scene gets no more points
alter policy table_map_read_participants on realtime.messages using (
  extension = 'broadcast'
  and (select realtime.topic()) = 'questroom-table-map:' || (select public.current_profile_id())
);
create or replace function public.point_at_map(p_map_id uuid, p_point_id uuid, p_x real, p_y real) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_profile_id text := public.current_profile_id();
  v_scene public.scenes;
begin
  if v_profile_id is null then
    raise exception 'Only participants point at the map' using errcode = '42501';
  end if;
  if p_x is null or p_y is null or p_x not between 0 and 1 or p_y not between 0 and 1 then
    raise exception 'The point is outside the map' using errcode = '22023';
  end if;
  select s.* into v_scene from public.scenes s join public.location_maps m on m.id = s.selected_map_id
  where s.status = 'active' and m.id = p_map_id and m.is_open_to_players and public.plays_in(s.player_ids);
  if not found then
    raise exception 'Players do not see this map' using errcode = '55000';
  end if;
  perform realtime.send(
    jsonb_build_object('point_id', p_point_id, 'map_id', p_map_id, 'profile_id', v_profile_id, 'x', p_x, 'y', p_y),
    'point', 'questroom-table-map:' || p.id, true
  )
  from public.profiles p
  where p.archived_at is null and (p.id = 'master' or v_scene.player_ids is null or p.id = any (v_scene.player_ids));
end;
$$;

create or replace function public.show_handout_on_table(p_handout_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_scene public.scenes;
begin
  perform public.require_master();
  if p_handout_id is not null then
    perform public.lock_handout(p_handout_id);
  end if;
  select * into v_scene from public.scenes where status = 'active' for update;
  if not found then
    raise exception 'There is no active scene on the table' using errcode = '55000';
  end if;
  if p_handout_id is null then
    update public.scenes set shown_handout_id = null, shown_handout_at = null where id = v_scene.id;
    return;
  end if;
  -- The access first: the player hears about the scene and reads the handout
  insert into public.handout_access (handout_id, profile_id)
  select p_handout_id, id from public.profiles
  where id <> 'master' and archived_at is null and (v_scene.player_ids is null or id = any (v_scene.player_ids))
  on conflict do nothing;
  update public.scenes
  set shown_handout_id = p_handout_id, shown_handout_at = clock_timestamp(), shown_photo_id = null,
    shown_location_photo_id = null, shown_photo_at = null
  where id = v_scene.id;
end;
$$;

create or replace function public.copy_scene(p_scene_id uuid, p_location_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
declare
  v_scene public.scenes;
  v_snapshot jsonb;
  v_location_id uuid;
  v_map_id uuid;
  v_missing_map text;
  v_missing_npcs jsonb := '[]'::jsonb;
  v_base text;
  v_title text;
  v_number integer := 1;
  v_new_id uuid;
begin
  if not public.is_master() then
    raise exception 'Only the master copies scenes' using errcode = '42501';
  end if;
  select * into v_scene from public.scenes where id = p_scene_id for update;
  if not found then raise exception 'Scene not found' using errcode = 'P0002'; end if;
  if v_scene.status = 'active' then
    raise exception 'An active scene cannot be copied' using errcode = '55000';
  end if;
  if v_scene.status = 'completed' then
    select snapshot into v_snapshot from public.scene_history_snapshots where scene_id = p_scene_id;
    if not found then raise exception 'Scene history snapshot is missing' using errcode = '55000'; end if;
  end if;

  if v_scene.location_id is null then
    select id into v_location_id from public.locations where id = p_location_id;
    if not found then raise exception 'Choose a location for the copy' using errcode = '55000'; end if;
  elsif p_location_id is not null then
    raise exception 'The scene still has its location' using errcode = '55000';
  else
    v_location_id := v_scene.location_id;
  end if;

  if v_snapshot is null then
    v_map_id := v_scene.selected_map_id;
  else
    select id into v_map_id from public.location_maps
    where id = nullif(v_snapshot #>> '{selected_map,id}', '')::uuid and location_id = v_location_id;
    if v_map_id is null then v_missing_map := v_snapshot #>> '{selected_map,label}'; end if;
  end if;

  -- A copy of «Имя (копия)» is «Имя (копия 2)»
  v_base := regexp_replace(v_scene.title, ' \(копия( \d+)?\)$', '');
  v_title := v_base || ' (копия)';
  while exists (select from public.scenes where title = v_title) loop
    v_number := v_number + 1;
    v_title := v_base || ' (копия ' || v_number || ')';
  end loop;

  insert into public.scenes (title, location_id, selected_map_id, player_ids, scene_line_text)
  values (
    v_title, v_location_id, v_map_id, v_scene.player_ids,
    coalesce(v_snapshot ->> 'scene_line_text', v_scene.scene_line_text)
  ) returning id into v_new_id;

  insert into public.scene_master_notes (scene_id, content)
  select v_new_id, coalesce(
    v_snapshot ->> 'master_notes', (select content from public.scene_master_notes where scene_id = p_scene_id), ''
  );

  if v_snapshot is null then
    insert into public.scene_npcs (scene_id, npc_id)
    select v_new_id, npc_id from public.scene_npcs where scene_id = p_scene_id;
  else
    insert into public.scene_npcs (scene_id, npc_id)
    select v_new_id, n.id from jsonb_array_elements(v_snapshot -> 'npcs') item
    join public.npcs n on n.id = (item ->> 'npc_id')::uuid;
    select coalesce(jsonb_agg(coalesce(nullif(btrim(item #>> '{npc,name}'), ''), item #>> '{npc,alias}', '')), '[]'::jsonb)
    into v_missing_npcs
    from jsonb_array_elements(v_snapshot -> 'npcs') item
    where not exists (select from public.npcs n where n.id = (item ->> 'npc_id')::uuid);
  end if;
  insert into public.scene_npc_ambush (scene_id, npc_id)
  select v_new_id, a.npc_id from public.scene_npc_ambush a
  join public.scene_npcs sn on sn.scene_id = v_new_id and sn.npc_id = a.npc_id
  where a.scene_id = p_scene_id;

  return jsonb_build_object('scene_id', v_new_id, 'missing_map', v_missing_map, 'missing_npcs', v_missing_npcs);
end;
$_$;

revoke all on function
  public.plays_in(text[]), public.can_see_table_state(), public.forget_location_players(),
  public.open_location_to(uuid, text[]), public.set_location_access(uuid, text[]), public.let_players_into_scene(),
  public.roll_audience(text, uuid), public.set_hidden_roll_audience(),
  public.record_roll(integer, text, text, uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.plays_in(text[]), public.can_see_table_state(), public.set_location_access(uuid, text[]),
  public.record_roll(integer, text, text, uuid, uuid, uuid)
to authenticated;
