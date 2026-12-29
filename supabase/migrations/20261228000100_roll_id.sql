-- The browser names a roll itself (docs/rolls.md, «Бросок без связи»): a roll that waited for the connection may be sent
-- again after a lost answer, and must not be written down twice. Applied before the deploy.
-- The previous version of the site calls the function without p_id and works as before. Replaced, not overloaded:
-- with two functions of the same name PostgREST could not choose one for its call.
drop function public.record_roll(integer, text, text, uuid);

create function public.record_roll(
  p_value integer, p_label text default null, p_stat text default null, p_request_id uuid default null,
  p_id uuid default null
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

  insert into public.rolls (id, profile_id, value, label, stat_value)
    values (v_id, v_profile, p_value, v_label, v_stat_value)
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

revoke all on function public.record_roll(integer, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.record_roll(integer, text, text, uuid, uuid) to authenticated;
