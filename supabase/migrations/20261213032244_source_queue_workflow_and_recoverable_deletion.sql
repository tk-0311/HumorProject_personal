-- APPLIED / VERIFIED 2026-12-12 (America/New_York), production apbmaxmpvkaltywewlsh.
-- Applied after explicit user approval of the queue/eligibility/recoverable-deletion scope.
-- Applying this migration deletes no sources, generates no drafts and publishes
-- nothing. Existing published captions, jobs and provenance are retained.
begin;

do $preflight$
begin
  if md5(pg_get_functiondef('private.source_is_eligible(public.source_items)'::regprocedure)) <> 'e8758feb9266fd771107e5ef213c1232' then
    raise exception 'The existing source_is_eligible contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_claim_source_concept_draft(uuid,integer,boolean)'::regprocedure)) <> '377cfb4427aced075a90d99d320b1164' then
    raise exception 'The existing admin_claim_source_concept_draft contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_list_source_concept_drafts(text,text,integer,uuid)'::regprocedure)) <> '2692e5626a65896132397977fe83f121' then
    raise exception 'The existing admin_list_source_concept_drafts contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_list_source_memes(text,text,integer,uuid)'::regprocedure)) <> '522b8f251958c3053dde8aca733c506b' then
    raise exception 'The existing admin_list_source_memes contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.ingest_source_items(jsonb)'::regprocedure)) <> '2aadbb8cf1b505603c31e1ff16282481' then
    raise exception 'The existing ingest_source_items contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_skip_source_concept_draft(uuid,integer)'::regprocedure)) <> '42691760ccfdb078270c41beed61fdad' then
    raise exception 'The existing admin_skip_source_concept_draft contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_skip_source_meme(uuid,integer)'::regprocedure)) <> 'de9a1551330df6914ef817bdf3180dae' then
    raise exception 'The existing admin_skip_source_meme contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_update_source_concept_draft(uuid,integer,text[])'::regprocedure)) <> 'd67346331b1ae732306b95ea0806353a' then
    raise exception 'The existing admin_update_source_concept_draft contract changed. Reconcile this migration before applying it.';
  end if;
  if md5(pg_get_functiondef('private.admin_update_source_meme_draft(uuid,integer,text[])'::regprocedure)) <> '3eb3d931b90dfc1aaa2b508b552548bd' then
    raise exception 'The existing admin_update_source_meme_draft contract changed. Reconcile this migration before applying it.';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.source_concept_drafts'::regclass
    and conname = 'source_concept_drafts_attempt_count_check'
    and pg_get_constraintdef(oid) like '%attempt_count >= 1%attempt_count <= 3%') then
    raise exception 'The source draft attempt counter changed. Reconcile before widening manual retries.';
  end if;
end;
$preflight$;

alter table public.source_items add column deleted_at timestamptz;
alter table public.source_items add column deleted_by uuid references auth.users(id) on delete set null;
alter table public.source_items add constraint source_items_deleted_actor_check check (deleted_at is not null or deleted_by is null);
create index source_items_deleted_page_idx on public.source_items(deleted_at desc, id desc) where deleted_at is not null;
create index source_items_deleted_by_idx on public.source_items(deleted_by) where deleted_by is not null;
-- The counter remains monotonic. Automatic selection retains its three-claim
-- threshold; only an explicit Admin action may retry beyond that threshold.
alter table public.source_concept_drafts drop constraint source_concept_drafts_attempt_count_check;
alter table public.source_concept_drafts add constraint source_concept_drafts_attempt_count_check check (attempt_count >= 1);

-- Shared availability for explicit manual generation, save and publication.
-- News never expires solely because an undrafted article is over seven days old.
-- Confirmed events can be manually drafted before entering the automatic window.
create or replace function private.source_is_eligible(p_source public.source_items)
returns boolean language sql stable security invoker set search_path = '' as $$
  select coalesce(p_source.status = 'available' and p_source.deleted_at is null and case p_source.kind
    when 'event' then p_source.starts_at >= now() and upper(p_source.event_status) = 'CONFIRMED'
    when 'article' then p_source.published_at <= now()
      or p_source.published_on <= (now() at time zone 'America/New_York')::date
    else false end, false);
$$;

-- Half-open interval from the current instant to the same New York wall time
-- fourteen calendar days later. DST changes do not silently change the local day.
create function private.source_is_auto_eligible(p_source public.source_items)
returns boolean language sql stable security invoker set search_path = '' as $$
  select private.source_is_eligible(p_source) and (p_source.kind = 'article'
    or p_source.starts_at < (((now() at time zone 'America/New_York') + interval '14 days') at time zone 'America/New_York'));
