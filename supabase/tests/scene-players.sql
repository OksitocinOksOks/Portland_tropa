-- Run in a test database, while no scene is active. Everything is rolled back.
-- A scene for chosen players (docs/game-table.md, «Сцена для выбранных игроков»): what the others get, who learns the
-- location, and who sees the rolls.
begin;
create function pg_temp.act_as(p_profile text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', current_setting('test.' || p_profile), true),
    set_config('request.jwt.claims', json_build_object('sub', current_setting('test.' || p_profile), 'role', 'authenticated')::text, true);
$$;
create function pg_temp.refused(p_call text) returns text language plpgsql as $$
begin
  execute p_call;
  return 'allowed';
exception when others then return sqlstate;
end;
$$;
insert into auth.users (id, email)
  select gen_random_uuid(), 'sql-check-' || n || '@example.test' from generate_series(1, 3) as n;
insert into public.profiles (id, name, email, auth_user_id, position)
  select 'player_' || n, 'Проверка ' || n, u.email, u.id, (select max(position) from public.profiles) + n
  from generate_series(1, 3) as n join auth.users as u on u.email = 'sql-check-' || n || '@example.test';
insert into public.characters (profile_id, name) select 'player_' || n, 'Персонаж ' || n from generate_series(1, 3) as n;
select set_config('test.' || id, auth_user_id::text, true) from public.profiles;
select set_config('request.jwt.claim.role', 'authenticated', true);
delete from public.rolls where true;
delete from public.hidden_rolls where true;

-- Everything a participant can get of the scene, by any way
create function pg_temp.visible(p_scene uuid, p_map uuid, p_npc uuid) returns text[] language sql as $$
  select array_remove(array[
    case when exists (select from public.scenes where id = p_scene) then 'scene' end,
    case when exists (select from public.table_state where active_scene_id = p_scene) then 'state' end,
    case when exists (select from public.location_maps where id = p_map) then 'map' end,
    case when exists (select from public.locations l join public.location_maps m on m.location_id = l.id where m.id = p_map) then 'location' end,
    case when exists (select from public.map_tokens where scene_id = p_scene) then 'tokens' end,
    case when exists (select from public.scene_photos where scene_id = p_scene) then 'photo' end,
    case when exists (select from public.location_photos where storage_path = 'players-check/place.webp') then 'place photo' end,
    case when exists (select from public.scene_npcs where scene_id = p_scene) then 'npc' end,
    case when public.list_scene_npcs() <> '[]' then 'npc list' end,
    case when public.can_read_questroom_asset('scene-photos', 'players-check/photo.webp') then 'photo file' end,
    case when public.can_read_questroom_asset('location-photos', 'players-check/place.webp') then 'place photo file' end,
    case when public.can_read_questroom_asset('location-maps', 'players-check/map.webp') then 'map file' end,
    case when public.can_read_questroom_asset('portraits', 'npcs/' || p_npc || '-check.webp') then 'portrait' end
  ], null);
$$;
grant execute on all functions in schema pg_temp to authenticated;
set local role authenticated;

do $$
declare
  v_location uuid;
  v_second_location uuid;
  v_map uuid;
  v_second_map uuid;
  v_npc uuid;
  v_scene uuid;
  v_copy uuid;
  v_handout uuid := gen_random_uuid();
  v_hidden uuid;
  v_revision text;
  v_seen text[];
  v_request uuid;
  v_roll public.rolls;
begin
  perform pg_temp.act_as('master');
  insert into public.locations (title) values ('Players check') returning id into v_location;
  insert into public.locations (title) values ('Players check 2') returning id into v_second_location;
  insert into public.location_maps (location_id, label, storage_path) values (v_location, 'Map', 'players-check/map.webp') returning id into v_map;
  insert into public.location_maps (location_id, label, storage_path) values (v_second_location, 'Map', 'players-check/map2.webp') returning id into v_second_map;
  perform public.set_location_map_access(v_map, true);
  perform public.set_location_map_access(v_second_map, true);
  insert into public.location_photos (location_id, storage_path) values (v_location, 'players-check/place.webp');
  perform public.set_location_photo_access((select id from public.location_photos where storage_path = 'players-check/place.webp'), true);
  insert into public.npcs (name) values ('Players check') returning id into v_npc;
  update public.npcs set portrait_path = 'npcs/' || v_npc || '-check.webp' where id = v_npc;

  -- ---------- the list ----------
  assert pg_temp.refused(format('insert into public.scenes (title, location_id, player_ids) values (%L, %L, %L)', 'x', v_location, '{}')) = '23514', 'nobody';
  insert into public.scenes (title, location_id, selected_map_id, player_ids) values ('Players check', v_location, v_map, '{player_1}')
    returning id into v_scene;
  insert into public.scene_npcs (scene_id, npc_id) values (v_scene, v_npc);
  insert into public.scene_photos (scene_id, storage_path) values (v_scene, 'players-check/photo.webp');
  update public.scenes set player_ids = '{no_such_player}' where id = v_scene;
  assert pg_temp.refused(format('select public.start_scene(%L)', v_scene)) = '55000', 'started without players';
  update public.scenes set player_ids = '{player_1}' where id = v_scene;

  -- ---------- the others get nothing of the scene ----------
  perform public.start_scene(v_scene);
  perform public.place_map_token(v_map, 'player_1', null, 0.5, 0.5);
  assert pg_temp.refused(format('select public.place_map_token(%L, %L, null, 0.5, 0.5)', v_map, 'player_2')) = '55000', 'token of another player';
  perform pg_temp.act_as('player_1');
  v_seen := pg_temp.visible(v_scene, v_map, v_npc);
  assert cardinality(v_seen) = 13, 'a participant sees everything: ' || v_seen::text;
  perform public.point_at_map(v_map, gen_random_uuid(), 0.5, 0.5);
  perform pg_temp.act_as('player_2');
  v_seen := pg_temp.visible(v_scene, v_map, v_npc);
  assert v_seen = '{}', 'the other player sees: ' || v_seen::text;
  assert not exists (select from public.table_state), 'the table is empty for the other';
  assert pg_temp.refused(format('select public.point_at_map(%L, gen_random_uuid(), 0.5, 0.5)', v_map)) = '55000', 'pointed from outside';
  assert pg_temp.refused(format('select public.place_map_token(%L, %L, null, 0.5, 0.5)', v_map, 'player_2')) <> 'allowed', 'token from outside';
  assert not exists (select from public.location_players), 'who knows the place';

  -- ---------- rolls ----------
  perform public.record_roll(2);
  perform pg_temp.act_as('player_1');
  perform public.record_roll(11);
  perform pg_temp.act_as('master');
  perform public.record_roll(12);
  insert into public.hidden_rolls (value) values (13) returning id into v_hidden;
  assert (select array_agg(value order by value) from public.rolls) = '{2,11,12}', 'the master sees all rolls';
  perform pg_temp.act_as('player_2');
  assert (select array_agg(value) from public.rolls) = '{2}', 'rolls of a scene without the player';
  perform pg_temp.act_as('player_1');
  assert (select array_agg(value order by value) from public.rolls) = '{2,11,12}', 'rolls for a participant';

  -- ---------- requests of the scene ----------
  perform pg_temp.act_as('master');
  assert pg_temp.refused($q$select public.request_rolls('{player_1,player_2}', 'Тайна')$q$) = '55000', 'request to an outsider';
  update public.scenes set player_ids = '{player_1,player_2}' where id = v_scene;
  perform public.request_rolls('{player_1,player_2}', 'Тайна');
  select id into v_request from public.roll_requests where profile_id = 'player_2';
  update public.scenes set player_ids = '{player_1}' where id = v_scene;
  assert (select array_agg(profile_id) from public.roll_requests) = '{player_1}', 'the request leaves with the player';
  -- The page of the removed one may not know yet, and names the scene of the request
  perform pg_temp.act_as('player_2');
  perform public.record_roll(17, 'Тайна', null, v_request, gen_random_uuid(), v_scene);
  perform pg_temp.act_as('player_3');
  assert (select array_agg(value) from public.rolls) = '{2}', 'the answer of a removed player';

  -- ---------- showing a find, adding and removing players ----------
  perform pg_temp.act_as('master');
  perform public.save_handout(v_handout, 'Players check', 'Text', null, null, null, true);
  perform public.show_handout_on_table(v_handout);
  assert (select array_agg(profile_id) from public.handout_access where handout_id = v_handout) = '{player_1}', 'the find is for participants';
  select revision::text into v_revision from public.materials_refresh;
  update public.scenes set player_ids = '{player_1,player_2}' where id = v_scene;
  assert (select revision::text from public.materials_refresh) <> v_revision, 'the change of players is a signal';
  assert (select array_agg(profile_id order by profile_id) from public.handout_access where handout_id = v_handout) = '{player_1,player_2}', 'the added one gets the find';
  perform public.place_map_token(v_map, 'player_2', null, 0.5, 0.5);
  perform pg_temp.act_as('player_2');
  assert cardinality(pg_temp.visible(v_scene, v_map, v_npc)) = 13, 'the added one sees the scene';
  assert (select array_agg(value order by value) from public.rolls) = '{2,17}', 'earlier rolls stay closed';
  perform pg_temp.act_as('master');
  assert pg_temp.refused(format('update public.scenes set player_ids = %L where id = %L', '{no_such_player}', v_scene)) = '55000', 'nobody plays any more';
  update public.scenes set player_ids = '{player_1}' where id = v_scene;
  assert (select array_agg(profile_id) from public.map_tokens where scene_id = v_scene) = '{player_1}', 'the token leaves with the player';
  perform pg_temp.act_as('player_2');
  v_seen := pg_temp.visible(v_scene, v_map, v_npc);
  assert v_seen = '{map,location,"place photo","place photo file","map file"}', 'the removed one knows only the place: ' || v_seen::text;
  perform pg_temp.act_as('player_3');
  assert pg_temp.visible(v_scene, v_map, v_npc) = '{}', 'the third one never was there';

  -- ---------- the location ----------
  perform pg_temp.act_as('master');
  update public.scenes set location_id = v_second_location, selected_map_id = v_second_map where id = v_scene;
  assert (select array_agg(profile_id) from public.location_players where location_id = v_second_location) = '{player_1}', 'another place opens to participants';
  -- Closed during the scene: it leaves «Материалы», the scene goes on
  perform public.set_location_access(v_second_location, '{}');
  perform pg_temp.act_as('player_1');
  assert not exists (select from public.location_materials where location_id = v_second_location), 'closed in materials';
  assert exists (select from public.location_maps where id = v_second_map), 'the map stays on the table';
  assert pg_temp.refused(format('select public.set_location_access(%L, null)', v_location)) = '42501', 'access by a player';
  perform pg_temp.act_as('master');
  perform public.complete_active_scene();

  -- ---------- after the scene ----------
  -- Thrown during the scene without a connection, sent after it
  perform pg_temp.act_as('player_1');
  perform public.record_roll(14, null, null, null, gen_random_uuid(), v_scene);
  perform public.record_roll(15, null, null, null, gen_random_uuid(), gen_random_uuid());
  perform public.record_roll(16);
  -- Asked in the scene, answered after it, also by a page that names no scene
  select id into v_request from public.roll_requests;
  v_roll := public.record_roll(18, null, null, v_request);
  assert v_roll.label = 'Тайна' and v_roll.player_ids = '{player_1}', 'a late answer: ' || v_roll;
  perform pg_temp.act_as('master');
  perform public.reveal_hidden_roll(v_hidden);
  perform pg_temp.act_as('player_2');
  assert (select array_agg(value order by value) from public.rolls) = '{2,16,17}', 'closed rolls stay closed: '
    || (select array_agg(value order by value) from public.rolls)::text;
  assert exists (select from public.table_state), 'the table is common again';

  perform pg_temp.act_as('master');
  perform public.restore_scene(v_scene);
  assert (select player_ids from public.scenes where id = v_scene) = '{player_1}', 'restored for the same players';
  assert exists (select from public.location_players where location_id = v_second_location and profile_id = 'player_1'), 'the restore opens the place';
  perform public.complete_active_scene();
  v_copy := (public.copy_scene(v_scene) ->> 'scene_id')::uuid;
  assert (select player_ids from public.scenes where id = v_copy) = '{player_1}', 'the copy is for the same players';

  -- ---------- everyone ----------
  update public.scenes set player_ids = null where id = v_copy;
  perform public.start_scene(v_copy);
  perform public.request_rolls('{player_1,player_3}', 'Удача');
  perform pg_temp.act_as('player_3');
  v_roll := public.record_roll(4, null, null, (select id from public.roll_requests));
  assert v_roll.player_ids is null, 'an answer in a common scene';
  perform pg_temp.act_as('master');
  delete from public.roll_requests where true;
  assert (select is_open_to_players from public.location_materials where location_id = v_second_location), 'open to everyone';
  assert not exists (select from public.location_players where location_id = v_second_location), 'the list is not needed any more';
  perform pg_temp.act_as('player_3');
  assert exists (select from public.scenes where id = v_copy), 'a scene for everyone';
  perform pg_temp.act_as('master');
  update public.scenes set player_ids = '{player_1}' where id = v_copy;
  assert (select is_open_to_players from public.location_materials where location_id = v_second_location), 'access never narrows by itself';
  update public.scenes set player_ids = null where id = v_copy;
  perform public.set_location_access(v_second_location, '{player_2}');
  assert (select not is_open_to_players from public.location_materials where location_id = v_second_location)
    and (select array_agg(profile_id) from public.location_players where location_id = v_second_location) = '{player_2}', 'from everyone to one';
  perform public.complete_active_scene();
end;
$$;

-- The log of one circle does not push out the rolls of another
do $$
declare
  n integer;
begin
  perform pg_temp.act_as('master');
  for n in 1..31 loop
    perform public.record_roll(1 + n % 20);
  end loop;
  assert (select count(*) from public.rolls where player_ids is null) = 30, 'common rolls';
  assert (select count(*) from public.rolls where player_ids = '{player_1}') = 7, 'rolls of the scene: '
    || (select count(*) from public.rolls where player_ids = '{player_1}');
end;
$$;
reset role;
do $$
begin
  assert not has_function_privilege('anon', 'public.record_roll(integer, text, text, uuid, uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.request_rolls(text[], text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.roll_audience(text, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.open_location_to(uuid, text[])', 'execute')
    and not has_function_privilege('anon', 'public.set_location_access(uuid, text[])', 'execute'), 'grants';
end;
$$;
rollback;
