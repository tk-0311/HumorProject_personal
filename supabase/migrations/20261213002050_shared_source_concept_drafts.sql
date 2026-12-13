-- Applied and verified read-only on 2026-12-12 in approved production project apbmaxmpvkaltywewlsh.
-- Recorded version 20261213002050; originally prepared as 20261213000121.
-- Requires the separately approved/applied source_concept_chain_readers migration.
-- No settings row, chain assignment, source, draft, account, image, or publication
-- is seeded. An explicit Admin settings save can enable configured automation.
-- Existing source_meme_jobs and legacy caption draft RPCs remain unchanged.
begin;

do $$ begin
  if to_regprocedure('private.admin_get_source_concept_chain(uuid)') is null then
    raise exception 'Apply the approved source concept chain readers migration first';
  end if;
end; $$;

create table private.source_draft_settings (
  singleton boolean primary key default true check (singleton),
  revision integer not null default 1 check (revision > 0),
  article_chain_id uuid,
  event_chain_id uuid,
  auto_enabled boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (not auto_enabled or (article_chain_id is not null and event_chain_id is not null))
);
-- Chain IDs are saved selections. Readers validate the current canonical chain;
-- deleting/revising a chain never deletes settings or historical draft snapshots.
alter table private.source_draft_settings enable row level security;
revoke all on private.source_draft_settings from public, anon, authenticated, service_role;

create table public.source_concept_drafts (
  id uuid primary key default gen_random_uuid(),
  source_item_id uuid not null references public.source_items(id) on delete restrict,
  source_hash text not null check (source_hash ~ '^[a-f0-9]{64}$'),
  source_snapshot jsonb not null check (jsonb_typeof(source_snapshot) = 'object'),
  chain_id uuid not null,
  chain_revision integer not null check (chain_revision > 0),
  chain_snapshot jsonb not null check (jsonb_typeof(chain_snapshot) = 'object'),
  status text not null check (status in ('processing','draft_ready','published','failed','stale','skipped')),
  attempt_count integer not null default 1 check (attempt_count between 1 and 3),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_attempt_at timestamptz not null default now(),
  options jsonb not null default '[]'::jsonb
    check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 0 and 3
      and pg_column_size(options) <= 20000),
  recommended_image_id uuid,
  model text check (char_length(btrim(model)) between 1 and 100),
  revision integer not null default 1 check (revision > 0),
  error text check (char_length(error) between 1 and 700),
  created_by uuid references auth.users(id) on delete set null,
  claimed_by uuid references auth.users(id) on delete set null,
  published_by uuid references auth.users(id) on delete set null,
  published_generation_id uuid references public.ai_generations(id) on delete set null,
  selected_index integer check (selected_index between 0 and 2),
  published_style text check (published_style in ('dry','wholesome','absurd')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_item_id, source_hash),
  check ((status = 'processing' and lease_token is not null and lease_expires_at is not null)
    or (status <> 'processing' and lease_expires_at is null)),
  check (status not in ('draft_ready','published')
    or (jsonb_array_length(options) between 1 and 3 and recommended_image_id is not null and model is not null)),
  check (status <> 'published' or (selected_index is not null and published_style is not null))
);
create index source_concept_drafts_status_idx on public.source_concept_drafts(status, updated_at desc, id desc);
create index source_concept_drafts_lease_idx on public.source_concept_drafts(lease_expires_at) where status = 'processing';
create index source_concept_drafts_options_idx on public.source_concept_drafts using gin(options) where status = 'draft_ready';
alter table public.source_concept_drafts enable row level security;
revoke all on public.source_concept_drafts from public, anon, authenticated, service_role;
-- Read/write access is through guarded RPCs. Lease tokens are not exposed by list.

create function private.source_concept_images_current(p_draft public.source_concept_drafts)
returns boolean language sql stable security definer set search_path = '' as $$
  select jsonb_array_length(p_draft.options) between 1 and 3
    and not exists (select 1 from jsonb_array_elements(p_draft.options) opt
      where not exists (select 1 from storage.objects o
        where o.id::text = opt->>'image_id' and o.bucket_id = 'caption-images'
          and o.name = opt->>'image_path' and o.updated_at = (opt->>'image_updated_at')::timestamptz
          and o.archived_at is null and not coalesce(o.is_delete_marker, false)));
