-- PROPOSED / UNAPPLIED. Target: shared project apbmaxmpvkaltywewlsh.
-- Prepared for review on 2026-12-08. Applying this file requires separate approval.
-- No existing captions are backfilled; existing publication functions stay intact.
-- New app callers classify the selected image-caption pair before invoking these
-- atomic publication wrappers. source='ai' records attribution, not permission.
-- Adds one private per-user rate-limit table and five guarded public RPCs.
begin;

-- Bound paid classification calls across concurrent requests and app instances.
-- This ephemeral counter stores no caption/image content and is never read or
-- written directly by an application role. Account deletion removes its counter.
create table private.meme_keyword_attempts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  window_started_at timestamptz not null,
  attempt_count integer not null check (attempt_count between 1 and 10)
);
alter table private.meme_keyword_attempts enable row level security;
revoke all on table private.meme_keyword_attempts from public, anon, authenticated;

create function private.claim_meme_keyword_attempt()
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  requested_at timestamptz := clock_timestamp();
begin
  if caller is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  -- ON CONFLICT serializes updates to one user's row. A full, unexpired window
  -- performs no update and returns false; no counter can exceed ten attempts.
  insert into private.meme_keyword_attempts as attempts (user_id, window_started_at, attempt_count)
    values (caller, requested_at, 1)
    on conflict (user_id) do update set
      window_started_at = case
        when requested_at >= attempts.window_started_at + interval '60 seconds' then requested_at
        else attempts.window_started_at end,
      attempt_count = case
        when requested_at >= attempts.window_started_at + interval '60 seconds' then 1
        else attempts.attempt_count + 1 end
    where requested_at >= attempts.window_started_at + interval '60 seconds'
      or attempts.attempt_count < 10;
  return found;
end;
$$;
create function public.claim_meme_keyword_attempt()
returns boolean language sql security invoker set search_path = '' as $$
  select private.claim_meme_keyword_attempt();
$$;