$$;
revoke all on function private.source_is_auto_eligible(public.source_items) from public, anon, authenticated, service_role;

-- Internal advisory availability helper. Claim/delete checks still hold the
-- source lock, so a new lease cannot slip in after their checks.
create function private.source_has_active_generation(p_source_id uuid)
returns boolean language plpgsql stable security invoker set search_path = '' as $$
declare active boolean;
begin
  if exists (select 1 from public.source_meme_jobs where source_item_id = p_source_id
    and status = 'processing' and lease_expires_at > now())
    or exists (select 1 from public.source_concept_drafts where source_item_id = p_source_id
    and status = 'processing' and lease_expires_at > now()) then return true; end if;
  -- The independently proposed caption-choice upgrade is optional. Avoid a
  -- dependency on that unapplied migration while respecting it if later enabled.
  if to_regclass('private.source_caption_choice_upgrades') is not null then
    execute 'select exists (select 1 from private.source_caption_choice_upgrades u
      join public.source_concept_drafts d on d.id = u.draft_id
      where d.source_item_id = $1 and u.status = ''processing'' and u.lease_expires_at > now())'
      into active using p_source_id;
    if active then return true; end if;
  end if;
  return false;
end;
$$;
revoke all on function private.source_has_active_generation(uuid) from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.admin_claim_source_concept_draft(p_source_id uuid, p_expected_revision integer, p_regenerate boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    where private.source_is_auto_eligible(s)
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
    if job.attempt_count >= 3 and (p_source_id is null or job.status = 'skipped'
      or (job.status = 'draft_ready' and private.source_concept_images_current(job))) then
      raise exception 'This source revision reached its three-attempt limit' using errcode = '22023';
    end if;
    if job.attempt_count = 2147483647 then raise exception 'This source revision cannot receive another attempt' using errcode = '22023'; end if;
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
end; $function$
;

CREATE OR REPLACE FUNCTION private.admin_list_source_memes(p_view text, p_kind text, p_offset integer, p_source_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare caller uuid := private.source_require_admin(); result jsonb;
begin
  if p_view is null or p_view not in ('sources', 'drafts', 'history') or p_kind is null
    or p_kind not in ('all', 'article', 'event') or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Invalid source page' using errcode = '22023';
  end if;
  with records as (
    select s.*, j.id as job_id,
      case when j.status = 'draft_ready' and not private.source_image_is_current(j) then 'stale' else j.status end as job_status,
      j.chain_id, j.chain_revision, j.image_id, j.image_path,
      case when j.status = 'draft_ready' and not private.source_image_is_current(j)
        then 'The saved template or linked draft image changed. Generate again with the current image.' else j.error end as error,
      j.owner_user_id, j.draft_id, j.published_generation_id, j.attempt_count, j.lease_expires_at,
      coalesce(j.status = 'draft_ready' and not private.source_image_is_current(j), false) as image_stale,
      j.source_snapshot as job_source_snapshot,
      case when p_view = 'history' then coalesce(j.updated_at, s.updated_at) else s.first_seen_at end as sort_at,
      private.source_is_eligible(s) as eligible
    from public.source_items s
    left join lateral (select job.* from public.source_meme_jobs job
      where job.source_item_id = s.id
        and (p_view <> 'history' or job.status in ('published', 'skipped', 'failed', 'stale')
          or (job.status = 'draft_ready' and not private.source_image_is_current(job)))
      order by generation_number desc limit case when p_view = 'history' then 2147483647 else 1 end) j on true
    where s.deleted_at is null and (p_source_id is null or s.id = p_source_id) and (p_kind = 'all' or s.kind = p_kind)
      and (p_view = 'sources' or (p_view = 'drafts' and j.status = 'draft_ready' and private.source_image_is_current(j))
        or (p_view = 'history' and (s.status = 'skipped' or j.status in ('published', 'skipped', 'failed', 'stale')
          or (j.status = 'draft_ready' and not private.source_image_is_current(j)))))
  ), page as (select * from records order by sort_at desc, id desc, job_id desc nulls last limit 20 offset p_offset)
  select jsonb_build_object('items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'kind', s.kind,
      'title', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'title' end, s.title),
      'url', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'url' end, s.url),
      'body', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'body' end, s.body),
      'location', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'location' end, s.location),
      'published_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'published_at' else to_jsonb(s.published_at) end,
      'published_on', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'published_on' else to_jsonb(s.published_on) end,
      'starts_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'starts_at' else to_jsonb(s.starts_at) end,
      'ends_at', case when p_view = 'history' and s.job_source_snapshot is not null then s.job_source_snapshot->'ends_at' else to_jsonb(s.ends_at) end,
      'event_status', coalesce(case when p_view = 'history' then s.job_source_snapshot->>'event_status' end, s.event_status),
      'revision', s.revision, 'eligible', s.eligible,
      'status', case when p_view = 'history' and s.job_id is not null then s.job_status
        when s.status = 'skipped' then 'skipped' else coalesce(s.job_status, case when s.eligible then 'ready' else 'waiting' end) end,
      'latest_job', case when s.job_id is null then null else jsonb_build_object(
        'id', s.job_id, 'status', s.job_status, 'chain_id', s.chain_id, 'chain_revision', s.chain_revision,
        'image_id', s.image_id, 'image_path', s.image_path, 'error', s.error,
        'owner_user_id', s.owner_user_id, 'can_manage', s.owner_user_id = caller,
        'image_stale', s.image_stale,
        'attempt_count', s.attempt_count, 'lease_expires_at', s.lease_expires_at,
        'lease_active', coalesce(s.job_status = 'processing' and s.lease_expires_at > now(), false),
        'retryable', s.owner_user_id = caller and s.attempt_count < 3
          and (s.job_status = 'failed' or (s.job_status = 'processing' and s.lease_expires_at <= now())),
        'draft', (select jsonb_build_object('id', d.id, 'revision', d.edit_revision, 'captions', d.captions,
          'style', d.style, 'image_path', d.image_path) from public.caption_drafts d where d.id = s.draft_id and not s.image_stale),
        'published_generation_id', s.published_generation_id) end) order by s.sort_at desc, s.id desc, s.job_id desc nulls last)
      from page s), '[]'::jsonb), 'total', (select count(*) from records), 'offset', p_offset, 'limit', 20) into result;
  return result;