$$;
revoke all on function private.source_concept_images_current(public.source_concept_drafts) from public, anon, authenticated, service_role;

create function private.admin_get_source_draft_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare saved private.source_draft_settings%rowtype;
begin
  perform private.source_require_admin();
  select * into saved from private.source_draft_settings where singleton;
  if not found then
    return jsonb_build_object('revision', 1, 'article_chain_id', null, 'event_chain_id', null, 'auto_enabled', false);
  end if;
  return jsonb_build_object('revision', saved.revision, 'article_chain_id', saved.article_chain_id,
    'event_chain_id', saved.event_chain_id, 'auto_enabled', saved.auto_enabled);
end; $$;
create function public.admin_get_source_draft_settings()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_draft_settings();
$$;

create function private.admin_save_source_draft_settings(p_expected_revision integer,
  p_article_chain_id uuid, p_event_chain_id uuid, p_auto_enabled boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); saved private.source_draft_settings%rowtype;
begin
  if p_expected_revision is null or p_expected_revision < 1 or p_auto_enabled is null
    or (p_auto_enabled and (p_article_chain_id is null or p_event_chain_id is null)) then
    raise exception 'Choose an Articles chain and an Events chain before enabling automatic drafts' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('source-draft-settings', 0));
  select * into saved from private.source_draft_settings where singleton for update;
  if coalesce(saved.revision, 1) <> p_expected_revision then
    raise exception 'Source draft settings changed. Refresh before saving.' using errcode = '40001';
  end if;
  if p_article_chain_id is not null then
    perform id from public.prompt_chains where id = p_article_chain_id for share;
    perform private.admin_get_source_concept_chain(p_article_chain_id);
  end if;
  if p_event_chain_id is not null then
    perform id from public.prompt_chains where id = p_event_chain_id for share;
    perform private.admin_get_source_concept_chain(p_event_chain_id);
  end if;
  insert into private.source_draft_settings(singleton, revision, article_chain_id, event_chain_id, auto_enabled, updated_by)
  values(true, p_expected_revision + 1, p_article_chain_id, p_event_chain_id, p_auto_enabled, caller)
  on conflict(singleton) do update set revision = excluded.revision,
    article_chain_id = excluded.article_chain_id, event_chain_id = excluded.event_chain_id,
    auto_enabled = excluded.auto_enabled, updated_by = excluded.updated_by, updated_at = now()
  returning * into saved;
  return jsonb_build_object('revision', saved.revision, 'article_chain_id', saved.article_chain_id,
    'event_chain_id', saved.event_chain_id, 'auto_enabled', saved.auto_enabled);
end; $$;
create function public.admin_save_source_draft_settings(p_expected_revision integer,
  p_article_chain_id uuid, p_event_chain_id uuid, p_auto_enabled boolean)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_save_source_draft_settings(p_expected_revision, p_article_chain_id, p_event_chain_id, p_auto_enabled);
$$;

