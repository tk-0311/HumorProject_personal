-- APPLIED / VERIFIED 2026-12-12 America/New_York in production project apbmaxmpvkaltywewlsh.
-- Requires the separately approved/applied multiple-publications migration.
-- Existing options and publications are not rewritten. This widens the saved
-- draft contract to at most three images with three caption choices per image,
-- with per-caption AI style and keyword IDs plus safe reclassification reads/edits.
begin;

do $$ begin
  if to_regprocedure('private.admin_publish_source_concept_choices(uuid,integer,integer[],text)') is null
    or to_regclass('private.source_concept_publications') is null
    or to_regprocedure('private.admin_publish_source_concept_choices_auto(uuid,integer,integer[])') is null
    or to_regprocedure('private.source_validate_caption_metadata(jsonb)') is null then
    raise exception 'Apply the approved source concept multiple-publications migration first';
  end if;
end; $$;

-- These names were verified read-only in the installed source-draft contract.
-- All existing rows satisfy the wider checks; there is no data backfill.
alter table public.source_concept_drafts
  drop constraint source_concept_drafts_options_check,
  drop constraint source_concept_drafts_check1,
  drop constraint source_concept_drafts_selected_index_check,
  add constraint source_concept_drafts_options_check check (
    jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 0 and 9
      and pg_column_size(options) <= 60000),
  add constraint source_concept_drafts_check1 check (
    status not in ('draft_ready','published')
      or (jsonb_array_length(options) between 1 and 9 and recommended_image_id is not null and model is not null)),
  add constraint source_concept_drafts_selected_index_check check (selected_index between 0 and 8);

create or replace function private.source_concept_images_current(p_draft public.source_concept_drafts)
returns boolean language sql stable security definer set search_path = '' as $$
  select jsonb_array_length(p_draft.options) between 1 and 9
    and not exists (select 1 from jsonb_array_elements(p_draft.options) opt
      where not exists (select 1 from storage.objects o
        where o.id::text = opt->>'image_id' and o.bucket_id = 'caption-images'
          and o.name = opt->>'image_path' and o.updated_at = (opt->>'image_updated_at')::timestamptz
          and o.archived_at is null and not coalesce(o.is_delete_marker, false)));
$$;

create or replace function private.admin_finish_source_concept_draft(p_job_id uuid, p_token uuid, p_options jsonb,
  p_recommended_image_id uuid, p_model text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); source_id uuid; source public.source_items%rowtype;
  job public.source_concept_drafts%rowtype; opt jsonb; image_id uuid; image_time timestamptz; metadata_mode boolean;