end; $function$
;

create or replace function private.admin_list_source_concept_drafts(p_view text, p_kind text, p_offset integer, p_source_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.source_require_admin();
  if p_view is null or p_view not in ('sources','queue','drafts','history','deleted') or p_kind is null
    or p_kind not in ('all','article','event') or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Invalid source draft page' using errcode = '22023';
  end if;
  with records as (
    select s.*, d.id as job_id, d.chain_id, d.chain_revision, d.source_snapshot as job_snapshot,
      d.status as stored_job_status, d.options, d.recommended_image_id, d.revision as draft_revision,
      case when d.status = 'processing' and d.lease_expires_at <= now() and d.error is null
        then 'Generation stopped before the draft was saved. Retry generation.' else d.error end as error,
      d.attempt_count, d.lease_expires_at, d.published_generation_id,
      case when p_view = 'deleted' then s.deleted_at
        when p_view = 'history' then coalesce(d.updated_at, s.updated_at) else s.first_seen_at end as sort_at,
      case when d.status = 'processing' and d.lease_expires_at <= now() then 'failed'
        when d.status = 'draft_ready' and not private.source_concept_images_current(d) then 'stale'
        when d.source_hash <> s.content_hash and d.status not in ('published','skipped') then 'stale'
        else d.status end as job_status,
      private.source_is_eligible(s) as eligible,
      private.source_is_auto_eligible(s) as auto_eligible,
      not private.source_has_active_generation(s.id) as can_change_deletion
    from public.source_items s
    left join lateral (
      select job.* from public.source_concept_drafts job where job.source_item_id = s.id
        and (p_view in ('history','deleted') or job.source_hash = s.content_hash)
        and (p_view <> 'history' or job.status in ('published','failed','stale','skipped')
          or job.source_hash <> s.content_hash
          or (job.status = 'processing' and job.lease_expires_at <= now())
          or (job.status = 'draft_ready' and not private.source_concept_images_current(job)))
      order by job.created_at desc, job.id desc
      limit case when p_view = 'history' then 2147483647 else 1 end
    ) d on true
    where (p_source_id is null or s.id = p_source_id) and (p_kind = 'all' or s.kind = p_kind)
      and ((p_view = 'deleted' and s.deleted_at is not null)
        or (p_view <> 'deleted' and s.deleted_at is null and (
          p_view = 'sources'
          or (p_view = 'queue' and private.source_is_eligible(s)
            and (d.id is null or d.status in ('processing','failed','stale')
              or (d.status = 'draft_ready' and not private.source_concept_images_current(d)))
            and not exists (select 1 from public.source_meme_jobs old
              where old.source_item_id = s.id and old.source_hash = s.content_hash
                and (old.status in ('draft_ready','published')
                  or (old.status = 'processing' and old.lease_expires_at > now()))))
          or (p_view = 'drafts' and d.status = 'draft_ready' and d.source_hash = s.content_hash
            and private.source_concept_images_current(d))
          or (p_view = 'history' and (s.status = 'skipped' or d.id is not null)))))
  ), page as (
    select * from records order by sort_at desc, id desc, job_id desc nulls last limit 20 offset p_offset
  )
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
    'revision', s.revision, 'eligible', s.eligible, 'auto_eligible', s.auto_eligible,
    'deleted_at', s.deleted_at,
    'can_delete', s.deleted_at is null and s.can_change_deletion,
    'can_restore', s.deleted_at is not null and s.can_change_deletion,
    'status', case when s.deleted_at is not null then 'deleted'
      when s.status = 'skipped' and p_view <> 'history' then 'skipped'
      else coalesce(s.job_status, case when s.auto_eligible then 'ready' when s.eligible then 'manual_ready' else 'waiting' end) end,
    'latest_job', case when s.job_id is null then null else jsonb_build_object(
      'id', s.job_id, 'generation_mode', 'concept', 'status', s.job_status,
      'chain_id', s.chain_id, 'chain_revision', s.chain_revision, 'error', s.error,
      'can_manage', true, 'attempt_count', s.attempt_count,
      'lease_expires_at', s.lease_expires_at,
      'lease_active', coalesce(s.stored_job_status = 'processing' and s.lease_expires_at > now(), false),
      'retryable', s.attempt_count < 3 and (s.stored_job_status = 'failed'
        or (s.stored_job_status = 'processing' and s.lease_expires_at <= now())),
      'manual_retryable', s.eligible and (s.job_status in ('failed','stale')
        or (s.stored_job_status = 'processing' and s.lease_expires_at <= now())),
      'published_generation_id', s.published_generation_id,
      'draft', case when s.stored_job_status in ('draft_ready','published') then jsonb_build_object(
        'id', s.job_id, 'revision', s.draft_revision, 'options', s.options,
        'recommended_image_id', s.recommended_image_id) else null end) end
    ) order by s.sort_at desc, s.id desc, s.job_id desc nulls last) from page s), '[]'::jsonb),
    'total', (select count(*) from records), 'offset', p_offset, 'limit', 20) into result;
  return result;
