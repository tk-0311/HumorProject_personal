-- PREPARED / UNAPPLIED: requires separate approval for production project
-- apbmaxmpvkaltywewlsh. Adds an explicit, bounded upgrade of an existing ready
-- draft. Applying this migration does not generate, edit, or publish any draft.
begin;

do $$ begin
  if to_regprocedure('private.admin_get_source_draft_capabilities()') is null
    or to_regprocedure('private.source_validate_caption_metadata(jsonb)') is null
    or to_regprocedure('private.source_concept_images_current(public.source_concept_drafts)') is null then
    raise exception 'Apply the approved source caption-options and metadata migrations first';
  end if;
end; $$;

create table private.source_caption_choice_upgrades (
  draft_id uuid primary key references public.source_concept_drafts(id) on delete cascade,
  status text not null check (status in ('processing','completed','failed')),
  attempt_count integer not null check (attempt_count between 1 and 3),
  token uuid not null,
  claimed_by uuid references auth.users(id) on delete set null,
  expected_revision integer not null check (expected_revision > 0),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  base_options jsonb not null check (jsonb_typeof(base_options) = 'array'
    and jsonb_array_length(base_options) between 1 and 9 and pg_column_size(base_options) <= 60000),
  -- Retain the old generation's provenance before replacing its effective
  -- snapshot with the derivative generation that uses these captions as seeds.
  base_chain_snapshot jsonb not null check (jsonb_typeof(base_chain_snapshot) = 'object'),
  new_chain_snapshot jsonb not null check (jsonb_typeof(new_chain_snapshot) = 'object'),
  lease_expires_at timestamptz,
  completed_revision integer check (completed_revision > expected_revision),
  error text check (char_length(error) between 1 and 700),
  last_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'processing' and lease_expires_at is not null and completed_revision is null)
    or (status = 'completed' and lease_expires_at is null and completed_revision is not null and error is null)
    or (status = 'failed' and lease_expires_at is null and completed_revision is null))
);
alter table private.source_caption_choice_upgrades enable row level security;
revoke all on table private.source_caption_choice_upgrades from public, anon, authenticated, service_role;
create index source_caption_choice_upgrades_claimed_by_idx on private.source_caption_choice_upgrades(claimed_by)
  where claimed_by is not null;