begin
  -- Match every metadata/catalog writer's lock order before source/job rows.
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.claimed_by is distinct from caller then raise exception 'Only the claiming Admin can finish this generation' using errcode = '42501'; end if;
  if p_token is null or job.lease_token is distinct from p_token then raise exception 'This generation claim is no longer current' using errcode = '40001'; end if;
  if job.status in ('draft_ready','published') then return job.id; end if;
  if job.status <> 'processing' or job.lease_expires_at <= now() or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) then raise exception 'This claim expired or its source changed' using errcode = '40001'; end if;
  if p_options is null or jsonb_typeof(p_options) is distinct from 'array' then
    raise exception 'Expected saved image/caption choices' using errcode = '22023';
  end if;
  if jsonb_array_length(p_options) not between 1 and 9 or pg_column_size(p_options) > 60000
    or p_model is null or char_length(btrim(p_model)) not between 1 and 100
    or p_recommended_image_id is null or p_options->0->>'image_id' is distinct from p_recommended_image_id::text then
    raise exception 'Expected one to nine image/caption choices with the recommended image first' using errcode = '22023';
  end if;
  if (select count(distinct entry.value->>'image_id') from jsonb_array_elements(p_options) entry) not between 1 and 3
    or exists (select 1 from jsonb_array_elements(p_options) entry group by entry.value->>'image_id'
      having count(*) > 3 or count(distinct (entry.value->'image_path', entry.value->'image_updated_at')) <> 1)
    or (select count(distinct lower(btrim(regexp_replace(normalize(entry.value->>'caption', NFKC), '[[:space:]]+', ' ', 'g'))))
      from jsonb_array_elements(p_options) entry) <> jsonb_array_length(p_options) then
    raise exception 'Use at most three captions per image, matching image versions, and distinct captions' using errcode = '22023';
  end if;
  metadata_mode := (p_options->0 ? 'style') or (p_options->0 ? 'keyword_ids');
  -- Repeated image IDs share one exact saved path/time. Lock each actual object
  -- once, in a fixed order, before checking all persisted choices.
  perform o.id from storage.objects o where o.id::text in
    (select entry.value->>'image_id' from jsonb_array_elements(p_options) entry) order by o.id for share;
  for opt in select value from jsonb_array_elements(p_options) loop
    if jsonb_typeof(opt) is distinct from 'object' then
      raise exception 'Invalid saved image/caption choice' using errcode = '22023';
    end if;
    if (select count(*) from jsonb_object_keys(opt)) <> (case when metadata_mode then 7 else 5 end)
      or (metadata_mode and not (opt ?& array['style','keyword_ids']))
      or not (opt ?& array['image_id','image_path','image_updated_at','caption','reason'])
      or jsonb_typeof(opt->'image_id') is distinct from 'string'
      or (opt->>'image_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(opt->'image_path') is distinct from 'string' or char_length(opt->>'image_path') not between 1 and 200
      or storage.extension(opt->>'image_path') not in ('jpg','png','webp')
      or jsonb_typeof(opt->'image_updated_at') is distinct from 'string' or char_length(opt->>'image_updated_at') not between 1 and 40
      or jsonb_typeof(opt->'caption') is distinct from 'string' or char_length(btrim(opt->>'caption')) not between 1 and 280
      or btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')) = ''
      or opt->>'caption' ~ E'[\r\n\u2028\u2029]'
      or cardinality(regexp_split_to_array(btrim(regexp_replace(normalize(opt->>'caption', NFKC), '[[:space:]]+', ' ', 'g')), ' ')) > 7
      or jsonb_typeof(opt->'reason') is distinct from 'string' or char_length(btrim(opt->>'reason')) not between 1 and 400 then
      raise exception 'Invalid saved image/caption choice' using errcode = '22023';
    end if;
    if metadata_mode then
      perform private.source_validate_caption_metadata(jsonb_build_object('style', opt->'style', 'keyword_ids', opt->'keyword_ids'));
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

create or replace function private.admin_update_source_concept_draft(p_job_id uuid, p_expected_revision integer, p_captions text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare source_id uuid; source public.source_items%rowtype; job public.source_concept_drafts%rowtype; captions_count integer; captions_changed boolean;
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
end; $$;

-- Read the exact immutable caption/image candidates before classifying them.
-- This function writes nothing and deliberately returns no lease/audit fields.
create function private.admin_get_source_caption_metadata_context(p_job_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare job public.source_concept_drafts%rowtype; source public.source_items%rowtype; configured jsonb;
begin
  perform private.source_require_admin();
  if p_job_id is null then raise exception 'Choose a saved source draft' using errcode = '22023'; end if;
  select * into job from public.source_concept_drafts where id = p_job_id;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  select * into source from public.source_items where id = job.source_item_id;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash
    or not private.source_is_eligible(source) then
    raise exception 'This source draft changed, expired or is unavailable' using errcode = '40001';
  end if;
  if not private.source_concept_images_current(job)
    or exists (select 1 from jsonb_array_elements(job.options) opt
      where not private.can_use_caption_image(opt->>'image_path')) then
    raise exception 'A saved image changed or is unavailable' using errcode = '40001';
  end if;
  -- Classification uses this chain's current saved editable prompts. Original
  -- generation chain/model snapshots remain untouched by later classification.
  configured := private.admin_get_source_concept_chain(job.chain_id);
  return jsonb_build_object('id', job.id, 'revision', job.revision, 'options', job.options,
    'source_snapshot', job.source_snapshot, 'chain_id', job.chain_id,
    'chain_revision', (configured->>'revision')::integer);
end; $$;
create function public.admin_get_source_caption_metadata_context(p_job_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_caption_metadata_context(p_job_id);
$$;

-- Save human wording and matching AI metadata in a single optimistic update.
-- Metadata is positional; clients cannot change image identities or reasons.
create function private.admin_update_source_concept_draft_metadata(p_job_id uuid, p_expected_revision integer,
  p_captions text[], p_metadata jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare source_id uuid; source public.source_items%rowtype; job public.source_concept_drafts%rowtype;
  captions_count integer; metadata jsonb; revised jsonb;
begin
  perform private.source_require_admin();
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  select source_item_id into source_id from public.source_concept_drafts where id = p_job_id;
  select * into source from public.source_items where id = source_id for update;
  select * into job from public.source_concept_drafts where id = p_job_id for update;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.status <> 'draft_ready' or job.source_hash <> source.content_hash or not private.source_is_eligible(source) then
    raise exception 'This source draft changed, expired or is unavailable' using errcode = '40001';
  end if;
  if p_expected_revision is null or job.revision <> p_expected_revision then
    raise exception 'This draft changed. Refresh before editing.' using errcode = '40001';
  end if;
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
  if p_metadata is null or jsonb_typeof(p_metadata) is distinct from 'array' then
    raise exception 'Keep automatic style and keywords for every saved caption' using errcode = '22023';
  end if;
  if jsonb_array_length(p_metadata) <> captions_count then
    raise exception 'Keep automatic style and keywords for every saved caption' using errcode = '22023';
  end if;
  for metadata in select value from jsonb_array_elements(p_metadata) loop
    perform private.source_validate_caption_metadata(metadata);
  end loop;
  perform o.id from storage.objects o where o.id::text in
    (select opt->>'image_id' from jsonb_array_elements(job.options) opt) order by o.id for share;
  if not private.source_concept_images_current(job) then
    raise exception 'A saved image changed. Generate again.' using errcode = '40001';
  end if;
  select jsonb_agg(jsonb_set(opt, '{caption}', to_jsonb(btrim(p_captions[n::integer])), false)
    || (p_metadata->((n-1)::integer)) order by n) into revised
    from jsonb_array_elements(job.options) with ordinality entry(opt,n);
  if pg_column_size(revised) > 60000 then raise exception 'Saved caption choices are too large' using errcode = '22023'; end if;
  update public.source_concept_drafts set options = revised, revision = revision + 1, updated_at = now() where id = job.id;
  return job.id;
end; $$;
create function public.admin_update_source_concept_draft_metadata(p_job_id uuid, p_expected_revision integer,
  p_captions text[], p_metadata jsonb)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_update_source_concept_draft_metadata(p_job_id, p_expected_revision, p_captions, p_metadata);
$$;

-- Once capabilities activate, even old clients' style arguments cannot override
-- saved per-caption classification or bypass AI keyword persistence.
create or replace function private.admin_publish_source_concept_choices(p_job_id uuid, p_expected_revision integer,
  p_choice_indices integer[], p_style text)
returns uuid[] language sql security definer set search_path = '' as $$
  select private.admin_publish_source_concept_choices_auto(p_job_id, p_expected_revision, p_choice_indices);
$$;

-- The capability is available only when the full persistence contract commits.
-- Callers must read this before AI; older databases retain one caption/image.
create function private.admin_get_source_draft_capabilities()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.source_require_admin();
  return jsonb_build_object('caption_options_per_image', 3, 'max_images', 3, 'max_options', 9, 'caption_metadata', true);
end; $$;
create function public.admin_get_source_draft_capabilities()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_draft_capabilities();
$$;
revoke all on function private.admin_get_source_draft_capabilities(), public.admin_get_source_draft_capabilities(),
  private.admin_get_source_caption_metadata_context(uuid), public.admin_get_source_caption_metadata_context(uuid),
  private.admin_update_source_concept_draft_metadata(uuid,integer,text[],jsonb), public.admin_update_source_concept_draft_metadata(uuid,integer,text[],jsonb)
  from public, anon, service_role;
grant execute on function private.admin_get_source_draft_capabilities(), public.admin_get_source_draft_capabilities(),
  private.admin_get_source_caption_metadata_context(uuid), public.admin_get_source_caption_metadata_context(uuid),
  private.admin_update_source_concept_draft_metadata(uuid,integer,text[],jsonb), public.admin_update_source_concept_draft_metadata(uuid,integer,text[],jsonb)
  to authenticated;

-- CREATE OR REPLACE preserves existing function ACLs. Reassert the non-client
-- image helper's denial explicitly; existing finish/edit wrappers are unchanged.
revoke all on function private.source_concept_images_current(public.source_concept_drafts)
  from public, anon, authenticated, service_role;

commit;