end;
$$;

CREATE OR REPLACE FUNCTION private.admin_skip_source_concept_draft(p_source_id uuid, p_expected_revision integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare source public.source_items%rowtype;
begin
  perform private.source_require_admin();
  select * into source from public.source_items where id = p_source_id for update;
  if source.deleted_at is not null then raise exception 'Restore this deleted source before skipping.' using errcode = '40001'; end if;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or source.revision <> p_expected_revision then raise exception 'The source changed. Refresh before skipping.' using errcode = '40001'; end if;
  if exists (select 1 from public.source_concept_drafts where source_item_id = source.id and source_hash = source.content_hash
    and status = 'processing' and lease_expires_at > now()) then raise exception 'Wait for draft generation to finish before skipping' using errcode = '40001'; end if;
  update public.source_items set status = 'skipped', revision = revision + 1, updated_at = now() where id = source.id and status <> 'skipped';
  update public.source_concept_drafts set status = 'skipped', lease_token = null, lease_expires_at = null,
    revision = revision + 1, updated_at = now() where source_item_id = source.id and source_hash = source.content_hash and status <> 'published';
end; $function$
;

CREATE OR REPLACE FUNCTION private.admin_skip_source_meme(p_source_id uuid, p_expected_revision integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare source public.source_items%rowtype; job public.source_meme_jobs%rowtype;
begin
  perform private.source_require_admin();
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || auth.uid()::text, 0));
  select * into source from public.source_items where id = p_source_id for update;
  if source.deleted_at is not null then raise exception 'Restore this deleted source before skipping.' using errcode = '40001'; end if;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or source.revision <> p_expected_revision then
    raise exception 'The source changed. Refresh before skipping.' using errcode = '40001';
  end if;
  select * into job from public.source_meme_jobs where source_item_id = source.id
    order by generation_number desc limit 1 for update;
  if job.id is not null and job.owner_user_id <> auth.uid() then
    raise exception 'Only the generating administrator can manage this source job' using errcode = '42501';
  end if;
  if job.status = 'processing' and job.lease_expires_at > now() then
    raise exception 'Wait for this generation to finish before skipping' using errcode = '40001';
  end if;
  update public.source_items set status = 'skipped', revision = revision + 1, updated_at = now()
    where id = source.id and status <> 'skipped';
  update public.source_meme_jobs set status = 'skipped', lease_token = null, lease_expires_at = null,
    updated_at = now() where id = job.id and status <> 'published';
  if job.status <> 'published' and job.draft_id is not null then
    delete from public.caption_drafts where id = job.draft_id and user_id = auth.uid();
  end if;
