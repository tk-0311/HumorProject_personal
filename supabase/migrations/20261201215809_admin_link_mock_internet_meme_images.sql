begin;

-- This one-shot import is locked to the exact seeded IDs and source URLs.
create function public.admin_link_mock_internet_meme_images()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  caller uuid := auth.uid();
  mappings jsonb := '[
    {"id":"b2f16ba9-e767-448d-aa0d-279e4bd78f8e","source_path":"https://i.imgflip.com/2fm6x.jpg","file_name":"67eb6e0c9b7d4785d364d4a3f4713de7980750fa2b6ba227cc75e7dffb6fd39e.jpg"},
    {"id":"64422b6b-4d25-4c6a-a8c7-0086651cc31e","source_path":"https://i.imgflip.com/26am.jpg","file_name":"6ff4588989f3c453223f905135e81fd9ccb19eb69d62478e47f388c464a9164a.jpg"},
    {"id":"dceece69-4cde-4a25-ab0e-1e21787a2c47","source_path":"https://i.imgflip.com/gtj5t.jpg","file_name":"08003cfa822e606679ee2ff120db94244900eb13d466e759aedd86000ce0b316.jpg"},
    {"id":"367b9535-a04b-4e77-ac0a-73dbad329953","source_path":"https://i.imgflip.com/345v97.jpg","file_name":"715798139c5deb743ab3e3a24f477e4c97fd5184ea43648a3d1fffb7b193ce07.jpg"},
    {"id":"7d6eee39-1191-4cef-af98-2bc4f1b0e5b7","source_path":"https://i.imgflip.com/46e43q.png","file_name":"b1bb9ad7c5fe8b45f9587a07a4ac0ca35026002f1e22eab1722a490b0924afe0.png"},
    {"id":"818659ea-d089-4b5f-af1b-f2920f7cfb64","source_path":"https://i.imgflip.com/39t1o.jpg","file_name":"6a86bde07c1e891ba74a0c208892b0d92271e9744151681d39fc24a0efdeb913.jpg"},
    {"id":"c69cfc57-27bc-4aa4-a0af-81302643df76","source_path":"https://i.imgflip.com/1ur9b0.jpg","file_name":"4b498053b2748b2b6e5cce79d84b5c0ed060ad4edcc90c62ba08f3cb8eb13796.jpg"},
    {"id":"5b88726a-3b81-4417-a00b-fb2eefdd1d6b","source_path":"https://i.imgflip.com/1jwhww.jpg","file_name":"a6c69ad43f409fd250db1072edf8d2e51f7c9b1290f286da9fa4f6654000a8c2.jpg"},
    {"id":"244c3143-0af4-4995-a0b1-e20b81973730","source_path":"https://i.imgflip.com/28j0te.jpg","file_name":"788b16c12e386da7a892bcc22026bfa99d8c1ca3727b0c26897f3f4e54323384.jpg"},
    {"id":"2bd3c2b8-423c-4718-aabe-dca03cdee903","source_path":"https://i.imgflip.com/1bij.jpg","file_name":"6004a3ecea712898d010f8c773be5bd74452d77e66f3da3697b69cc4cac82a05.jpg"},
    {"id":"2ae070f5-2a53-497e-a25f-346e39b5f4d2","source_path":"https://i.imgflip.com/26jxvz.jpg","file_name":"3af337f3ec5d4e5bcc69df4e038922a5c158bf40f4ced615d67360db423aa653.jpg"},
    {"id":"323551b2-4446-4f65-a542-f777391ae6bc","source_path":"https://i.imgflip.com/28j0te.jpg","file_name":"788b16c12e386da7a892bcc22026bfa99d8c1ca3727b0c26897f3f4e54323384.jpg"},
    {"id":"b24c5ae6-ccce-4dcf-a0f6-d9eee809ca37","source_path":"https://i.imgflip.com/2fm6x.jpg","file_name":"67eb6e0c9b7d4785d364d4a3f4713de7980750fa2b6ba227cc75e7dffb6fd39e.jpg"},
    {"id":"c984bad8-c70f-44ca-aaf5-c4cbc56cf1f1","source_path":"https://i.imgflip.com/wxica.jpg","file_name":"35b6aab01999cd2249178d006cb31a7b2aca278c7e3dc3c424851f8e4e9b9f8b.jpg"},
    {"id":"4b3d27c2-0ff1-4613-a423-b85f2264d79c","source_path":"https://i.imgflip.com/28j0te.jpg","file_name":"788b16c12e386da7a892bcc22026bfa99d8c1ca3727b0c26897f3f4e54323384.jpg"},
    {"id":"36a69f93-fbce-485d-ad0e-1a10d88c0381","source_path":"https://i.imgflip.com/30b1gx.jpg","file_name":"09dd77b5bc0a2d3ac717bb3b309bdbd5ad584e19be2843b0dc714a1e387d7926.jpg"},
    {"id":"6efd0694-96e9-4ac9-a624-a267444e4754","source_path":"https://i.imgflip.com/23ls.jpg","file_name":"e49921d81a803159d4720ab9f94a6d025890395bdd9e348bf48e4592599957c4.jpg"},
    {"id":"5036ebff-c4e9-47b7-a0cb-d2fd50a42103","source_path":"https://i.imgflip.com/39t1o.jpg","file_name":"6a86bde07c1e891ba74a0c208892b0d92271e9744151681d39fc24a0efdeb913.jpg"},
    {"id":"134236aa-cb55-4ce9-a217-0479a68a88e4","source_path":"https://i.imgflip.com/1g8my4.jpg","file_name":"08687760b78d7ae87731865c631ddf414c6a0b0fe349e54947290ecc7fd19e07.jpg"},
    {"id":"c78540b4-826f-4b67-a462-b2a3ecc4e65a","source_path":"https://i.imgflip.com/26am.jpg","file_name":"6ff4588989f3c453223f905135e81fd9ccb19eb69d62478e47f388c464a9164a.jpg"},
    {"id":"24ef0f58-2711-4aac-a87a-c4e67b50bd6f","source_path":"https://i.imgflip.com/39t1o.jpg","file_name":"6a86bde07c1e891ba74a0c208892b0d92271e9744151681d39fc24a0efdeb913.jpg"},
    {"id":"34d3f3f0-7b59-4112-afca-8afb267fc468","source_path":"https://i.imgflip.com/1h7in3.jpg","file_name":"c6b0bcbe4e6476bb87ad2cf0ab42e4786abc42e7809f5edb466b4edd7db689bd.jpg"},
    {"id":"c77a3d9a-311d-4c45-ab0e-a26b14a1e730","source_path":"https://i.imgflip.com/1jwhww.jpg","file_name":"a6c69ad43f409fd250db1072edf8d2e51f7c9b1290f286da9fa4f6654000a8c2.jpg"},
    {"id":"7d36dc7c-cdd8-4b1a-acdb-48e11887d1e6","source_path":"https://i.imgflip.com/39t1o.jpg","file_name":"6a86bde07c1e891ba74a0c208892b0d92271e9744151681d39fc24a0efdeb913.jpg"}
  ]'::jsonb;
  mapping_count integer;
  distinct_generation_count integer;
  distinct_file_count integer;
  valid_object_count integer;
  valid_row_count integer;
  updated_count integer;