-- The model needs definitions, but no audit fields or direct keyword-table grants.
create function private.meme_keyword_catalog_for_generation()
returns table(id uuid, name text, description text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return query
    select k.id, k.name, k.description
    from public.meme_keywords k
    where k.active
    order by k.sort_order, k.id
    limit 500;
end;
$$;
create function public.meme_keyword_catalog_for_generation()
returns table(id uuid, name text, description text)
language sql stable security invoker set search_path = '' as $$
  select * from private.meme_keyword_catalog_for_generation();
$$;

-- Resolve only the owner's chosen caption. A consumed draft is resolved through
-- its private receipt, letting retries return the same ID without reclassification.
create function private.personal_meme_publication_context(p_draft_id uuid, p_choice_index integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  draft public.caption_drafts%rowtype;
  published uuid;
begin
  if caller is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_draft_id is null or p_choice_index is null or p_choice_index not between 0 and 8 then
    raise exception 'Invalid caption selection' using errcode = '22023';
  end if;
  select r.generation_id into published
    from private.caption_publication_receipts r
    where r.draft_id = p_draft_id and r.draft_owner = caller;
  if found then
    if published is null then
      raise exception 'Published caption unavailable' using errcode = 'P0002';
    end if;
    return jsonb_build_object('published_id', published);
  end if;
  select d.* into draft from public.caption_drafts d
    where d.id = p_draft_id and d.user_id = caller;
  if not found then
    raise exception 'Draft unavailable' using errcode = '42501';
  end if;
  if p_choice_index >= cardinality(draft.captions) then
    raise exception 'Invalid caption selection' using errcode = '22023';
  end if;
  if draft.published_generation_id is not null then
    return jsonb_build_object('published_id', draft.published_generation_id);
  end if;
  if not private.can_use_caption_image(draft.image_path) then
    raise exception 'Invalid image owner' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'caption', draft.captions[p_choice_index + 1],
    'image_path', draft.image_path
  );
end;
$$;
create function public.personal_meme_publication_context(p_draft_id uuid, p_choice_index integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.personal_meme_publication_context(p_draft_id, p_choice_index);
$$;

-- Internal validator: no API execution grant. Both publication implementations
-- acquire the shared catalog lock BEFORE any owner, fingerprint, or row locks.
-- This prevents keyword deactivation/deletion from racing publication and follows
-- the same ordering as Admin's existing catalog/assignment mutations.
create function private.validate_generation_keyword_ids(p_keyword_ids uuid[])
returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if p_keyword_ids is null
    or cardinality(p_keyword_ids) > 4
    or coalesce(array_ndims(p_keyword_ids), 1) <> 1
    or coalesce(array_lower(p_keyword_ids, 1), 1) <> 1
    or array_position(p_keyword_ids, null) is not null
    or (select count(distinct requested.id) from unnest(p_keyword_ids) as requested(id)) <> cardinality(p_keyword_ids)
    or (select count(*) from public.meme_keywords k where k.id = any(p_keyword_ids) and k.active) <> cardinality(p_keyword_ids)
  then
    raise exception 'Choose up to four distinct active keywords' using errcode = '22023';
  end if;
end;
$$;

create function private.publish_caption_choice_with_keywords(
  p_draft_id uuid, p_choice_index integer, p_keyword_ids uuid[],
  p_expected_caption text, p_expected_image_path text
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  draft public.caption_drafts%rowtype;
  published uuid;
  existing uuid;
  selected_style text;
  fingerprint text;
begin
  if caller is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_draft_id is null or p_choice_index is null or p_choice_index not between 0 and 8 then
    raise exception 'Invalid caption selection' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || caller::text, 0));

  -- The old publication function owns receipt handling and draft cleanup. Reuse
  -- it on retries without validating obsolete AI labels or touching Admin edits.
  if exists (
    select 1 from private.caption_publication_receipts r
    where r.draft_id = p_draft_id and r.draft_owner = caller
  ) then
    return public.publish_caption_choice(p_draft_id, p_choice_index);
  end if;
  select d.* into draft from public.caption_drafts d
    where d.id = p_draft_id and d.user_id = caller for update;
  if not found then
    raise exception 'Draft unavailable' using errcode = '42501';
  end if;
  if p_choice_index >= cardinality(draft.captions) then
    raise exception 'Invalid caption selection' using errcode = '22023';
  end if;
  if draft.published_generation_id is not null then
    return public.publish_caption_choice(p_draft_id, p_choice_index);
  end if;
  -- Classification happens outside the transaction. Bind its result to the exact
  -- pending image and caption observed before the provider call, so a concurrent
  -- draft edit cannot publish a different pair with stale labels.
  if draft.captions[p_choice_index + 1] is distinct from p_expected_caption
    or draft.image_path is distinct from p_expected_image_path then
    raise exception 'This caption or photo changed. Reload before publishing.' using errcode = '40001';
  end if;
  if not private.can_use_caption_image(draft.image_path) then
    raise exception 'Invalid image owner' using errcode = '42501';
  end if;
  selected_style := case when draft.style = 'mixed'
    then (array['dry', 'wholesome', 'absurd'])[p_choice_index / 3 + 1]
    else draft.style end;
  fingerprint := private.caption_result_key(caller, draft.image_path, selected_style, array[draft.captions[p_choice_index + 1]]);
  perform pg_advisory_xact_lock(hashtextextended('caption-published:' || fingerprint, 0));
  select g.id into existing from public.ai_generations g
    where g.user_id = caller and g.content_key = fingerprint for update;
  if existing is not null then
    -- A reused caption must keep its exact existing labels, including an empty
    -- set after Admin intentionally removed all labels. No upsert or retagging.
    return public.publish_caption_choice(p_draft_id, p_choice_index);
  end if;

  perform private.validate_generation_keyword_ids(p_keyword_ids);
  published := public.publish_caption_choice(p_draft_id, p_choice_index);
  insert into public.meme_keyword_assignments (generation_id, keyword_id, source, assigned_by)
    select published, requested.id, 'ai', caller
    from unnest(p_keyword_ids) as requested(id);
  return published;
end;
$$;
create function public.publish_caption_choice_with_keywords(
  draft_id uuid, choice_index integer, p_keyword_ids uuid[],
  p_expected_caption text, p_expected_image_path text
)
returns uuid language sql security invoker set search_path = '' as $$
  select private.publish_caption_choice_with_keywords(
    draft_id, choice_index, p_keyword_ids, p_expected_caption, p_expected_image_path
  );
$$;

create function private.admin_create_image_generation_with_keywords(
  p_user_id uuid, p_caption text, p_situation text, p_style text,
  p_model text, p_prompt text, p_image_path text, p_keyword_ids uuid[]
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  published uuid;
  existing uuid;
  fingerprint text;
begin
  if caller is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  perform pg_advisory_xact_lock(hashtextextended('caption-publish-owner:' || p_user_id::text, 0));
  fingerprint := private.caption_result_key(p_user_id, p_image_path, p_style, array[btrim(p_caption)]);
  perform pg_advisory_xact_lock(hashtextextended('caption-published:' || fingerprint, 0));
  select g.id into existing from public.ai_generations g
    where g.user_id = p_user_id and g.content_key = fingerprint for update;
  if existing is not null then
    -- Always call the original function to preserve its complete payload/image
    -- validation and draft retirement, but never alter an existing meme's tags.
    return public.admin_create_image_generation(
      p_user_id, p_caption, p_situation, p_style, p_model, p_prompt, p_image_path
    );
  end if;
  perform private.validate_generation_keyword_ids(p_keyword_ids);
  published := public.admin_create_image_generation(
    p_user_id, p_caption, p_situation, p_style, p_model, p_prompt, p_image_path
  );
  insert into public.meme_keyword_assignments (generation_id, keyword_id, source, assigned_by)
    select published, requested.id, 'ai', caller
    from unnest(p_keyword_ids) as requested(id);
  return published;
end;
$$;
create function public.admin_create_image_generation_with_keywords(
  p_user_id uuid, p_caption text, p_situation text, p_style text,
  p_model text, p_prompt text, p_image_path text, p_keyword_ids uuid[]
)
returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_create_image_generation_with_keywords(
    p_user_id, p_caption, p_situation, p_style, p_model, p_prompt, p_image_path, p_keyword_ids
  );
$$;

-- Existing authenticated USAGE on private is retained. All new functions first
-- lose default PUBLIC rights. Only the five API pairs receive authenticated
-- EXECUTE; the shared validator remains owner-only. No existing table/schema
-- grants change; the new counter table has no application-role grants.
revoke all on function private.claim_meme_keyword_attempt() from public, anon, authenticated;
revoke all on function public.claim_meme_keyword_attempt() from public, anon, authenticated;
revoke all on function private.meme_keyword_catalog_for_generation() from public, anon, authenticated;
revoke all on function public.meme_keyword_catalog_for_generation() from public, anon, authenticated;
revoke all on function private.personal_meme_publication_context(uuid, integer) from public, anon, authenticated;
revoke all on function public.personal_meme_publication_context(uuid, integer) from public, anon, authenticated;
revoke all on function private.validate_generation_keyword_ids(uuid[]) from public, anon, authenticated;
revoke all on function private.publish_caption_choice_with_keywords(uuid, integer, uuid[], text, text) from public, anon, authenticated;
revoke all on function public.publish_caption_choice_with_keywords(uuid, integer, uuid[], text, text) from public, anon, authenticated;
revoke all on function private.admin_create_image_generation_with_keywords(uuid, text, text, text, text, text, text, uuid[]) from public, anon, authenticated;
revoke all on function public.admin_create_image_generation_with_keywords(uuid, text, text, text, text, text, text, uuid[]) from public, anon, authenticated;

grant execute on function private.claim_meme_keyword_attempt() to authenticated;
grant execute on function public.claim_meme_keyword_attempt() to authenticated;
grant execute on function private.meme_keyword_catalog_for_generation() to authenticated;
grant execute on function public.meme_keyword_catalog_for_generation() to authenticated;
grant execute on function private.personal_meme_publication_context(uuid, integer) to authenticated;
grant execute on function public.personal_meme_publication_context(uuid, integer) to authenticated;
grant execute on function private.publish_caption_choice_with_keywords(uuid, integer, uuid[], text, text) to authenticated;
grant execute on function public.publish_caption_choice_with_keywords(uuid, integer, uuid[], text, text) to authenticated;
grant execute on function private.admin_create_image_generation_with_keywords(uuid, text, text, text, text, text, text, uuid[]) to authenticated;
grant execute on function public.admin_create_image_generation_with_keywords(uuid, text, text, text, text, text, text, uuid[]) to authenticated;

commit;
