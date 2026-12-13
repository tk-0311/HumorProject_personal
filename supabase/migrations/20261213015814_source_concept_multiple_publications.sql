-- APPLIED / VERIFIED 2026-12-12 America/New_York in production project apbmaxmpvkaltywewlsh.
-- Requires the installed shared_source_concept_drafts contract. This adds
-- atomic multi-option publication and receipts; it performs no backfill/seed,
-- AI work, or publication during migration application. Automatic publication
-- validates saved per-caption style/keywords and preserves existing tag corrections.
begin;

create table private.source_concept_publications (
  draft_id uuid not null references public.source_concept_drafts(id) on delete cascade,
  choice_index integer not null check (choice_index between 0 and 8),
  generation_id uuid references public.ai_generations(id) on delete set null,
  published_style text not null check (published_style in ('dry','wholesome','absurd')),
  published_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (draft_id, choice_index)
);
create index source_concept_publications_generation_idx on private.source_concept_publications(generation_id);
create index source_concept_publications_publisher_idx on private.source_concept_publications(published_by);
alter table private.source_concept_publications enable row level security;
revoke all on private.source_concept_publications from public, anon, authenticated, service_role;

-- Internal validator. Every writing caller takes the shared catalog lock before
-- source/job/owner locks, matching Admin's existing keyword mutations.
create function private.source_validate_caption_metadata(p_metadata jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_metadata is null or jsonb_typeof(p_metadata) is distinct from 'object' then
    raise exception 'Expected automatic caption style and keywords' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_metadata)) <> 2
    or not (p_metadata ?& array['style','keyword_ids'])
    or jsonb_typeof(p_metadata->'style') is distinct from 'string'
    or p_metadata->>'style' not in ('dry','wholesome','absurd')
    or jsonb_typeof(p_metadata->'keyword_ids') is distinct from 'array' then
    raise exception 'Expected a caption style and up to four catalog keywords' using errcode = '22023';
  end if;
  if jsonb_array_length(p_metadata->'keyword_ids') > 4
    or exists (select 1 from jsonb_array_elements(p_metadata->'keyword_ids') k
      where jsonb_typeof(k) is distinct from 'string'
        or k #>> '{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    or (select count(distinct k) from jsonb_array_elements(p_metadata->'keyword_ids') k)
      <> jsonb_array_length(p_metadata->'keyword_ids')
    or (select count(*) from public.meme_keywords k where k.active and k.id::text in
      (select value #>> '{}' from jsonb_array_elements(p_metadata->'keyword_ids')))
      <> jsonb_array_length(p_metadata->'keyword_ids') then
    raise exception 'Choose up to four distinct active catalog keywords' using errcode = '22023';
  end if;
end; $$;
revoke all on function private.source_validate_caption_metadata(jsonb) from public, anon, authenticated, service_role;

-- Source-only creation preserves the existing canonical validation, locks and
-- cleanup, and additionally reports whether THIS call inserted the generation.
-- Other existing Admin writers do not all take canonical locks; INSERT RETURNING
-- is therefore the authority for whether AI tags may be assigned.
create function private.source_create_image_generation(p_caption text, p_situation text,
  p_style text, p_model text, p_prompt text, p_image_path text)
returns table(generation_id uuid, created boolean)
language plpgsql security definer set search_path = '' as $$
declare caller uuid := private.source_require_admin(); saved_id uuid; fingerprint text; inserted boolean := false;
begin
  if p_caption is null or char_length(btrim(p_caption)) not between 1 and 280
    or p_situation is null or char_length(btrim(p_situation)) not between 1 and 500
    or p_style is null or p_style not in ('dry','wholesome','absurd')
    or p_model is null or char_length(btrim(p_model)) not between 1 and 100
    or p_prompt is null or char_length(p_prompt) not between 1 and 3000
    or p_image_path is null or char_length(p_image_path) not between 1 and 200
    or storage.extension(p_image_path) not in ('jpg','png','webp')
    or not exists (select 1 from storage.objects where bucket_id = 'caption-images' and name = p_image_path)
    or not exists (select 1 from public.profiles where user_id = caller) then
    raise exception 'Invalid image caption details' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  fingerprint := private.caption_result_key(caller, p_image_path, p_style, array[btrim(p_caption)]);
  perform pg_advisory_xact_lock(hashtextextended('caption-published:' || fingerprint, 0));
  select g.id into saved_id from public.ai_generations g where g.user_id = caller and g.content_key = fingerprint for share of g nowait;
  if saved_id is not null then
    perform private.retire_published_caption_drafts(saved_id);
    return query select saved_id, false;
    return;
  end if;
  insert into public.ai_generations(user_id, situation, prompt, caption, style, model, image_path)
    values(caller, btrim(p_situation), p_prompt, btrim(p_caption), p_style, btrim(p_model), p_image_path)
    on conflict(content_key) where content_key is not null do nothing returning id into saved_id;
  inserted := saved_id is not null;
  if not inserted then
    select g.id into saved_id from public.ai_generations g where g.user_id = caller and g.content_key = fingerprint for share of g nowait;
  end if;
  if saved_id is null then raise exception 'The meme publication could not be verified' using errcode = 'P0002'; end if;
  perform private.retire_published_caption_drafts(saved_id);
  return query select saved_id, inserted;
end; $$;
revoke all on function private.source_create_image_generation(text,text,text,text,text,text)
  from public, anon, authenticated, service_role;

create function private.admin_publish_source_concept_choices(p_job_id uuid, p_expected_revision integer,
  p_choice_indices integer[], p_style text)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin();
  observed public.source_concept_drafts%rowtype;
  job public.source_concept_drafts%rowtype;
  source public.source_items%rowtype;
  chosen integer[]; recorded_choices integer[]; generations uuid[];
  styles text[]; opt jsonb; choice integer; published uuid; prompt text; lock_key bigint;
begin
  if p_job_id is null or p_expected_revision is null or p_expected_revision < 1
    or p_choice_indices is null or cardinality(p_choice_indices) not between 1 and 9
    or array_ndims(p_choice_indices) is distinct from 1 or array_lower(p_choice_indices,1) is distinct from 1
    or exists (select 1 from unnest(p_choice_indices) n where n is null or n not between 0 and 8)
    or (select count(distinct n) from unnest(p_choice_indices) n) <> cardinality(p_choice_indices)
    or p_style is null or p_style not in ('dry','wholesome','absurd') then
    raise exception 'Choose one to nine different saved memes and a valid style' using errcode = '22023';
  end if;
  select array_agg(n order by n) into chosen from unnest(p_choice_indices) n;

  -- The existing canonical publisher locks owner before fingerprint, and its
  -- fingerprint includes that owner. Hold the same owner lock across the whole
  -- batch, then take all selected fingerprints in a canonical lock-key order.
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select * into observed from public.source_concept_drafts where id = p_job_id;
  if not found then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if observed.status <> 'published' then
    if observed.status <> 'draft_ready' or observed.revision <> p_expected_revision then
      raise exception 'This draft changed. Refresh before publishing.' using errcode = '40001';
    end if;
    if exists (select 1 from unnest(chosen) n where n >= jsonb_array_length(observed.options)) then
      raise exception 'Choose existing saved meme options' using errcode = '22023';
    end if;
    for lock_key in
      select distinct hashtextextended('caption-published:' || private.caption_result_key(caller,
        observed.options->n->>'image_path', p_style, array[btrim(observed.options->n->>'caption')]), 0) as key
      from unnest(chosen) n order by key
    loop
      perform pg_advisory_xact_lock(lock_key);
    end loop;
  end if;

  -- Canonical cleanup can retire the caller's old source-linked caption drafts
  -- and then lock those source rows through their publication trigger. Reserve
  -- those dependencies before the target job. NOWAIT converts contention into
  -- a retryable conflict instead of creating a cross-source lock-order cycle.
  -- The owner lock prevents ordinary legacy finish/edit/publish calls from
  -- adding/changing source-linked caption drafts during this preflight.
  perform s.id from public.source_items s
    where s.id = observed.source_item_id or exists (
      select 1 from public.source_meme_jobs old
        join public.caption_drafts d on d.id = old.original_draft_id
      where old.source_item_id = s.id and old.owner_user_id = caller and d.user_id = caller
    ) order by s.id for update of s nowait;
  perform d.id from public.caption_drafts d
    where d.user_id = caller and exists (select 1 from public.source_meme_jobs old
      where old.original_draft_id = d.id and old.owner_user_id = caller)
    order by d.id for update of d nowait;

  -- Legacy Admin writers may edit caption/style/image without advisory locks.
  -- Pin known generation rows against edits and deletion before the draft lock,
  -- using NOWAIT to avoid generation-update/FK lock-order inversions.
  perform g.id from public.ai_generations g
    where g.id = observed.published_generation_id
      or exists (select 1 from private.source_concept_publications r
        where r.draft_id = observed.id and r.generation_id = g.id)
      or (g.user_id = caller and g.content_key in (
        select private.caption_result_key(caller, observed.options->n->>'image_path',
          p_style, array[btrim(observed.options->n->>'caption')])
        from unnest(chosen) n where n < jsonb_array_length(observed.options)
      ))
    order by g.id for share of g nowait;

  select * into source from public.source_items where id = observed.source_item_id;
  select * into job from public.source_concept_drafts where id = p_job_id for update nowait;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.source_item_id is distinct from observed.source_item_id
    or job.revision is distinct from observed.revision or job.status is distinct from observed.status then
    raise exception 'This draft changed. Refresh before publishing.' using errcode = '40001';
  end if;

  if job.status = 'published' then
    select array_agg(r.choice_index order by r.choice_index),
      array_agg(r.generation_id order by r.choice_index), array_agg(r.published_style order by r.choice_index)
      into recorded_choices, generations, styles
      from private.source_concept_publications r where r.draft_id = job.id;
    if recorded_choices is null then
      -- Existing one-choice publications remain readable/retryable without a
      -- data backfill. Their original receipt is represented by existing fields.
      recorded_choices := array[job.selected_index];
      generations := array[job.published_generation_id];
      styles := array[job.published_style];
    end if;
    if recorded_choices is distinct from chosen
      or exists (select 1 from unnest(styles) style where style is distinct from p_style) then
      raise exception 'A different set of memes or style was already published' using errcode = '40001';
    end if;
    if exists (select 1 from unnest(generations) generation where generation is null
      or not exists (select 1 from public.ai_generations g where g.id = generation)) then
      raise exception 'A published meme is no longer available' using errcode = 'P0002';
    end if;
    return generations;
  end if;

  if job.status <> 'draft_ready' or job.revision <> p_expected_revision
    or job.source_hash <> source.content_hash or not private.source_is_eligible(source) then
    raise exception 'This source draft changed, expired or is unavailable' using errcode = '40001';
  end if;
  if exists (select 1 from unnest(chosen) n where n >= jsonb_array_length(job.options)) then
    raise exception 'Choose existing saved meme options' using errcode = '22023';
  end if;

  -- Lock and validate EVERY selected image before creating any publication.
  perform o.id from storage.objects o where o.id::text in (
    select job.options->n->>'image_id' from unnest(chosen) n
  ) order by o.id for share of o nowait;
  foreach choice in array chosen loop
    opt := job.options->choice;
    if not exists (select 1 from storage.objects o
      where o.id = (opt->>'image_id')::uuid and o.bucket_id = 'caption-images'
        and o.name = opt->>'image_path' and o.updated_at = (opt->>'image_updated_at')::timestamptz
        and o.archived_at is null and not coalesce(o.is_delete_marker, false))
      or not private.can_use_caption_image(opt->>'image_path') then
      raise exception 'A selected image changed or is unavailable' using errcode = '40001';
    end if;
  end loop;

  prompt := left('Create a topical meme from this source.' || E'\nTitle: ' || (job.source_snapshot->>'title')
    || E'\nSource: ' || (job.source_snapshot->>'url') || E'\nFacts: ' || (job.source_snapshot->>'body'), 3000);
  generations := array[]::uuid[];
  foreach choice in array chosen loop
    opt := job.options->choice;
    published := public.admin_create_image_generation(caller, opt->>'caption',
      left(job.source_snapshot->>'title', 500), p_style, job.model, prompt, opt->>'image_path');
    if published is null then raise exception 'The meme publication could not be verified' using errcode = 'P0002'; end if;
    insert into public.prompt_chain_published_media(chain_id, chain_name, chain_revision, generation_id, created_by)
      values(job.chain_id, job.chain_snapshot->>'name', job.chain_revision, published, caller)
      on conflict(chain_id, generation_id) do nothing;
    insert into private.source_concept_publications(draft_id, choice_index, generation_id, published_style, published_by)
      values(job.id, choice, published, p_style, caller);
    generations := array_append(generations, published);
  end loop;
  update public.source_concept_drafts set status = 'published', published_generation_id = generations[1], published_by = caller,
    selected_index = chosen[1], published_style = p_style, lease_expires_at = null, error = null,
    revision = revision + 1, updated_at = now() where id = job.id;
  return generations;
exception when lock_not_available or deadlock_detected then
  raise exception 'Publication is busy. Refresh and retry the same selection.' using errcode = '40001';
end; $$;

-- The new caller sends only saved option indices. Each option owns its style.
create function private.admin_publish_source_concept_choices_auto(p_job_id uuid, p_expected_revision integer,
  p_choice_indices integer[])
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := private.source_require_admin();
  observed public.source_concept_drafts%rowtype;
  job public.source_concept_drafts%rowtype;
  source public.source_items%rowtype;
  chosen integer[]; recorded_choices integer[]; generations uuid[];
  styles text[]; opt jsonb; choice integer; published uuid; was_created boolean; prompt text; lock_key bigint;
begin
  if p_job_id is null or p_expected_revision is null or p_expected_revision < 1
    or p_choice_indices is null or cardinality(p_choice_indices) not between 1 and 9
    or array_ndims(p_choice_indices) is distinct from 1 or array_lower(p_choice_indices,1) is distinct from 1
    or exists (select 1 from unnest(p_choice_indices) n where n is null or n not between 0 and 8)
    or (select count(distinct n) from unnest(p_choice_indices) n) <> cardinality(p_choice_indices) then
    raise exception 'Choose one to nine different saved memes' using errcode = '22023';
  end if;
  select array_agg(n order by n) into chosen from unnest(p_choice_indices) n;

  -- Lock the catalog before all owner/fingerprint/row locks. This prevents
  -- keyword deactivation/assignment corrections racing automatic publication.
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));

  -- The existing canonical publisher locks owner before fingerprint, and its
  -- fingerprint includes that owner. Hold the same owner lock across the whole
  -- batch, then take all selected fingerprints in a canonical lock-key order.
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));
  select * into observed from public.source_concept_drafts where id = p_job_id;
  if not found then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if observed.status <> 'published' then
    if observed.status <> 'draft_ready' or observed.revision <> p_expected_revision then
      raise exception 'This draft changed. Refresh before publishing.' using errcode = '40001';
    end if;
    if exists (select 1 from unnest(chosen) n where n >= jsonb_array_length(observed.options)) then
      raise exception 'Choose existing saved meme options' using errcode = '22023';
    end if;
    foreach choice in array chosen loop
      opt := observed.options->choice;
      if not (opt ?& array['style','keyword_ids']) then
        raise exception 'Generate automatic styles and keywords before publishing this draft' using errcode = '40001';
      end if;
      perform private.source_validate_caption_metadata(jsonb_build_object('style', opt->'style', 'keyword_ids', opt->'keyword_ids'));
    end loop;
    for lock_key in
      select distinct hashtextextended('caption-published:' || private.caption_result_key(caller,
        observed.options->n->>'image_path', observed.options->n->>'style', array[btrim(observed.options->n->>'caption')]), 0) as key
      from unnest(chosen) n order by key
    loop
      perform pg_advisory_xact_lock(lock_key);
    end loop;
  end if;

  -- Canonical cleanup can retire the caller's old source-linked caption drafts
  -- and then lock those source rows through their publication trigger. Reserve
  -- those dependencies before the target job. NOWAIT converts contention into
  -- a retryable conflict instead of creating a cross-source lock-order cycle.
  -- The owner lock prevents ordinary legacy finish/edit/publish calls from
  -- adding/changing source-linked caption drafts during this preflight.
  perform s.id from public.source_items s
    where s.id = observed.source_item_id or exists (
      select 1 from public.source_meme_jobs old
        join public.caption_drafts d on d.id = old.original_draft_id
      where old.source_item_id = s.id and old.owner_user_id = caller and d.user_id = caller
    ) order by s.id for update of s nowait;
  perform d.id from public.caption_drafts d
    where d.user_id = caller and exists (select 1 from public.source_meme_jobs old
      where old.original_draft_id = d.id and old.owner_user_id = caller)
    order by d.id for update of d nowait;

  -- Legacy Admin writers may edit caption/style/image without advisory locks.
  -- Pin known generation rows against edits and deletion before the draft lock,
  -- using NOWAIT to avoid generation-update/FK lock-order inversions.
  perform g.id from public.ai_generations g
    where g.id = observed.published_generation_id
      or exists (select 1 from private.source_concept_publications r
        where r.draft_id = observed.id and r.generation_id = g.id)
      or (g.user_id = caller and g.content_key in (
        select private.caption_result_key(caller, observed.options->n->>'image_path',
          observed.options->n->>'style', array[btrim(observed.options->n->>'caption')])
        from unnest(chosen) n where n < jsonb_array_length(observed.options)
      ))
    order by g.id for share of g nowait;

  select * into source from public.source_items where id = observed.source_item_id;
  select * into job from public.source_concept_drafts where id = p_job_id for update nowait;
  if job.id is null then raise exception 'Source draft unavailable' using errcode = 'P0002'; end if;
  if job.source_item_id is distinct from observed.source_item_id
    or job.revision is distinct from observed.revision or job.status is distinct from observed.status then
    raise exception 'This draft changed. Refresh before publishing.' using errcode = '40001';
  end if;

  if job.status = 'published' then
    select array_agg(r.choice_index order by r.choice_index),
      array_agg(r.generation_id order by r.choice_index), array_agg(r.published_style order by r.choice_index)
      into recorded_choices, generations, styles
      from private.source_concept_publications r where r.draft_id = job.id;
    if recorded_choices is null then
      -- Existing one-choice publications remain readable/retryable without a
      -- data backfill. Their original receipt is represented by existing fields.
      recorded_choices := array[job.selected_index];
      generations := array[job.published_generation_id];
      styles := array[job.published_style];
    end if;
    -- Stored receipts are authoritative on retries, including old single-choice
    -- publications and keywords later corrected by an Admin. Never recreate them.
    if recorded_choices is distinct from chosen then
      raise exception 'A different set of memes was already published' using errcode = '40001';
    end if;
    if exists (select 1 from unnest(generations) generation where generation is null
      or not exists (select 1 from public.ai_generations g where g.id = generation)) then
      raise exception 'A published meme is no longer available' using errcode = 'P0002';
    end if;
    return generations;
  end if;

  if job.status <> 'draft_ready' or job.revision <> p_expected_revision
    or job.source_hash <> source.content_hash or not private.source_is_eligible(source) then
    raise exception 'This source draft changed, expired or is unavailable' using errcode = '40001';
  end if;
  if exists (select 1 from unnest(chosen) n where n >= jsonb_array_length(job.options)) then
    raise exception 'Choose existing saved meme options' using errcode = '22023';
  end if;

  -- Lock and validate EVERY selected image before creating any publication.
  perform o.id from storage.objects o where o.id::text in (
    select job.options->n->>'image_id' from unnest(chosen) n
  ) order by o.id for share of o nowait;
  foreach choice in array chosen loop
    opt := job.options->choice;
    if not exists (select 1 from storage.objects o
      where o.id = (opt->>'image_id')::uuid and o.bucket_id = 'caption-images'
        and o.name = opt->>'image_path' and o.updated_at = (opt->>'image_updated_at')::timestamptz
        and o.archived_at is null and not coalesce(o.is_delete_marker, false))
      or not private.can_use_caption_image(opt->>'image_path') then
      raise exception 'A selected image changed or is unavailable' using errcode = '40001';
    end if;
  end loop;

  prompt := left('Create a topical meme from this source.' || E'\nTitle: ' || (job.source_snapshot->>'title')
    || E'\nSource: ' || (job.source_snapshot->>'url') || E'\nFacts: ' || (job.source_snapshot->>'body'), 3000);
  generations := array[]::uuid[];
  foreach choice in array chosen loop
    opt := job.options->choice;
    select result.generation_id, result.created into published, was_created
      from private.source_create_image_generation(opt->>'caption', left(job.source_snapshot->>'title', 500),
        opt->>'style', job.model, prompt, opt->>'image_path') result;
    if published is null then raise exception 'The meme publication could not be verified' using errcode = 'P0002'; end if;
    -- The helper reports only its own successful INSERT RETURNING as new.
    -- Any deduplicated result retains every Admin correction, including zero tags.
    if was_created then
      insert into public.meme_keyword_assignments(generation_id, keyword_id, source, assigned_by, updated_at)
        select published, (value #>> '{}')::uuid, 'ai', caller, now()
          from jsonb_array_elements(opt->'keyword_ids')
        on conflict(generation_id, keyword_id) do nothing;
    end if;
    insert into public.prompt_chain_published_media(chain_id, chain_name, chain_revision, generation_id, created_by)
      values(job.chain_id, job.chain_snapshot->>'name', job.chain_revision, published, caller)
      on conflict(chain_id, generation_id) do nothing;
    insert into private.source_concept_publications(draft_id, choice_index, generation_id, published_style, published_by)
      values(job.id, choice, published, opt->>'style', caller);
    generations := array_append(generations, published);
  end loop;
  update public.source_concept_drafts set status = 'published', published_generation_id = generations[1], published_by = caller,
    selected_index = chosen[1], published_style = (job.options->chosen[1])->>'style', lease_expires_at = null, error = null,
    revision = revision + 1, updated_at = now() where id = job.id;
  return generations;
exception when lock_not_available or deadlock_detected then
  raise exception 'Publication is busy. Refresh and retry the same selection.' using errcode = '40001';
end; $$;

create function public.admin_publish_source_concept_choices_auto(p_job_id uuid, p_expected_revision integer,
  p_choice_indices integer[])
returns uuid[] language sql security invoker set search_path = '' as $$
  select private.admin_publish_source_concept_choices_auto(p_job_id, p_expected_revision, p_choice_indices);
$$;


create function public.admin_publish_source_concept_choices(p_job_id uuid, p_expected_revision integer,
  p_choice_indices integer[], p_style text default 'dry')
returns uuid[] language sql security invoker set search_path = '' as $$
  select private.admin_publish_source_concept_choices(p_job_id, p_expected_revision, p_choice_indices, p_style);
$$;

-- Keep the original single-choice API; the exact same batch transaction now
-- handles its one-element request and returns its first/only generation UUID.
create or replace function private.admin_publish_source_concept_draft(p_job_id uuid, p_expected_revision integer,
  p_choice_index integer, p_style text)
returns uuid language sql security definer set search_path = '' as $$
  select (private.admin_publish_source_concept_choices(p_job_id, p_expected_revision, array[p_choice_index], p_style))[1];
$$;

create function private.admin_get_source_concept_publications(p_job_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform private.source_require_admin();
  if p_job_ids is null or cardinality(p_job_ids) > 20
    or (cardinality(p_job_ids) > 0 and (array_ndims(p_job_ids) is distinct from 1 or array_lower(p_job_ids,1) is distinct from 1))
    or exists (select 1 from unnest(p_job_ids) id where id is null)
    or (select count(distinct id) from unnest(p_job_ids) id) <> cardinality(p_job_ids) then
    raise exception 'Choose up to twenty different source drafts' using errcode = '22023';
  end if;
  with publications as (
    select r.draft_id, r.choice_index, r.generation_id, r.published_style
      from private.source_concept_publications r join public.source_concept_drafts d on d.id = r.draft_id
      where d.status = 'published' and d.id = any(p_job_ids)
    union all
    select d.id, d.selected_index, d.published_generation_id, d.published_style
      from public.source_concept_drafts d where d.id = any(p_job_ids) and d.status = 'published'
        and not exists (select 1 from private.source_concept_publications r where r.draft_id = d.id)
  ) select jsonb_build_object('publications', coalesce(jsonb_agg(jsonb_build_object(
      'draft_id', draft_id, 'choice_index', choice_index, 'generation_id', generation_id,
      'published_style', published_style) order by draft_id, choice_index), '[]'::jsonb))
    into result from publications;
  return result;
end; $$;

create function public.admin_get_source_concept_publications(p_job_ids uuid[])
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.admin_get_source_concept_publications(p_job_ids);
$$;

revoke all on function private.admin_publish_source_concept_choices_auto(uuid,integer,integer[]),
  public.admin_publish_source_concept_choices_auto(uuid,integer,integer[]),
  private.admin_publish_source_concept_choices(uuid,integer,integer[],text),
  public.admin_publish_source_concept_choices(uuid,integer,integer[],text),
  private.admin_get_source_concept_publications(uuid[]), public.admin_get_source_concept_publications(uuid[])
  from public, anon, service_role;
grant execute on function private.admin_publish_source_concept_choices_auto(uuid,integer,integer[]),
  public.admin_publish_source_concept_choices_auto(uuid,integer,integer[]),
  private.admin_publish_source_concept_choices(uuid,integer,integer[],text),
  public.admin_publish_source_concept_choices(uuid,integer,integer[],text),
  private.admin_get_source_concept_publications(uuid[]), public.admin_get_source_concept_publications(uuid[])
  to authenticated;

commit;