-- Pure structural check used by both the read-only availability reader and the
-- locked claim. Existing human-edited captions retain their 280-character bound;
-- the seven-word generation bound is applied only to newly appended captions.
create function private.source_caption_choices_need_upgrade(p_options jsonb)
returns boolean language plpgsql immutable security invoker set search_path = '' as $$
declare opt jsonb; metadata_mode boolean;
begin
  if p_options is null or jsonb_typeof(p_options) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_options) not between 1 and 9 or pg_column_size(p_options) > 60000 then return false; end if;
  metadata_mode := (p_options->0 ? 'style') or (p_options->0 ? 'keyword_ids');
  for opt in select value from jsonb_array_elements(p_options) loop
    if jsonb_typeof(opt) is distinct from 'object' then return false; end if;
    if (select count(*) from jsonb_object_keys(opt)) <> (case when metadata_mode then 7 else 5 end)
      or not (opt ?& array['image_id','image_path','image_updated_at','caption','reason'])
      or (metadata_mode and not (opt ?& array['style','keyword_ids']))
      or jsonb_typeof(opt->'image_id') is distinct from 'string'
      or (opt->>'image_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(opt->'image_path') is distinct from 'string'
      or char_length(opt->>'image_path') not between 1 and 200
      or jsonb_typeof(opt->'image_updated_at') is distinct from 'string'
      or char_length(opt->>'image_updated_at') not between 1 and 40
      or jsonb_typeof(opt->'caption') is distinct from 'string'
      or char_length(btrim(opt->>'caption')) not between 1 and 280
      or btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or opt->>'caption' ~ E'[\r\n\u2028\u2029]'
      or jsonb_typeof(opt->'reason') is distinct from 'string'
      or char_length(btrim(opt->>'reason')) not between 1 and 400 then return false; end if;
    if metadata_mode then
      if jsonb_typeof(opt->'style') is distinct from 'string' or opt->>'style' not in ('dry','wholesome','absurd')
        or jsonb_typeof(opt->'keyword_ids') is distinct from 'array' then return false; end if;
      if jsonb_array_length(opt->'keyword_ids') > 4
        or exists (select 1 from jsonb_array_elements(opt->'keyword_ids') k
          where jsonb_typeof(k) is distinct from 'string'
            or k #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        or (select count(distinct k) from jsonb_array_elements(opt->'keyword_ids') k)
          <> jsonb_array_length(opt->'keyword_ids') then return false; end if;
    end if;
  end loop;
  return (select count(distinct opt->>'image_id') from jsonb_array_elements(p_options) opt) between 1 and 3
    and not exists (select 1 from jsonb_array_elements(p_options) opt group by opt->>'image_id'
      having count(*) > 3 or count(distinct (opt->'image_path', opt->'image_updated_at')) <> 1)
    and exists (select 1 from jsonb_array_elements(p_options) opt group by opt->>'image_id' having count(*) < 3)
    and (select count(distinct lower(btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g'))))
      from jsonb_array_elements(p_options) opt) = jsonb_array_length(p_options);
end; $$;
revoke all on function private.source_caption_choices_need_upgrade(jsonb) from public, anon, authenticated, service_role;

create function private.admin_claim_source_caption_choices(p_job_id uuid, p_expected_revision integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; upgrade private.source_caption_choice_upgrades%rowtype;
  configured jsonb; claim_token uuid := gen_random_uuid(); opt jsonb;
begin
  if p_job_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Send the current saved draft revision' using errcode = '22023';
  end if;
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash or not private.source_is_eligible(source)
    or job.revision <> p_expected_revision then
    raise exception 'This source draft changed, expired or is unavailable. Refresh before adding choices.' using errcode = '40001';
  end if;
  if not private.source_caption_choices_need_upgrade(job.options)
    or job.options->0->>'image_id' is distinct from job.recommended_image_id::text then
    raise exception 'This draft does not need additional caption choices' using errcode = '22023';
  end if;
  select * into upgrade from private.source_caption_choice_upgrades where draft_id = job.id for update;
  if upgrade.status = 'processing' and upgrade.lease_expires_at > now() then
    raise exception 'Additional caption choices are already being generated' using errcode = '40001';
  end if;
  if upgrade.attempt_count >= 3 then
    raise exception 'This draft reached its three caption-choice upgrade attempts' using errcode = '22023';
  end if;
  -- A changed global News/Events assignment cannot silently switch the saved
  -- draft to another chain. Bind this draft's chain's current canonical revision.
  perform id from public.prompt_chains where id = job.chain_id for share;
  configured := private.admin_get_source_concept_chain(job.chain_id);
  perform o.id from storage.objects o where o.id::text in
    (select entry.value->>'image_id' from jsonb_array_elements(job.options) entry) order by o.id for share;
  if not private.source_concept_images_current(job) then
    raise exception 'A saved image changed. Generate a new draft instead.' using errcode = '40001';
  end if;
  for opt in select value from jsonb_array_elements(job.options) loop
    if storage.extension(opt->>'image_path') not in ('jpg','png','webp')
      or not private.can_use_caption_image(opt->>'image_path') then
      raise exception 'A saved image is unavailable' using errcode = '40001';
    end if;
  end loop;
  insert into private.source_caption_choice_upgrades(draft_id, status, attempt_count, token, claimed_by,
    expected_revision, source_hash, base_options, base_chain_snapshot, new_chain_snapshot, lease_expires_at)
  values(job.id, 'processing', 1, claim_token, caller, job.revision, job.source_hash, job.options,
    jsonb_build_object('chain_id', job.chain_id, 'chain_revision', job.chain_revision,
      'chain_snapshot', job.chain_snapshot, 'model', job.model), configured, now() + interval '6 minutes')
  on conflict(draft_id) do update set status = 'processing', attempt_count = private.source_caption_choice_upgrades.attempt_count + 1,
    token = excluded.token, claimed_by = excluded.claimed_by, expected_revision = excluded.expected_revision,
    source_hash = excluded.source_hash, base_options = excluded.base_options, base_chain_snapshot = excluded.base_chain_snapshot,
    new_chain_snapshot = excluded.new_chain_snapshot, lease_expires_at = excluded.lease_expires_at,
    completed_revision = null, error = null, last_attempt_at = now(), updated_at = now();
  -- Do not mutate the ready draft: its captions remain reviewable during AI.
  return jsonb_build_object('id', job.id, 'token', claim_token, 'revision', job.revision,
    'options', job.options, 'source_snapshot', job.source_snapshot, 'chain_id', job.chain_id,
    'chain_revision', (configured->>'revision')::integer);
end; $$;
create function public.admin_claim_source_caption_choices(p_job_id uuid, p_expected_revision integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_claim_source_caption_choices(p_job_id, p_expected_revision);
$$;

create function private.admin_finish_source_caption_choices(p_job_id uuid, p_token uuid, p_options jsonb, p_model text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; upgrade private.source_caption_choice_upgrades%rowtype;
  opt jsonb; seed jsonb; image_id uuid; image_time timestamptz; option_index integer := 0; image_count integer;
begin
  -- All active-keyword validation writers take this lock before source/draft.
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  select * into upgrade from private.source_caption_choice_upgrades where draft_id = p_job_id for update;
  if job.id is null or upgrade.draft_id is null then raise exception 'Caption-choice claim unavailable' using errcode = 'P0002'; end if;
  if upgrade.claimed_by is distinct from caller then
    raise exception 'Only the claiming Admin can finish these caption choices' using errcode = '42501';
  end if;
  if p_token is null or upgrade.token is distinct from p_token then
    raise exception 'This caption-choice claim is no longer current' using errcode = '40001';
  end if;
  -- Retried delivery of the same completed claim performs no additional writes.
  if upgrade.status = 'completed' then return job.id; end if;
  if upgrade.status <> 'processing' or upgrade.lease_expires_at <= now()
    or job.status <> 'draft_ready' or job.revision <> upgrade.expected_revision
    or job.source_hash <> upgrade.source_hash or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) or job.options is distinct from upgrade.base_options
    or job.chain_id::text is distinct from upgrade.base_chain_snapshot->>'chain_id'
    or job.chain_revision::text is distinct from upgrade.base_chain_snapshot->>'chain_revision'
    or job.chain_snapshot is distinct from upgrade.base_chain_snapshot->'chain_snapshot' then
    raise exception 'This claim expired or the draft changed. Existing captions were preserved.' using errcode = '40001';
  end if;
  if p_options is null or jsonb_typeof(p_options) is distinct from 'array' then
    raise exception 'Expected caption choices for the saved images' using errcode = '22023';
  end if;
  select count(distinct entry.value->>'image_id') into image_count from jsonb_array_elements(upgrade.base_options) entry;
  if jsonb_array_length(p_options) <> 3 * image_count or jsonb_array_length(p_options) not between 3 and 9
    or pg_column_size(p_options) > 60000 or p_model is null or char_length(btrim(p_model)) not between 1 and 100
    or p_options->0->>'image_id' is distinct from job.recommended_image_id::text then
    raise exception 'Keep exactly three caption choices for every saved image' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_options) entry group by entry.value->>'image_id' having count(*) <> 3)
    or (select count(distinct entry.value->>'image_id') from jsonb_array_elements(p_options) entry) <> image_count
    or (select count(distinct lower(btrim(regexp_replace(normalize(entry.value->>'caption', NFKC), '[[:space:]]+', ' ', 'g'))))
      from jsonb_array_elements(p_options) entry) <> jsonb_array_length(p_options) then
    raise exception 'Keep three distinct caption choices for each saved image' using errcode = '22023';
  end if;
  -- All final images must be existing seeds; each object is locked once in UUID
  -- order before any exact Storage version or caller access is checked.
  perform o.id from storage.objects o where o.id::text in
    (select entry.value->>'image_id' from jsonb_array_elements(upgrade.base_options) entry) order by o.id for share;
  for opt in select value from jsonb_array_elements(p_options) loop
    if jsonb_typeof(opt) is distinct from 'object' then
      raise exception 'Invalid saved caption choice' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_object_keys(opt)) <> 7
      or not (opt ?& array['image_id','image_path','image_updated_at','caption','reason','style','keyword_ids'])
      or jsonb_typeof(opt->'image_id') is distinct from 'string'
      or (opt->>'image_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(opt->'image_path') is distinct from 'string' or char_length(opt->>'image_path') not between 1 and 200
      or storage.extension(opt->>'image_path') not in ('jpg','png','webp')
      or jsonb_typeof(opt->'image_updated_at') is distinct from 'string' or char_length(opt->>'image_updated_at') not between 1 and 40
      or jsonb_typeof(opt->'caption') is distinct from 'string' or char_length(btrim(opt->>'caption')) not between 1 and 280
      or btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or opt->>'caption' ~ E'[\r\n\u2028\u2029]'
      or jsonb_typeof(opt->'reason') is distinct from 'string' or char_length(btrim(opt->>'reason')) not between 1 and 400 then
      raise exception 'Invalid saved caption choice' using errcode = '22023';
    end if;
    perform private.source_validate_caption_metadata(jsonb_build_object('style', opt->'style', 'keyword_ids', opt->'keyword_ids'));
    if option_index < jsonb_array_length(upgrade.base_options) then
      -- Stable flat indices preserve the user's current selections and exact
      -- human wording. Only style/keyword metadata may change in the prefix.
      if (opt - 'style' - 'keyword_ids') is distinct from ((upgrade.base_options->option_index) - 'style' - 'keyword_ids') then
        raise exception 'Keep every existing caption and image in its saved position' using errcode = '22023';
      end if;
    else
      select entry.value into seed from jsonb_array_elements(upgrade.base_options) with ordinality entry(value,n)
        where entry.value->>'image_id' = opt->>'image_id' order by entry.n limit 1;
      if seed is null or (opt - 'caption' - 'style' - 'keyword_ids') is distinct from (seed - 'caption' - 'style' - 'keyword_ids')
        or cardinality(regexp_split_to_array(btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')), ' ')) > 7 then
        raise exception 'Append captions of at most seven words for the existing images only' using errcode = '22023';
      end if;
    end if;
    image_id := (opt->>'image_id')::uuid;
    image_time := private.source_timestamp(opt->>'image_updated_at');
    if image_time is null or not exists (select 1 from storage.objects o where o.id = image_id
      and o.bucket_id = 'caption-images' and o.name = opt->>'image_path' and o.updated_at = image_time
      and o.archived_at is null and not coalesce(o.is_delete_marker, false))
      or not private.can_use_caption_image(opt->>'image_path') then
      raise exception 'A saved image changed or is unavailable. Existing captions were preserved.' using errcode = '40001';
    end if;
    option_index := option_index + 1;
  end loop;
  update public.source_concept_drafts set options = p_options,
    chain_revision = (upgrade.new_chain_snapshot->>'revision')::integer, chain_snapshot = upgrade.new_chain_snapshot,
    model = btrim(p_model), revision = revision + 1, updated_at = now() where id = job.id;
  update private.source_caption_choice_upgrades set status = 'completed', lease_expires_at = null,
    completed_revision = job.revision + 1, error = null, updated_at = now() where draft_id = job.id;
  return job.id;
end; $$;
create function public.admin_finish_source_caption_choices(p_job_id uuid, p_token uuid, p_options jsonb, p_model text)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_finish_source_caption_choices(p_job_id, p_token, p_options, p_model);
$$;

create function private.admin_fail_source_caption_choices(p_job_id uuid, p_token uuid, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin();
begin
  -- An obsolete, expired or foreign delivery cannot mark a newer claim failed.
  update private.source_caption_choice_upgrades set status = 'failed', lease_expires_at = null,
    error = left(coalesce(nullif(btrim(p_error), ''), 'Caption-choice generation failed'), 700), updated_at = now()
  where draft_id = p_job_id and token = p_token and claimed_by = caller
    and status = 'processing' and lease_expires_at > now();
end; $$;
create function public.admin_fail_source_caption_choices(p_job_id uuid, p_token uuid, p_error text)
returns void language sql security invoker set search_path = '' as $$
  select private.admin_fail_source_caption_choices(p_job_id, p_token, p_error);
$$;

create function private.admin_get_source_caption_choice_upgrades(p_job_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.source_require_admin();
  if p_job_ids is null or cardinality(p_job_ids) > 20 or cardinality(p_job_ids) < 1
    or array_ndims(p_job_ids) is distinct from 1 or array_lower(p_job_ids,1) is distinct from 1
    or exists (select 1 from unnest(p_job_ids) id where id is null)
    or (select count(distinct id) from unnest(p_job_ids) id) <> cardinality(p_job_ids) then
    raise exception 'Choose one to twenty distinct saved draft IDs' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('draft_id', job.id, 'status', upgrade.status,
    'attempt_count', coalesce(upgrade.attempt_count, 0),
    'lease_active', coalesce(upgrade.status = 'processing' and upgrade.lease_expires_at > now(), false),
    'can_upgrade', job.status = 'draft_ready' and job.source_hash = source.content_hash
      and private.source_is_eligible(source) and coalesce(upgrade.attempt_count, 0) < 3
      and not coalesce(upgrade.status = 'processing' and upgrade.lease_expires_at > now(), false)
      and private.source_caption_choices_need_upgrade(job.options)
      and job.options->0->>'image_id' = job.recommended_image_id::text
      and private.source_concept_images_current(job)
      and not exists (select 1 from jsonb_array_elements(job.options) opt
        where not private.can_use_caption_image(opt->>'image_path')))
    order by requested.n), '[]'::jsonb) into result
  from unnest(p_job_ids) with ordinality requested(id,n)
  join public.source_concept_drafts job on job.id = requested.id
  join public.source_items source on source.id = job.source_item_id
  left join private.source_caption_choice_upgrades upgrade on upgrade.draft_id = job.id;
  return jsonb_build_object('upgrades', result);
end; $$;
create function public.admin_get_source_caption_choice_upgrades(p_job_ids uuid[])
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_caption_choice_upgrades(p_job_ids);
$$;

revoke all on function private.admin_claim_source_caption_choices(uuid,integer), public.admin_claim_source_caption_choices(uuid,integer),
  private.admin_finish_source_caption_choices(uuid,uuid,jsonb,text), public.admin_finish_source_caption_choices(uuid,uuid,jsonb,text),
  private.admin_fail_source_caption_choices(uuid,uuid,text), public.admin_fail_source_caption_choices(uuid,uuid,text),
  private.admin_get_source_caption_choice_upgrades(uuid[]), public.admin_get_source_caption_choice_upgrades(uuid[])
  from public, anon, service_role;
grant execute on function private.admin_claim_source_caption_choices(uuid,integer), public.admin_claim_source_caption_choices(uuid,integer),
  private.admin_finish_source_caption_choices(uuid,uuid,jsonb,text), public.admin_finish_source_caption_choices(uuid,uuid,jsonb,text),
  private.admin_fail_source_caption_choices(uuid,uuid,text), public.admin_fail_source_caption_choices(uuid,uuid,text),
  private.admin_get_source_caption_choice_upgrades(uuid[]), public.admin_get_source_caption_choice_upgrades(uuid[])
  to authenticated;

-- Activate last, in this same transaction. CREATE OR REPLACE retains this
-- already installed guarded reader's existing narrow execution privileges.
create or replace function private.admin_get_source_draft_capabilities()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();
  return jsonb_build_object('caption_options_per_image', 3, 'max_images', 3, 'max_options', 9,
    'caption_metadata', true, 'caption_choice_upgrades', true);
end; $$;

commit;