end; $function$
;

CREATE OR REPLACE FUNCTION private.admin_update_source_concept_draft(p_job_id uuid, p_expected_revision integer, p_captions text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare source_id uuid; source public.source_items%rowtype; job public.source_concept_drafts%rowtype; captions_count integer; captions_changed boolean;
begin
  perform private.source_require_admin();
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  if source.deleted_at is not null then raise exception 'Restore this deleted source before editing.' using errcode = '40001'; end if;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash then raise exception 'This source draft is unavailable or stale' using errcode = '40001'; end if;
  if p_expected_revision is null or job.revision <> p_expected_revision then raise exception 'This draft changed. Refresh before editing.' using errcode = '40001'; end if;
  perform o.id from storage.objects o where o.id::text in (select opt->>'image_id' from jsonb_array_elements(job.options) opt) order by o.id for share;
  if not private.source_concept_images_current(job) then raise exception 'A saved image changed. Generate again.' using errcode = '40001'; end if;
  captions_count := cardinality(p_captions);
  if p_captions is null or array_ndims(p_captions) is distinct from 1 or array_lower(p_captions,1) is distinct from 1
    or captions_count <> jsonb_array_length(job.options) or captions_count not between 1 and 9
    or exists (select 1 from unnest(p_captions) caption where caption is null or char_length(btrim(caption)) not between 1 and 280
      or btrim(regexp_replace(normalize(caption, NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or caption ~ E'[\r\n\u2028\u2029]')
    or (select count(distinct lower(btrim(regexp_replace(normalize(caption, NFKC), '[[:space:]]+', ' ', 'g'))))
      from unnest(p_captions) caption) <> captions_count then
    raise exception 'Keep a distinct nonempty caption for every saved choice, at most 280 characters each' using errcode = '22023';
  end if;
  captions_changed := exists (select 1 from jsonb_array_elements(job.options) with ordinality entry(opt,n)
    where opt->>'caption' is distinct from btrim(p_captions[n::integer]));
  -- Legacy editors can change wording but cannot leave old classifications
  -- attached to new text. Drop all metadata together to keep one option format.
  update public.source_concept_drafts set options = (select jsonb_agg(jsonb_set(
      case when captions_changed then opt - 'style' - 'keyword_ids' else opt end,
      '{caption}', to_jsonb(btrim(p_captions[n::integer])), false) order by n)
      from jsonb_array_elements(job.options) with ordinality entry(opt,n)), revision = revision + 1, updated_at = now()
    where id = job.id;
  return job.id;
end; $function$
;

CREATE OR REPLACE FUNCTION private.admin_update_source_meme_draft(p_job_id uuid, p_expected_revision integer, p_captions text[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_meme_jobs%rowtype; draft public.caption_drafts%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select source_item_id into source_id from public.source_meme_jobs where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  if source.deleted_at is not null then raise exception 'Restore this deleted source before editing.' using errcode = '40001'; end if;
  select * into job from public.source_meme_jobs where id = p_job_id for update;
  if job.id is null then raise exception 'Generation job unavailable' using errcode = 'P0002'; end if;
  if job.owner_user_id <> caller then raise exception 'Only the generating administrator can edit this draft' using errcode = '42501'; end if;
  if job.status <> 'draft_ready' or job.draft_id is null or job.source_hash <> source.content_hash then
    raise exception 'This source draft is unavailable or stale' using errcode = '40001';
  end if;
  perform id from storage.objects where id = job.image_id for share;
  if not private.source_image_is_current(job) then
    raise exception 'The saved template or linked draft image changed. Generate again.' using errcode = '40001';
  end if;
  select * into draft from public.caption_drafts where id = job.draft_id and user_id = caller for update;
  if draft.id is null then raise exception 'Draft unavailable' using errcode = 'P0002'; end if;
  if p_expected_revision is null or draft.edit_revision <> p_expected_revision then
    raise exception 'This draft changed. Refresh before editing.' using errcode = '40001';
  end if;
  if cardinality(p_captions) is distinct from 9 or not coalesce(public.valid_caption_draft_options(p_captions), false) then
    raise exception 'Expected nine valid caption options' using errcode = '22023';
  end if;
  update public.caption_drafts set captions = p_captions where id = draft.id;
  update public.source_meme_jobs set updated_at = now() where id = job.id;
  return draft.id;
end; $function$
;
-- Recoverable source deletion. No source/job/history/generation row is removed.
-- Existing ingestion updates explicitly name their columns and never clear
-- deleted_at/deleted_by, so a later scrape cannot resurrect a deleted identity.
create function private.admin_delete_source_item(p_source_id uuid, p_expected_revision integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source public.source_items%rowtype;
begin
  if p_source_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Send the current source revision' using errcode = '22023';
  end if;
  select * into source from public.source_items where id = p_source_id for update;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if source.revision <> p_expected_revision or source.deleted_at is not null then
    raise exception 'This source changed or was already deleted. Refresh before continuing.' using errcode = '40001';
  end if;
  -- All writers of these jobs acquire the source first. Lock deterministic job
  -- sets before checking active claims, including claims for an older hash.
  perform id from public.source_meme_jobs where source_item_id = source.id order by id for update;
  perform id from public.source_concept_drafts where source_item_id = source.id order by id for update;
  if private.source_has_active_generation(source.id) then
    raise exception 'Wait for the active generation to finish before deleting this source' using errcode = '40001';
  end if;
  update public.source_items set deleted_at = now(), deleted_by = caller,
    revision = revision + 1, updated_at = now() where id = source.id;
  return source.id;
end;
$$;
create function public.admin_delete_source_item(p_source_id uuid, p_expected_revision integer)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_delete_source_item(p_source_id, p_expected_revision);
$$;

create function private.admin_restore_source_item(p_source_id uuid, p_expected_revision integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source public.source_items%rowtype;
begin
  if p_source_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Send the current source revision' using errcode = '22023';
  end if;
  select * into source from public.source_items where id = p_source_id for update;
  if not found then raise exception 'Source unavailable' using errcode = 'P0002'; end if;
  if source.revision <> p_expected_revision or source.deleted_at is null then
    raise exception 'This source changed or was already restored. Refresh before continuing.' using errcode = '40001';
  end if;
  perform id from public.source_meme_jobs where source_item_id = source.id order by id for update;
  perform id from public.source_concept_drafts where source_item_id = source.id order by id for update;
  if private.source_has_active_generation(source.id) then
    raise exception 'Wait for the active generation to finish before restoring this source' using errcode = '40001';
  end if;
  -- Retain the pre-delete available/skipped state; restore does not unskip an
  -- intentionally skipped source or alter any saved or published draft.
  update public.source_items set deleted_at = null, deleted_by = null,
    revision = revision + 1, updated_at = now() where id = source.id;
  return source.id;
end;
$$;
create function public.admin_restore_source_item(p_source_id uuid, p_expected_revision integer)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_restore_source_item(p_source_id, p_expected_revision);
$$;

revoke all on function private.admin_delete_source_item(uuid,integer), public.admin_delete_source_item(uuid,integer),
  private.admin_restore_source_item(uuid,integer), public.admin_restore_source_item(uuid,integer)
  from public, anon, service_role;
grant execute on function private.admin_delete_source_item(uuid,integer), public.admin_delete_source_item(uuid,integer),
  private.admin_restore_source_item(uuid,integer), public.admin_restore_source_item(uuid,integer)
  to authenticated;

-- New capability is separate from caption generation/metadata capabilities.
-- Install it last so a client never observes a partially installed workflow.
create function private.admin_get_source_queue_capabilities()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();
  return jsonb_build_object('version', 2, 'event_window_days', 14, 'article_expiry_days', null,
    'manual_future_events', true, 'source_deletion', true);
end;
$$;
create function public.admin_get_source_queue_capabilities()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_queue_capabilities();
$$;
revoke all on function private.admin_get_source_queue_capabilities(), public.admin_get_source_queue_capabilities()
  from public, anon, service_role;
grant execute on function private.admin_get_source_queue_capabilities(), public.admin_get_source_queue_capabilities()
  to authenticated;

commit;