create function private.admin_list_source_concept_drafts(p_view text, p_kind text, p_offset integer, p_source_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.source_require_admin();
  if p_view is null or p_view not in ('sources','drafts','history') or p_kind is null
    or p_kind not in ('all','article','event') or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Invalid source draft page' using errcode = '22023';
  end if;
  with records as (
    select s.*, d.id as job_id, d.chain_id, d.chain_revision, d.source_snapshot as job_snapshot,
      d.status as stored_job_status, d.options, d.recommended_image_id, d.revision as draft_revision,
      case when d.status = 'processing' and d.lease_expires_at <= now() and d.error is null
        then 'Generation stopped before the draft was saved. Retry generation.' else d.error end as error,
      d.attempt_count, d.lease_expires_at, d.published_generation_id,
      case when p_view = 'history' then coalesce(d.updated_at, s.updated_at) else s.first_seen_at end as sort_at,
      case when d.status = 'processing' and d.lease_expires_at <= now() then 'failed'
        when d.status = 'draft_ready' and not private.source_concept_images_current(d) then 'stale'
        when d.source_hash <> s.content_hash and d.status not in ('published','skipped') then 'stale'
        else d.status end as job_status,
      private.source_is_eligible(s) as eligible
    from public.source_items s
    left join lateral (
      select job.* from public.source_concept_drafts job where job.source_item_id = s.id
        and (p_view = 'history' or job.source_hash = s.content_hash)
        and (p_view <> 'history' or job.status in ('published','failed','stale','skipped')
          or job.source_hash <> s.content_hash
          or (job.status = 'processing' and job.lease_expires_at <= now())
          or (job.status = 'draft_ready' and not private.source_concept_images_current(job)))
      order by job.created_at desc, job.id desc
      limit case when p_view = 'history' then 2147483647 else 1 end
    ) d on true
    where (p_source_id is null or s.id = p_source_id) and (p_kind = 'all' or s.kind = p_kind)
      and (p_view = 'sources'
        or (p_view = 'drafts' and d.status = 'draft_ready' and d.source_hash = s.content_hash
          and private.source_concept_images_current(d))
        or (p_view = 'history' and (s.status = 'skipped' or d.id is not null)))
  ), page as (select * from records order by sort_at desc, id desc, job_id desc nulls last limit 20 offset p_offset)
  select jsonb_build_object('items', coalesce((select jsonb_agg(jsonb_build_object(
    'id', s.id, 'kind', s.kind,
    'title', coalesce(case when p_view = 'history' then s.job_snapshot->>'title' end, s.title),
    'url', coalesce(case when p_view = 'history' then s.job_snapshot->>'url' end, s.url),
    'body', coalesce(case when p_view = 'history' then s.job_snapshot->>'body' end, s.body),
    'location', coalesce(case when p_view = 'history' then s.job_snapshot->>'location' end, s.location),
    'published_at', case when p_view = 'history' and s.job_snapshot is not null then s.job_snapshot->'published_at' else to_jsonb(s.published_at) end,
    'published_on', case when p_view = 'history' and s.job_snapshot is not null then s.job_snapshot->'published_on' else to_jsonb(s.published_on) end,
    'starts_at', case when p_view = 'history' and s.job_snapshot is not null then s.job_snapshot->'starts_at' else to_jsonb(s.starts_at) end,
    'ends_at', case when p_view = 'history' and s.job_snapshot is not null then s.job_snapshot->'ends_at' else to_jsonb(s.ends_at) end,
    'event_status', coalesce(case when p_view = 'history' then s.job_snapshot->>'event_status' end, s.event_status),
    'revision', s.revision, 'eligible', s.eligible,
    'status', case when s.status = 'skipped' and p_view <> 'history' then 'skipped'
      else coalesce(s.job_status, case when s.eligible then 'ready' else 'waiting' end) end,
    'latest_job', case when s.job_id is null then null else jsonb_build_object(
      'id', s.job_id, 'generation_mode', 'concept', 'status', s.job_status,
      'chain_id', s.chain_id, 'chain_revision', s.chain_revision, 'error', s.error,
      'can_manage', true, 'attempt_count', s.attempt_count,
      'lease_expires_at', s.lease_expires_at,
      'lease_active', coalesce(s.stored_job_status = 'processing' and s.lease_expires_at > now(), false),
      'retryable', s.attempt_count < 3 and (s.stored_job_status = 'failed'
        or (s.stored_job_status = 'processing' and s.lease_expires_at <= now())),
      'published_generation_id', s.published_generation_id,
      'draft', case when s.stored_job_status in ('draft_ready','published') then jsonb_build_object(
        'id', s.job_id, 'revision', s.draft_revision, 'options', s.options,
        'recommended_image_id', s.recommended_image_id) else null end) end
    ) order by s.sort_at desc, s.id desc, s.job_id desc nulls last) from page s), '[]'::jsonb),
    'total', (select count(*) from records), 'offset', p_offset, 'limit', 20) into result;
  return result;
end; $$;
create function public.admin_list_source_concept_drafts(p_view text default 'sources', p_kind text default 'all',
  p_offset integer default 0, p_source_id uuid default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_list_source_concept_drafts(p_view, p_kind, p_offset, p_source_id);
$$;

create function private.admin_claim_source_concept_draft(p_source_id uuid, p_expected_revision integer, p_regenerate boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); settings jsonb; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; chosen_chain uuid; chain jsonb; token uuid := gen_random_uuid();
begin
  if p_regenerate is null then raise exception 'Invalid generation action' using errcode = '22023'; end if;
  settings := private.admin_get_source_draft_settings();
  if p_source_id is null then
    if p_expected_revision is not null or p_regenerate then
      raise exception 'Automatic generation chooses the next current source' using errcode = '22023';
    end if;
    if not (settings->>'auto_enabled')::boolean or settings->>'article_chain_id' is null or settings->>'event_chain_id' is null then return null; end if;
    select s.* into source from public.source_items s
    where private.source_is_eligible(s)
      and not exists (select 1 from public.source_meme_jobs old where old.source_item_id = s.id
        and old.source_hash = s.content_hash and (old.status in ('draft_ready','published')
          or (old.status = 'processing' and old.lease_expires_at > now())))
      and not exists (select 1 from public.source_concept_drafts d where d.source_item_id = s.id and d.source_hash = s.content_hash
        and (d.status in ('published','skipped')
          or (d.status = 'draft_ready' and private.source_concept_images_current(d)) or d.attempt_count >= 3
          or (d.status = 'processing' and d.lease_expires_at > now())
          or (d.status in ('failed','processing','stale') and d.last_attempt_at > now() - interval '24 hours')))
    order by s.first_seen_at, s.id limit 1 for update of s skip locked;
    if not found then return null; end if;
  else
    if p_expected_revision is null or p_expected_revision < 1 then raise exception 'Send the current source revision' using errcode = '22023'; end if;
    select * into source from public.source_items where id = p_source_id for update;
    if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
    if source.revision <> p_expected_revision then raise exception 'The source changed. Refresh before generating.' using errcode = '40001'; end if;
  end if;
  if not private.source_is_eligible(source) then raise exception 'This source is outside the generation window or unavailable' using errcode = '22023'; end if;
  chosen_chain := case when source.kind = 'article' then (settings->>'article_chain_id')::uuid else (settings->>'event_chain_id')::uuid end;
  if chosen_chain is null then raise exception 'Choose and save a prompt chain for this source type first' using errcode = '22023'; end if;
  if exists (select 1 from public.source_meme_jobs old where old.source_item_id = source.id
      and old.source_hash = source.content_hash and (old.status in ('draft_ready','published')
        or (old.status = 'processing' and old.lease_expires_at > now()))) then
    raise exception 'This source already has a legacy draft, publication, or active generation' using errcode = '40001';
  end if;
  select * into job from public.source_concept_drafts where source_item_id = source.id and source_hash = source.content_hash for update;
  if found then
    if job.status = 'published' then raise exception 'This source revision is already published' using errcode = '40001'; end if;
    if job.status = 'processing' and job.lease_expires_at > now() then raise exception 'A draft is already being generated' using errcode = '40001'; end if;
    if job.status = 'draft_ready' and not p_regenerate and (p_source_id is not null or private.source_concept_images_current(job)) then
      raise exception 'This source already has a draft' using errcode = '40001';
    end if;
    if job.status = 'skipped' and not p_regenerate then raise exception 'This source draft was skipped' using errcode = '40001'; end if;
    if job.attempt_count >= 3 then raise exception 'This source revision reached its three-attempt limit' using errcode = '22023'; end if;
  end if;
  perform id from public.prompt_chains where id = chosen_chain for share;
  chain := private.admin_get_source_concept_chain(chosen_chain);
  if job.id is null then
    insert into public.source_concept_drafts(source_item_id, source_hash, source_snapshot, chain_id, chain_revision,
      chain_snapshot, status, lease_token, lease_expires_at, created_by, claimed_by)
    values(source.id, source.content_hash, private.source_snapshot(source), chosen_chain,
      (chain->>'revision')::integer, chain, 'processing', token, now() + interval '6 minutes', caller, caller)
    returning * into job;
  else
    update public.source_concept_drafts set source_snapshot = private.source_snapshot(source), chain_id = chosen_chain,
      chain_revision = (chain->>'revision')::integer, chain_snapshot = chain, status = 'processing',
      attempt_count = attempt_count + 1, lease_token = token, lease_expires_at = now() + interval '6 minutes',
      last_attempt_at = now(), claimed_by = caller, error = null, revision = revision + 1, updated_at = now()
    where id = job.id returning * into job;
  end if;
  return jsonb_build_object('id', job.id, 'token', job.lease_token, 'source_snapshot', job.source_snapshot,
    'chain_id', job.chain_id, 'chain_revision', job.chain_revision, 'chain_snapshot', job.chain_snapshot);
end; $$;
create function public.admin_claim_source_concept_draft(p_source_id uuid default null,
  p_expected_revision integer default null, p_regenerate boolean default false)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admin_claim_source_concept_draft(p_source_id, p_expected_revision, p_regenerate);
$$;

create function private.admin_finish_source_concept_draft(p_job_id uuid, p_token uuid, p_options jsonb,
  p_recommended_image_id uuid, p_model text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; opt jsonb; image_id uuid; image_time timestamptz;
begin
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.claimed_by is distinct from caller then raise exception 'Only the claiming Admin can finish this generation' using errcode = '42501'; end if;
  if p_token is null or job.lease_token is distinct from p_token then raise exception 'This generation claim is no longer current' using errcode = '40001'; end if;
  if job.status in ('draft_ready','published') then return job.id; end if;
  if job.status <> 'processing' or job.lease_expires_at <= now() or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) then raise exception 'This claim expired or its source changed' using errcode = '40001'; end if;
  if p_options is null or jsonb_typeof(p_options) <> 'array' or jsonb_array_length(p_options) not between 1 and 3
    or pg_column_size(p_options) > 20000 or p_model is null or char_length(btrim(p_model)) not between 1 and 100
    or p_recommended_image_id is null or p_options->0->>'image_id' is distinct from p_recommended_image_id::text then
    raise exception 'Expected one to three image/caption pairs and the recommended image first' using errcode = '22023';
  end if;
  if (select count(distinct entry.value->>'image_id') from jsonb_array_elements(p_options) entry) <> jsonb_array_length(p_options)
    or (select count(distinct lower(btrim(regexp_replace(normalize(entry.value->>'caption', NFKC), '[[:space:]]+', ' ', 'g'))))
      from jsonb_array_elements(p_options) entry) <> jsonb_array_length(p_options) then
    raise exception 'Use distinct images and captions' using errcode = '22023';
  end if;
  -- Lock all selected objects in a fixed order before checking their versions.
  perform o.id from storage.objects o where o.id::text in
    (select entry.value->>'image_id' from jsonb_array_elements(p_options) entry) order by o.id for share;
  for opt in select value from jsonb_array_elements(p_options) loop
    if jsonb_typeof(opt) <> 'object' or (select count(*) from jsonb_object_keys(opt)) <> 5
      or not (opt ?& array['image_id','image_path','image_updated_at','caption','reason'])
      or jsonb_typeof(opt->'image_id') is distinct from 'string'
      or (opt->>'image_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(opt->'image_path') is distinct from 'string' or char_length(opt->>'image_path') not between 1 and 200
      or storage.extension(opt->>'image_path') not in ('jpg','png','webp')
      or jsonb_typeof(opt->'image_updated_at') is distinct from 'string' or char_length(opt->>'image_updated_at') not between 1 and 40
      or jsonb_typeof(opt->'caption') is distinct from 'string' or char_length(btrim(opt->>'caption')) not between 1 and 280
      or btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or opt->>'caption' ~ E'[\r\n\u2028\u2029]'
      or cardinality(regexp_split_to_array(btrim(opt->>'caption'), '[[:space:]]+')) > 7
      or jsonb_typeof(opt->'reason') is distinct from 'string' or char_length(btrim(opt->>'reason')) not between 1 and 400 then
      raise exception 'Invalid saved image/caption pair' using errcode = '22023';
    end if;
    image_id := (opt->>'image_id')::uuid;
    image_time := private.source_timestamp(opt->>'image_updated_at');
    if image_time is null or not exists (select 1 from storage.objects o where o.id = image_id
      and o.bucket_id = 'caption-images' and o.name = opt->>'image_path' and o.updated_at = image_time
      and o.archived_at is null and not coalesce(o.is_delete_marker, false))
      or not private.can_use_caption_image(opt->>'image_path') then
      raise exception 'A selected image changed or is unavailable. Generate again.' using errcode = '40001';
    end if;
  end loop;
  update public.source_concept_drafts set options = p_options, recommended_image_id = p_recommended_image_id,
    model = btrim(p_model), status = 'draft_ready', lease_expires_at = null, error = null,
    revision = revision + 1, updated_at = now() where id = job.id;
  return job.id;
end; $$;
create function public.admin_finish_source_concept_draft(p_job_id uuid, p_token uuid, p_options jsonb,
  p_recommended_image_id uuid, p_model text)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_finish_source_concept_draft(p_job_id, p_token, p_options, p_recommended_image_id, p_model);
$$;

create function private.admin_fail_source_concept_draft(p_job_id uuid, p_token uuid, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; job public.source_concept_drafts%rowtype;
begin
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  perform id from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.claimed_by is distinct from caller then raise exception 'Only the claiming Admin can fail this generation' using errcode = '42501'; end if;
  if p_token is null or job.lease_token is distinct from p_token then raise exception 'This generation claim is no longer current' using errcode = '40001'; end if;
  if job.status = 'failed' then return; end if;
  if job.status <> 'processing' or job.lease_expires_at <= now() then raise exception 'This generation claim expired' using errcode = '40001'; end if;
  if p_error is null or char_length(btrim(p_error)) not between 1 and 700 then raise exception 'Use a bounded generation error' using errcode = '22023'; end if;
  update public.source_concept_drafts set status = 'failed', error = btrim(p_error), lease_expires_at = null,
    revision = revision + 1, updated_at = now() where id = job.id;
end; $$;
create function public.admin_fail_source_concept_draft(p_job_id uuid, p_token uuid, p_error text)
returns void language sql security invoker set search_path = '' as $$
  select private.admin_fail_source_concept_draft(p_job_id, p_token, p_error);
$$;

create function private.admin_update_source_concept_draft(p_job_id uuid, p_expected_revision integer, p_captions text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare source_id uuid; source public.source_items%rowtype; job public.source_concept_drafts%rowtype; captions_count integer;
begin
  perform private.source_require_admin();
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash then raise exception 'This source draft is unavailable or stale' using errcode = '40001'; end if;
  if p_expected_revision is null or job.revision <> p_expected_revision then raise exception 'This draft changed. Refresh before editing.' using errcode = '40001'; end if;
  perform o.id from storage.objects o where o.id::text in (select opt->>'image_id' from jsonb_array_elements(job.options) opt) order by o.id for share;
  if not private.source_concept_images_current(job) then raise exception 'A saved image changed. Generate again.' using errcode = '40001'; end if;
  captions_count := cardinality(p_captions);
  if p_captions is null or array_ndims(p_captions) is distinct from 1 or array_lower(p_captions,1) is distinct from 1
    or captions_count <> jsonb_array_length(job.options) or captions_count not between 1 and 3
    or exists (select 1 from unnest(p_captions) caption where caption is null or char_length(btrim(caption)) not between 1 and 280
      or btrim(regexp_replace(normalize(caption, NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or caption ~ E'[\r\n\u2028\u2029]')
    or (select count(distinct lower(btrim(regexp_replace(normalize(caption, NFKC), '[[:space:]]+', ' ', 'g'))))
      from unnest(p_captions) caption) <> captions_count then
    raise exception 'Keep one distinct nonempty caption per image, at most 280 characters each' using errcode = '22023';
  end if;
  update public.source_concept_drafts set options = (select jsonb_agg(jsonb_set(opt, '{caption}', to_jsonb(btrim(p_captions[n::integer])), false) order by n)
      from jsonb_array_elements(job.options) with ordinality entry(opt,n)), revision = revision + 1, updated_at = now()
    where id = job.id;
  return job.id;
end; $$;
create function public.admin_update_source_concept_draft(p_job_id uuid, p_expected_revision integer, p_captions text[])
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_update_source_concept_draft(p_job_id, p_expected_revision, p_captions);
$$;

create function private.admin_publish_source_concept_draft(p_job_id uuid, p_expected_revision integer,
  p_choice_index integer, p_style text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; opt jsonb; published uuid; prompt text;
begin
  if p_expected_revision is null or p_expected_revision < 1 or p_choice_index is null or p_choice_index not between 0 and 2
    or p_style is null or p_style not in ('dry','wholesome','absurd') then raise exception 'Choose a valid caption and style' using errcode = '22023'; end if;
  -- Match existing canonical publication's owner-before-source lock order.
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.status = 'published' then
    if job.selected_index is distinct from p_choice_index or job.published_style is distinct from p_style then raise exception 'A different concept was already published' using errcode = '40001'; end if;
    if job.published_generation_id is null then raise exception 'Published meme unavailable' using errcode = 'P0002'; end if;
    return job.published_generation_id;
  end if;
  if job.status <> 'draft_ready' or job.revision <> p_expected_revision or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) then raise exception 'This source draft changed, expired or is unavailable' using errcode = '40001'; end if;
  opt := job.options->p_choice_index;
  if opt is null then raise exception 'Choose an existing concept' using errcode = '22023'; end if;
  perform id from storage.objects where id = (opt->>'image_id')::uuid for share;
  if not exists (select 1 from storage.objects o where o.id = (opt->>'image_id')::uuid and o.bucket_id = 'caption-images'
    and o.name = opt->>'image_path' and o.updated_at = (opt->>'image_updated_at')::timestamptz
    and o.archived_at is null and not coalesce(o.is_delete_marker, false))
    or not private.can_use_caption_image(opt->>'image_path') then raise exception 'The selected image changed or is unavailable' using errcode = '40001'; end if;
  prompt := left('Create a topical meme from this source.' || E'\nTitle: ' || (job.source_snapshot->>'title')
    || E'\nSource: ' || (job.source_snapshot->>'url') || E'\nFacts: ' || (job.source_snapshot->>'body'), 3000);
  published := public.admin_create_image_generation(caller, opt->>'caption',
    left(job.source_snapshot->>'title', 500), p_style, job.model, prompt, opt->>'image_path');
  insert into public.prompt_chain_published_media(chain_id, chain_name, chain_revision, generation_id, created_by)
    values(job.chain_id, job.chain_snapshot->>'name', job.chain_revision, published, caller)
    on conflict(chain_id, generation_id) do nothing;
  update public.source_concept_drafts set status = 'published', published_generation_id = published, published_by = caller,
    selected_index = p_choice_index, published_style = p_style, lease_expires_at = null, error = null,
    revision = revision + 1, updated_at = now() where id = job.id;
  return published;
end; $$;
create function public.admin_publish_source_concept_draft(p_job_id uuid, p_expected_revision integer,
  p_choice_index integer, p_style text default 'dry')
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_publish_source_concept_draft(p_job_id, p_expected_revision, p_choice_index, p_style);
$$;

create function private.admin_skip_source_concept_draft(p_source_id uuid, p_expected_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
declare source public.source_items%rowtype;
begin
  perform private.source_require_admin();
  select * into source from public.source_items where id = p_source_id for update;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or source.revision <> p_expected_revision then raise exception 'The source changed. Refresh before skipping.' using errcode = '40001'; end if;
  if exists (select 1 from public.source_concept_drafts where source_item_id = source.id and source_hash = source.content_hash
    and status = 'processing' and lease_expires_at > now()) then raise exception 'Wait for draft generation to finish before skipping' using errcode = '40001'; end if;
  update public.source_items set status = 'skipped', revision = revision + 1, updated_at = now() where id = source.id and status <> 'skipped';
  update public.source_concept_drafts set status = 'skipped', lease_token = null, lease_expires_at = null,
    revision = revision + 1, updated_at = now() where source_item_id = source.id and source_hash = source.content_hash and status <> 'published';
end; $$;
create function public.admin_skip_source_concept_draft(p_source_id uuid, p_expected_revision integer)
returns void language sql security invoker set search_path = '' as $$
  select private.admin_skip_source_concept_draft(p_source_id, p_expected_revision);
$$;

-- All saved image/caption choices retain their files until reviewed or skipped.
-- A narrow definer count works even when a normal image owner cannot read this
-- Admin-only draft table. It exposes no source, prompt, caption, token or user.
create function private.source_concept_image_references(p_bucket text, p_name text, p_id uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select count(*) from public.source_concept_drafts d
    join public.source_items s on s.id = d.source_item_id and s.content_hash = d.source_hash and s.status = 'available'
    where p_bucket = 'caption-images' and d.status = 'draft_ready'
      and d.options @> jsonb_build_array(jsonb_build_object('image_path', p_name));
$$;
revoke all on function private.source_concept_image_references(text,text,uuid) from public, anon, service_role;
grant execute on function private.source_concept_image_references(text,text,uuid) to authenticated;

-- Preserve the live helper's six reference sources and security mode, adding
-- only the new Admin concept-draft reference count.
create or replace function private.image_reference_total(p_bucket text, p_name text, p_id uuid)
returns bigint language sql stable set search_path = '' as $$
  select (select count(*) from public.ai_generations where p_bucket = 'caption-images' and image_path = p_name)
    + (select count(*) from public.caption_drafts where p_bucket = 'caption-images' and image_path = p_name)
    + (select count(*) from public.prompt_chain_runs where p_bucket = 'caption-images'
       and input_media @> jsonb_build_array(jsonb_build_object('bucket',p_bucket,'path',p_name)))
    + (select count(*) from public.prompt_chain_run_steps where p_bucket = 'caption-images'
       and media @> jsonb_build_array(jsonb_build_object('bucket',p_bucket,'path',p_name)))
    + (select count(*) from public.profiles where private.image_reference_matches(profile_image,p_bucket,p_name,p_id))
    + (select count(*) from public.posts where private.image_reference_matches(image_src,p_bucket,p_name,p_id))
    + private.source_concept_image_references(p_bucket,p_name,p_id);
$$;

revoke all on function private.admin_get_source_draft_settings(), public.admin_get_source_draft_settings(),
  private.admin_save_source_draft_settings(integer,uuid,uuid,boolean), public.admin_save_source_draft_settings(integer,uuid,uuid,boolean),
  private.admin_list_source_concept_drafts(text,text,integer,uuid), public.admin_list_source_concept_drafts(text,text,integer,uuid),
  private.admin_claim_source_concept_draft(uuid,integer,boolean), public.admin_claim_source_concept_draft(uuid,integer,boolean),
  private.admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text), public.admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text),
  private.admin_fail_source_concept_draft(uuid,uuid,text), public.admin_fail_source_concept_draft(uuid,uuid,text),
  private.admin_update_source_concept_draft(uuid,integer,text[]), public.admin_update_source_concept_draft(uuid,integer,text[]),
  private.admin_publish_source_concept_draft(uuid,integer,integer,text), public.admin_publish_source_concept_draft(uuid,integer,integer,text),
  private.admin_skip_source_concept_draft(uuid,integer), public.admin_skip_source_concept_draft(uuid,integer)
  from public, anon, service_role;
grant execute on function private.admin_get_source_draft_settings(), public.admin_get_source_draft_settings(),
  private.admin_save_source_draft_settings(integer,uuid,uuid,boolean), public.admin_save_source_draft_settings(integer,uuid,uuid,boolean),
  private.admin_list_source_concept_drafts(text,text,integer,uuid), public.admin_list_source_concept_drafts(text,text,integer,uuid),
  private.admin_claim_source_concept_draft(uuid,integer,boolean), public.admin_claim_source_concept_draft(uuid,integer,boolean),
  private.admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text), public.admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text),
  private.admin_fail_source_concept_draft(uuid,uuid,text), public.admin_fail_source_concept_draft(uuid,uuid,text),
  private.admin_update_source_concept_draft(uuid,integer,text[]), public.admin_update_source_concept_draft(uuid,integer,text[]),
  private.admin_publish_source_concept_draft(uuid,integer,integer,text), public.admin_publish_source_concept_draft(uuid,integer,integer,text),
  private.admin_skip_source_concept_draft(uuid,integer), public.admin_skip_source_concept_draft(uuid,integer)
  to authenticated;

commit;