begin
  if caller is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  select count(*), count(distinct mapping.id), count(distinct mapping.file_name)
    into mapping_count, distinct_generation_count, distinct_file_count
  from jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text);
  if mapping_count <> 24 or distinct_generation_count <> 24 or distinct_file_count <> 16 then
    raise exception 'Mock image mapping is invalid' using errcode = '22023';
  end if;

  perform stored.id
  from storage.objects as stored
  join (
    select distinct mapping.file_name
    from jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text)
  ) as image_file
    on stored.bucket_id = 'caption-images'
   and stored.name = caller::text || '/' || image_file.file_name
  order by stored.id
  for share of stored;

  select count(*)
    into valid_object_count
  from (
    select distinct mapping.file_name
    from jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text)
  ) as image_file
  join storage.objects as stored
    on stored.bucket_id = 'caption-images'
   and stored.name = caller::text || '/' || image_file.file_name
  where stored.archived_at is null
    and not coalesce(stored.is_delete_marker, false)
    and stored.metadata->>'mimetype' = case
      when image_file.file_name like '%.png' then 'image/png'
      else 'image/jpeg'
    end
    and case
      when coalesce(stored.metadata->>'size', '') ~ '^[0-9]+$'
        then (stored.metadata->>'size')::bigint between 1 and 3145728
      else false
    end;
  if valid_object_count <> 16 then
    raise exception 'All 16 mock image files must exist in the caller''s caption-images folder' using errcode = '22023';
  end if;

  perform generation.id
  from public.ai_generations as generation
  join jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text)
    on generation.id = mapping.id
  where generation.model = 'mock-internet-memes-v1'
  order by generation.id
  for update of generation;

  select count(*)
    into valid_row_count
  from jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text)
  join public.ai_generations as generation
    on generation.id = mapping.id
   and generation.model = 'mock-internet-memes-v1'
  where generation.image_path = mapping.source_path
     or generation.image_path = caller::text || '/' || mapping.file_name;
  if valid_row_count <> 24 then
    raise exception 'Mock caption rows changed; no image paths were updated' using errcode = '40001';
  end if;

  -- The existing image_path trigger recalculates the derived content key.
  update public.ai_generations as generation
  set image_path = caller::text || '/' || mapping.file_name
  from jsonb_to_recordset(mappings) as mapping(id uuid, source_path text, file_name text)
  where generation.id = mapping.id
    and generation.model = 'mock-internet-memes-v1'
    and generation.image_path = mapping.source_path;
  get diagnostics updated_count = row_count;
  return updated_count;
end;
$function$;

revoke all on function public.admin_link_mock_internet_meme_images() from public, anon;
grant execute on function public.admin_link_mock_internet_meme_images() to authenticated;

comment on function public.admin_link_mock_internet_meme_images() is
  'One-shot, admin-only relink of the exact 24 mock-internet-memes-v1 rows to their uploaded caption-images objects.';

commit;
