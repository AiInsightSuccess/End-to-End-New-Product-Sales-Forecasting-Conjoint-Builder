-- Storage for the Sales Forecasting Builder (index.html and survey.html).
-- The same tables also serve the New Product Development builder, so one
-- Supabase project can back both apps. If you already ran this file there,
-- you do not need to run it again.
--
-- Run this once in your Supabase project: Dashboard -> SQL Editor -> paste -> Run.
-- It is safe to run again.
--
-- How access works
--   * The two tables have row level security switched on and NO policies, so
--     the browser can never read or write them directly.
--   * The browser can only call the five functions below.
--   * Anyone holding an experiment's link (its random id) can read the
--     questionnaire and add one response at a time.
--   * Reading responses or deleting an experiment needs the private admin
--     token that is returned once, when the experiment is created. Only a
--     hash of the token is stored.

create table if not exists public.cbc_experiments (
  id uuid primary key default gen_random_uuid(),
  admin_token_hash text not null,
  title text not null default '',
  config jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.cbc_responses (
  id bigint generated always as identity primary key,
  experiment_id uuid not null references public.cbc_experiments (id) on delete cascade,
  answers jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists cbc_responses_experiment_idx
  on public.cbc_responses (experiment_id, id);

alter table public.cbc_experiments enable row level security;
alter table public.cbc_responses enable row level security;

revoke all on public.cbc_experiments from anon, authenticated;
revoke all on public.cbc_responses from anon, authenticated;

-- Create an experiment. Returns {"id": ..., "admin_token": ...}.
create or replace function public.cbc_create_experiment(p_title text, p_config jsonb)
returns json
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
  v_token text;
begin
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'config must be a JSON object';
  end if;
  if jsonb_typeof(p_config -> 'design') is distinct from 'array'
     or jsonb_typeof(p_config -> 'features') is distinct from 'array' then
    raise exception 'config must contain features and design';
  end if;
  if octet_length(p_config::text) > 400000 then
    raise exception 'experiment is too large';
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');

  insert into public.cbc_experiments (admin_token_hash, title, config)
  values (
    encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
    left(coalesce(p_title, ''), 200),
    p_config
  )
  returning id into v_id;

  return json_build_object('id', v_id, 'admin_token', v_token);
end;
$$;

-- Read the questionnaire for an experiment (null when the id is unknown).
create or replace function public.cbc_get_experiment(p_id uuid)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select json_build_object(
    'id', e.id,
    'title', e.title,
    'config', e.config,
    'created_at', e.created_at
  )
  from public.cbc_experiments e
  where e.id = p_id;
$$;

-- Store one respondent's answers: a JSON array with the chosen run_id per
-- question (0 means "none of these").
create or replace function public.cbc_submit_response(p_experiment_id uuid, p_answers jsonb)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_runs int;
begin
  select jsonb_array_length(e.config -> 'design') into v_runs
  from public.cbc_experiments e
  where e.id = p_experiment_id;

  if v_runs is null then
    raise exception 'experiment not found';
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    raise exception 'answers must be a JSON array';
  end if;
  if jsonb_array_length(p_answers) = 0 or jsonb_array_length(p_answers) > v_runs then
    raise exception 'unexpected number of answers';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_answers) a
    where jsonb_typeof(a) <> 'number'
  ) then
    raise exception 'answers must be numbers';
  end if;
  if (select count(*) from public.cbc_responses r where r.experiment_id = p_experiment_id) >= 20000 then
    raise exception 'this experiment has reached its response limit';
  end if;

  insert into public.cbc_responses (experiment_id, answers)
  values (p_experiment_id, p_answers);
  return true;
end;
$$;

-- Read all responses. Needs the private admin token.
create or replace function public.cbc_get_responses(p_experiment_id uuid, p_admin_token text)
returns json
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result json;
begin
  if not exists (
    select 1 from public.cbc_experiments e
    where e.id = p_experiment_id
      and e.admin_token_hash = encode(sha256(convert_to(coalesce(p_admin_token, ''), 'UTF8')), 'hex')
  ) then
    raise exception 'experiment not found or wrong results key';
  end if;

  select coalesce(
    json_agg(json_build_object('answers', r.answers, 'created_at', r.created_at) order by r.id),
    '[]'::json
  )
  into v_result
  from public.cbc_responses r
  where r.experiment_id = p_experiment_id;

  return v_result;
end;
$$;

-- Delete an experiment and all of its responses. Needs the private admin token.
create or replace function public.cbc_delete_experiment(p_experiment_id uuid, p_admin_token text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int;
begin
  delete from public.cbc_experiments e
  where e.id = p_experiment_id
    and e.admin_token_hash = encode(sha256(convert_to(coalesce(p_admin_token, ''), 'UTF8')), 'hex');
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    raise exception 'experiment not found or wrong results key';
  end if;
  return true;
end;
$$;

revoke all on function public.cbc_create_experiment(text, jsonb) from public;
revoke all on function public.cbc_get_experiment(uuid) from public;
revoke all on function public.cbc_submit_response(uuid, jsonb) from public;
revoke all on function public.cbc_get_responses(uuid, text) from public;
revoke all on function public.cbc_delete_experiment(uuid, text) from public;

grant execute on function public.cbc_create_experiment(text, jsonb) to anon, authenticated;
grant execute on function public.cbc_get_experiment(uuid) to anon, authenticated;
grant execute on function public.cbc_submit_response(uuid, jsonb) to anon, authenticated;
grant execute on function public.cbc_get_responses(uuid, text) to anon, authenticated;
grant execute on function public.cbc_delete_experiment(uuid, text) to anon, authenticated;

-- Ask the API layer to pick up the new functions straight away.
notify pgrst, 'reload schema';
