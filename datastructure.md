# Supabase data structure — HumorProject Personal

This app uses shared Supabase project `apbmaxmpvkaltywewlsh`. Read this file before changing database-dependent code. [Workspace index](../datastructure.md) · [HP Admin Panel](../HP_admin_panel/datastructure.md) · [Prompt Studio](../prompt_chain/datastructure.md).

## Permission and maintenance contract

- Database inspection is read-only unless the user explicitly authorizes a write for the target project/environment and scope. A request to document, debug, or edit application code does not authorize database changes.
- Approval is required before executing schema changes, migrations, data inserts/updates/deletes, seeds, backfills, resets, role/grant/RLS changes, Auth mutations, Storage mutations, or database tests that create/change records even if they later roll back. Do not use app routes or write-capable RPCs to bypass this requirement.
- Proposed SQL and migration files may be prepared for review without executing them. Do not apply historical SQL merely because it exists in this repository.
- After every authorized agent-driven database change, update this document in the same task. Update affected columns, types, defaults/nullability, keys/delete actions, constraints/indexes, policies/grants, RPCs, triggers, buckets, JSON shapes, and app usage. Record data-only changes in the change log even when the structure is unchanged.
- This project is shared by three apps. Keep the shared schema snapshot below identical in all three app `datastructure.md` files, and update affected app-specific notes and the workspace index. If another checkout is unavailable, report exactly which document still needs updating; do not claim cross-app synchronization.
- Verify the result using read-only metadata, record the verification date/environment and migration or change reference, and distinguish proposed/unapplied changes from verified live state. If live access is unavailable, label the documentation as source-derived and unverified.
- Keep credentials, encrypted credential values, real user records, and signed media URLs out of these files. Normal end-user app activity does not require a documentation edit for each row; this contract applies to agent-performed database changes and changes to the data contract.

## This app's data usage

This is the community app and public caption feed. Its caption surface is `humor_project`. It shares all accounts, published captions, and stored images with Admin and Studio.

| Area | Data and operations |
| --- | --- |
| Signup/profile | Supabase Auth, `profiles`, `is_signup_email_allowed`, `get_my_profile_details`, and `profile-photos` Storage. Private profile details must be read through their protected contract rather than a public projection. |
| Feed/favorites | Public projections of `ai_generations`, `caption_scores`, `ranked_caption_feed`, `caption_vote_counts`, and the signed-in user's `caption_votes`. Feeds append twelve-item batches through the read-only contract below. The 24 seeded community memes use the saved model label `batch meme` after the approved 2026-12-13 rename; original private prompt-batch provenance is retained. |
| Votes | Composite key `(user_id, generation_id)`; `value = 1` or `-1`. Never write a derived aggregate count. |
| Shared Community Insights | The installed reader is Admin-only. Personal has no Insights UI/caller or new cross-community vote access; its existing public feed, voting, comments and reporting contracts remain unchanged. |
| Columbia Now | The homepage shows up to four recent published news/event memes. `/meme?source=campus`, `news`, and `events` filter through `personal_campus_caption_feed`; `published_campus_sources` adds linked official titles to feed, detail and favorites cards. The app falls back to the installed event-only reader during reader outages or rollout. |
| Discussion | `caption_comments`, `caption_comment_likes`, and `caption_comment_like_counts`; newest-first batches of ten using the `(created_at, id)` cursor described below. |
| Content reports | Installed `submit_content_report`; signed-in meme/comment reports return only the caller's receipt. Reporter identity, evidence snapshots and Admin review notes stay in protected private storage. |
| Generate/publish | `claim_caption_attempt`, [Humor Project captions revision 2](#humor-project-captions-revision-2) through the signed Prompt Studio API, `save_caption_draft`, and owner-only `publish_caption_choice`. New Studio caption executions can save optional usage and estimated costs in [protected history](#prompt-studio-cost-history--applied-and-verified-2026-12-13). |
| Images | `caption-images`, `get_saved_image`/`list_saved_images`, shared byte-based upload duplicate prevention, and the proposed `caption_image_descriptions` hash cache. Shared references protect images used elsewhere. |
| Meme sharing | Share links open the existing public `/captions/[id]` page. The client renders the PNG locally using the card's published caption and raster bytes from `/api/caption-images/[id]?export=1`, resolved through the same published caption lookup and caller permissions as ordinary images. |
| Shared keywords | Admin-only catalog and published-pair assignments; this app reads them through live read-only RPCs, never through direct keyword-table access. `personal_keyword_caption_feed` returns `{id: string}[]`; extract IDs before fetching captions. |
| Models/telemetry | Personal reads the existing `ai_models` projection and `ai_model_defaults`, alongside `record_app_telemetry_v3`. Studio manages the shared model and provider catalog through its superadmin contract. |

Source entry points: [caption actions](app/captions/actions.ts), [feed](app/components/CaptionFeed.tsx), [generation/publication](app/new/actions.ts), [profile actions](app/profile/actions.ts), [signup checks](lib/auth/signup-policy.ts), [model types](lib/ai/model-types.ts), [saved images](lib/storage/saved-images.ts), [base database SQL](database), and [migrations](supabase/migrations).

The **2026-12-13** shared catalog migration added provider links to existing models. Personal continues to read model fields and defaults through its existing query. Read-only verification confirmed the original model fields and default rows were preserved. [Model catalog reader](lib/ai/models.ts) · [Installed migration](supabase/migrations/20261213215311_studio_model_provider_crud.sql)

The SQL under `database/` and older migrations includes historical draft-publication behavior. The live schema below includes later Studio migrations that consume published drafts and retain private receipts; do not infer current behavior from the oldest script alone.

## Columbia Now — application usage and deployment status

The homepage reads recent candidates from both News and Events and showcases up to four attributed memes. It keeps newer UTC posted dates first and mixes source kinds within a day when both are available. All memes is the regular feed and can also show featured posts. `See all` opens `/meme?source=campus`. `source=news` and `source=events` narrow the cohort before loading each page. Ordinary feed, direct-caption and favorite cards link the title under the joke and label it News or Event. The earlier event reader provides attribution if the campus metadata reader is unavailable.

The approved production migration and public reads were verified on **2026-12-13**. The local app passed its production build, 145 tests, synthetic server-rendered checks, and anonymous read-only requests from the built app to the production-backed homepage and all three campus views. The frontend deployment remains pending. [Homepage](app/page.tsx) · [Public source loader](lib/published-campus-sources.ts) · [Installed migration](supabase/migrations/20261213195851_published_campus_memes.sql)

## Appending meme feed batches — application source

Prepared on **2026-12-09**: the home and meme feeds read twelve ordinary cards for the initial list, then append further batches through `getMoreCaptionFeed`. A shared query loader returns `{items, hasMore, nextOffset, canVote}` with at most twelve enriched image-caption pairs and an internal lookahead row. The server validates filters and offsets, rechecks active keyword selections, and derives vote access from the caller's authenticated session. It preserves existing topic/style/date filters and keyword OR matching. `nextOffset` advances by source rows consumed, including keyword IDs whose captions disappear between reads.

The client retains previously loaded cards and their reaction/modal state, removes duplicate caption IDs, restores the reading position after appending, and restarts the collection when filters or refreshed initial results change. Errors retain existing cards and the continuation offset for Retry. The legacy ranked RPC retains its existing database result limit; home and meme browsing use the regular filtered feed. No database function, grant, policy, migration, or stored record was changed. Verification uses mocked reads and browser actions.

The feed mixes cards within their displayed UTC date. All memes varies styles and templates. The combined Columbia Now view also alternates News and Events and spaces repeated source stories. The dedicated source views keep their source filter. Initial loads and later batches share a publication cutoff so newly posted memes appear on refresh. For days with up to 90 matching memes, the app mixes the day before slicing it into pages, using the existing filtered readers and chronological offsets. Busier days mix within each batch. This is app-side ordering.

The default All memes grid starts with up to four positive-scoring posts published in the current UTC calendar month, followed by its first batch of chronological cards. The app reads net votes from `caption_scores` in batches of up to 100 IDs. Higher scores come first, with newer days and within-day variety deciding ties. The remaining feed excludes the displayed leaders before each chronological read, including day mixing and Load more. The initial page keeps the same leader IDs through pagination, and a refresh can pick new leaders. Explicit topic, style, date and source filters use the ordinary filtered feed.

## Comment popup pagination — application source

Prepared on **2026-12-09**: clicking a meme opens its comments in a centered, bounded popup. `getCaptionComments(generationId, before)` reads the existing tables with the caller's session and returns `{comments, hasMore, nextCursor}`. `comments` contains at most ten items; `before`/`nextCursor` is null or `{createdAt, id}`. Pages sort by `created_at DESC, id DESC`; the cursor preserves the original timestamp, including PostgreSQL microseconds. The query uses one internal lookahead row to determine whether another page exists and enriches only the ten returned comments with heart counts and the caller's own heart state.

The client appends older pages in its independent comments scroll area, deduplicates by comment ID, and keeps the pagination cursor independent of locally posted comments. Loading failures retain existing comments and require an explicit retry. Comment creation, heart mutations, and authenticated access retain their existing contracts. This is an application-code change with mocked verification; no migration, live database mutation, or fixture-writing database test was executed. The historical shared database snapshot below is not re-audited by this work.

## Shared image descriptions and daily fill — database applied, apps prepared

Updated **2026-12-11** for shared production project **`apbmaxmpvkaltywewlsh`** after the user requested persistent descriptions in Personal/Admin and approved a daily **3:00 AM America/New_York** run of up to **100 images**. The user then explicitly approved applying this cache/daily-job migration to that production project. The initial approval covered database setup only; a later explicit user request authorized the one-time description fill documented below. No Auth/role, Storage-content or publication change was included. [Migration `20261211202734_shared_image_descriptions_and_daily_jobs`](../HumorProject_personal/supabase/migrations/20261211202734_shared_image_descriptions_and_daily_jobs.sql) was **applied and verified read-only** as recorded migration **`20261211202734_shared_image_descriptions_and_daily_jobs`**, superseding the earlier future-use-only `20261208120042` proposal. The older unapplied proposal is archived outside the pending migration directory; the approved source was initially prepared under timestamp `20261211201312` and renamed to match live history. It supports either a fresh cache installation or upgrade from that older prepared schema. Do not apply unrelated pending migrations.

Read-only verification on 2026-12-11 first confirmed the cache objects were absent, then verified the approved migration record, all five RLS-enabled tables, columns/defaults/nullability, keys/delete actions/checks, seven indexes (five primary-key plus two additional), two read policies, all nine function signatures/security/search paths and execution grants. Authenticated clients have SELECT only on the public cache tables and narrowly granted function execution; anonymous/service-role access is revoked. All five tables had zero rows after setup, including the private signing-key configuration. `extensions.hmac(bytea,bytea,text)`, required Storage metadata columns and authenticated private-schema usage were verified before application. Gemini `gemini-3.1-flash-lite` is registered in the shared catalog; credential readiness was not tested. A read-only test-only HMAC vector agreed between the application and PostgreSQL. The marked shared snapshot retains its historical baseline and now records this verified cache increment; unrelated live objects were not re-audited in full. The only agent-driven database write was the approved schema migration; no description rows, jobs, counters, signing key, Auth changes, Storage-content changes or live AI requests were created.

Personal, Admin and Studio hash actual image bytes, reuse a current accessible cached description, and pass it instead of image bytes so caption writing skips repeated visual analysis. Misses save the server-generated description for later runs. Legacy filenames and same-path replacements are supported through exact Storage object ID/update-time mappings. Source article/event facts stay separate from reusable image descriptions. Non-owner Personal/Studio misses create or reuse an owned image copy before persistence; cache hits keep the original selection and perform no cache write.

The verified cache contract adds five RLS-protected tables: public `caption_image_descriptions` (immutable SHA-256-keyed text), public `caption_image_description_sources` (current Storage object UUID/version → hash), and private `image_description_cache_config`, `image_description_daily_limits`, and `image_description_jobs`. Two declared indexes cover hash lookups and job-owner references. Authenticated users receive only RLS-filtered SELECT on the public tables and narrowly granted execution on nine functions (four public invoker/private guarded definer pairs plus one read-only invoker lookup). No direct client table writes or private-table access is granted; `PUBLIC`, anonymous and service-role access to this new contract are revoked. Storage deletion cascades mappings/jobs; historical description rows remain. Full columns/types/defaults, FKs/delete actions, constraints/indexes, grants/RLS, RPC signatures and operational limits are in the [cache contract](../HP_admin_panel/docs/image-description-cache.md).

Cache saves require an HMAC over the exact JSON payload binding hash, path, full update timestamp and description. Each app derives a separate cache key from its existing server-only `AI_MODEL_ENCRYPTION_KEY`; the database stores only that purpose-derived key in the private configuration table. First Admin generation/source-generation/daily-worker use initializes it through an Admin-only first-write-wins RPC. Normal readers cannot configure it, retrieve it, or directly seed arbitrary shared descriptions. The full model encryption key is never sent to the database. Key mismatch fails closed; rotation is a separate explicitly authorized change. Browser-submitted description text is not persisted by Admin publishing.

The prepared daily [schedule and runner](../HP_admin_panel/docs/image-description-schedule.md) use an existing Admin account's password-authenticated user JWT and a publishable key, with no service-role key or repeated Google login. Each Admin job request claims one missing current PNG/JPEG/WebP image (1 byte–3 MiB), rechecks/downloads/hashes it, calls Studio's signed Admin-only `/api/v1/image-description` using fixed `gemini-3.1-flash-lite` on a miss, then verifies and saves its result. A serialized database counter caps all workers at 100 claims per New York date; cache hits/failures/timeouts also spend a claim. Jobs use 90-second owner/token leases and exact image-version checks. A failed/expired version is retried on a later New York date, not repeatedly the same day. External calls cannot guarantee exactly-once provider billing. The job creates descriptions only; no captions or publications are produced.

Verification covers mocked cache/attestation/replacement/worker/scheduler behavior, application builds, source review and offline PostgreSQL/PL/pgSQL parsing. Read-only metadata proves the installed schema/grants; mocked checks and parsing do not prove live RLS/concurrency/provider behavior. The database setup is complete. Remaining activation requires app deployment (Studio before callers), an initial authorized Admin cache configuration, and the Admin repository's five Actions secrets/default-branch workflow. No remote workflow has been enabled. The later authorized one-time local fill is documented below.

## Shared Admin keyword storage — applied; Personal browse migration proposed, not applied

On 2026-11-17, the user explicitly approved applying the prepared [Admin keyword setup](../HP_admin_panel/database/meme-keywords.sql) to shared project `apbmaxmpvkaltywewlsh`. Migration `20261118015223_admin_meme_keywords` added `meme_keywords`, generation-owned `meme_keyword_assignments`, ten admin functions, access controls/indexes, and eight catalog seeds. Post-apply metadata and seed state were verified read-only and are included in the shared snapshot below. No existing pairs were backfilled; assignments were empty after activation.

The catalog and pair editor remain Admin-only. Personal's source now loads the active catalog and implements multi-keyword OR browsing while preserving the existing text topics as a separate filter group. The approved read-only RPC migration is prepared but unapplied; the live app therefore cannot yet use keyword browsing. No keyword table access, generation contract, draft format, or humor styles changed.

### Proposed Personal browse contract — not live

The user approved a narrowly scoped read-only integration for project `apbmaxmpvkaltywewlsh`, with the search RPC returning matching published caption IDs. The source-derived proposal is [migration `20261201151521_personal_keyword_browse`](supabase/migrations/20261201151521_personal_keyword_browse.sql):

- `personal_list_meme_keywords()` returns active `id`, `name`, and `sort_order` values, ordered as Admin defines them.
- `personal_keyword_caption_feed(uuid[], text, text, timestamptz, timestamptz, integer, integer)` returns matching published caption IDs only. Any selected active keyword matches (OR); the selected legacy text topic is an independent OR match. Style, date, and pagination filters remain supported.
- Both proposed functions are `STABLE SECURITY DEFINER` with an empty `search_path`, revoke execution from `PUBLIC`, and grant execution to `anon` and `authenticated`. Personal fetches the existing public caption projection separately through its existing `ai_generations` read access. No table grants, policies, or assignment rows are changed.

Source and migration were reviewed on **2026-12-01**; no live schema verification was possible because authenticated Supabase CLI/Dashboard access was unavailable. The migration remains unapplied, so the shared live schema snapshot below remains verified only through **2026-11-17**. No database changes were executed in this task.

### Proposed mock template relink — not live

The user approved preparing (not applying) [migration `20261201215809_admin_link_mock_internet_meme_images`](supabase/migrations/20261201215809_admin_link_mock_internet_meme_images.sql) for production project `apbmaxmpvkaltywewlsh`. It adds `public.admin_link_mock_internet_meme_images()`, an admin-only `SECURITY DEFINER` RPC with an empty `search_path`, explicit `PUBLIC`/`anon` revocation, and an `authenticated` grant. The function checks `auth.uid()` and `public.is_admin()`, derives the Storage folder from the caller JWT, validates the 16 stored image objects, and maps only the 24 exact seeded generation IDs and original URLs. It updates only matching `ai_generations.image_path` values; the existing trigger recalculates the derived `content_key`. Repeated calls are safe and update only rows still carrying their expected external URL.

The Admin source also adds a CSRF-protected endpoint to invoke the RPC with the signed-in user's JWT. Neither the migration nor endpoint is deployed, and no schema or row update was performed. The live snapshot remains verified only through **2026-11-17**; the 24 mock rows remain pointed at their original external URLs until this proposal is explicitly applied and invoked.

## Keyword browse read-only verification — 2026-12-08

This supersedes the earlier notes describing Personal browsing as unapplied. Read-only inspection of production project `apbmaxmpvkaltywewlsh` confirmed live `personal_list_meme_keywords()` and `personal_keyword_caption_feed(uuid[], text, text, timestamptz, timestamptz, integer, integer)` definitions matching the prepared `20261201151521_personal_keyword_browse.sql` contract. Both are STABLE SECURITY DEFINER functions with an empty search path and execution grants for `anon` and `authenticated`. The search returns `TABLE(id uuid)`, serialized as `{id: string}[]`, rather than a UUID array. The prepared migration is absent from migration history, so its application date and change provenance remain unverified.

Personal's app code now extracts the row IDs before its existing public caption fetch. A read-only public-client check loaded eight active keywords and retrieved all six matching captions for one assigned keyword. No database changes were authorized or executed in this task. The historical shared snapshot below was not re-audited in full and retains its original verification date.

## Automatic keywords on publication — prepared, not live

Prepared **2026-12-08** for shared production project `apbmaxmpvkaltywewlsh` in response to the user's request to implement automatic tagging in Personal and Admin. [Migration `20261208111930_automatic_meme_keywords`](supabase/migrations/20261208111930_automatic_meme_keywords.sql) is **unapplied**; the task authorizes app-code implementation, not database execution. No data backfill, database mutations, or fixture-writing database tests were performed.

- Personal's server action reads `personal_meme_publication_context(p_draft_id, p_choice_index)`, an owner-only context/receipt RPC. Previously published drafts return the existing generation ID immediately; pending drafts return only the selected caption and saved image path.
- It downloads the saved image with the user's JWT, validates the image bytes, and calls Prompt Studio's signed `/api/v1/meme-keywords` endpoint. The existing caption/draft string-array format is unchanged.
- `meme_keyword_catalog_for_generation()` exposes only active catalog IDs, names, and definitions to authenticated callers, with a 500-row bound. Studio returns zero to four distinct known IDs; malformed results or model failures stop publication and permit retry. Empty catalogs/no-match results may legitimately yield zero assignments.
- `publish_caption_choice_with_keywords(draft_id, choice_index, p_keyword_ids, p_expected_caption, p_expected_image_path)` validates the current active IDs and atomically publishes with `source = 'ai'` assignments for a newly created generation. It checks the classified caption/image snapshot under the draft lock and rejects a changed draft with `40001`. It retains original ownership, duplicate protection, receipt, and draft-consumption semantics. Reused generations and receipt retries never modify assignments, including Admin corrections that removed every tag.

The migration adds protected functions and execution grants without direct keyword-table grants. A new RLS-protected `private.meme_keyword_attempts` table holds one counter per authenticated user (`user_id` primary key referencing `auth.users` with `ON DELETE CASCADE`, `window_started_at`, and `attempt_count`). The auth-only `claim_meme_keyword_attempt()` RPC atomically caps classification at ten attempts per 60-second window; clients receive no direct counter-table privileges. It is called before any paid classification, and limits/errors stop the request.

Personal must be deployed after the approved migration and Studio endpoint. The shared historical snapshot below remains unchanged; the new function behavior has source review and mocked application tests only until an approved database deployment is verified read-only. Existing live publication functions were inspected read-only during preparation.

## News & Events caption choices and automatic metadata — applied and verified, 2026-12-12

The user explicitly requested enabling automatic caption styles and keywords after the production target and prepared setup were presented. In shared production Supabase project **`apbmaxmpvkaltywewlsh`**, only [20261213015814_source_concept_multiple_publications](../HumorProject_personal/supabase/migrations/20261213015814_source_concept_multiple_publications.sql) and then [20261213015819_source_concept_caption_options](../HumorProject_personal/supabase/migrations/20261213015819_source_concept_caption_options.sql) were **applied and verified read-only**. Their original prepared filenames were `20261213004522` and `20261213011022`; local files now match actual migration history. No unrelated pending migration was applied. The general automatic-keyword proposal `20261208111930` remains separate and is not a dependency.

The installed capability returns `{caption_options_per_image:3,max_images:3,max_options:9,caption_metadata:true}`. Admin displays each image once with plain caption text beside its checkbox and **Edit caption** on the same row at the right. No caption numbers or style selector are shown. New drafts support **three caption choices per image for up to three images**, preserving stable flat indices 0–8. Each caption receives an AI-selected `dry`, `wholesome` or `absurd` style and 0–4 relevant active shared-catalog keyword IDs; empty lists are valid and styles need not rotate. Saved keyword names appear for their caption, and unsaved wording edits hide stale chips.

Classified stored options are `{image_id,image_path,image_updated_at,caption,reason,style,keyword_ids}`; legacy five-key finalization remains compatible. Repeated image IDs retain identical path/version metadata, with at most three captions per image and distinct normalized captions. Source/hash/lease, image-version/access, current active-catalog and optimistic revision checks remain enforced. The metadata editor saves human wording and matching classification atomically, preserving saved image identity, reasons, count and order. Human captions keep the single-line/280-character bound without the generated seven-word restriction. Changed wording through the legacy editor removes old classification instead of preserving stale tags.

The style-free automatic publisher uses each selected caption’s stored classification. Selected memes, chain attribution, per-option receipts and AI keyword assignments for genuinely new generations commit together. Deduplicated results, exact-selection retries and Admin keyword corrections are preserved; deleted publications are not recreated. Old four-argument source wrappers delegate to this automatic publisher, so a caller style cannot override the saved metadata. The new receipt table is private/RLS-protected with no direct client grants. The verified shared increment below lists its columns/keys/delete actions/checks/indexes and all installed function signatures/privileges.

News steps 2 and 3 were already saved under separate explicit approval at revision **3**; Events steps 2 and 3 at revision **2**. Both chain IDs, extraction steps, model selections and Studio editability are preserved. Current verified snapshots are [News](../prompt_chain/chains/news-meme-concepts.json) and [Events](../prompt_chain/chains/events-meme-concepts.json). The [applied prompt record](../prompt_chain/chains/proposed/README.md) retains the historical review inputs and old optimistic base revisions; do not resubmit them. This database activation did not re-save prompts or change shared chain selections.

Existing drafts remain intact. **Assign styles and keywords** and **Refresh classification** classify their exact current captions/images and do **not** add caption choices. **Generate caption options**, when allowed by the existing retry guard, generates a fresh draft with new alternatives. Setup itself ran no AI, classification, regeneration, fixture-writing test or publishing action. Post-apply read-only counts were 33 ready and 6 failed existing drafts, zero new publication receipts, and 35 unchanged existing keyword assignments. Native signed-in Chrome verification observed the setup warning gone and the classification action enabled.

Personal continues to consume ordinary published `ai_generations` and shared keyword assignments through its existing feed/browse contract. This Admin-only activation adds no Personal draft selector, model request or publication path. New selected Admin publications will carry each caption’s stored style and atomic AI keyword assignments; existing feed records and corrected tags are preserved.

Both app builds and the preceding **188 Admin / 182 Studio mocked tests** pass; these checks cover output/caption bounds, active keyword validation, exact text preservation, save conflicts and style-free publication requests. Live catalog/function/RLS/grant verification and the signed-in capability read prove setup installation and application access. Live AI, classification, publication and concurrency behavior were not exercised by activation. Security advisors showed no new warning. Detailed contracts: [caption metadata](../HP_admin_panel/docs/source-concept-caption-options.md) and [selected publication](../HP_admin_panel/docs/source-concept-multiple-publications.md).

## Existing draft caption choices — prompts applied; schema prepared, unapplied

Updated **2026-12-12 (America/New_York)** for production Supabase project **`apbmaxmpvkaltywewlsh`**. The user’s explicit permission to update the existing News/Events prompts covered another four prompt-text changes: steps 2 and 3 of each chain. News advanced **3 → 4** and Events **2 → 3**. The optimistic update compared the full canonical chain/step state and preserved chain/step IDs, titles, descriptions, extraction prompts, models, enabled/image/output flags and editor permissions. Current verified snapshots are [News](../prompt_chain/chains/news-meme-concepts.json) and [Events](../prompt_chain/chains/events-meme-concepts.json); their prior News revision 3 / Events revision 2 snapshots are retained in [history](../prompt_chain/chains/history/). This was a data-only prompt save, with no schema, model request, source-draft rewrite or publication.

The installed three-caption/metadata capability remains verified. It does **not** expand old ready drafts. Read-only inspection of the latest manual generation attempt confirmed successful steps 1 and 2 followed by a failed Gemini final step 3; the earlier saved captions were retained. The local provider response-format correction and seed expansion have mocked verification, but no successful live Gemini run or upgraded draft is claimed. Coordinated local validation passed the Admin and Studio production builds and all **205 Admin / 185 Studio mocked tests**. These checks do not establish live Gemini, upgrade persistence, publication or concurrency success. Classification alone still keeps the existing wording and image count.

[Migration `20261213021052_source_caption_choice_upgrades`](supabase/migrations/20261213021052_source_caption_choice_upgrades.sql) and its [detailed contract](../HP_admin_panel/docs/source-caption-choice-upgrades.md) are **prepared and unapplied**. This additional schema scope is separate from the approved prompt-text save and requires explicit target/scope approval before execution. It proposes a private RLS-protected per-draft upgrade table, four narrow Admin RPC pairs for claim/finish/fail/state, a structural helper and a guarded capability extension. No upgrade state, extra attempt, automatic job, draft expansion, Auth/Storage mutation or publication has been created by preparing it. The original three-attempt generation guard remains intact.

The locally implemented signed `/api/v1/source-concepts` contract adds optional `seed_captions:[{template_id,caption}]` only with `caption_options_per_image:3` and `caption_metadata:true`, mutually exclusive with `existing_captions`. It accepts 1–9 distinct existing captions across exactly the supplied 1–3 images, with at least one image below three choices. The saved chain receives `task:"expand_caption_choices"`; it preserves each seed verbatim and adds only missing alternatives to reach three per image, classifying every caption with a supported style and 0–4 active catalog IDs. Existing human captions retain the one-line/280-character bound; appended copy also has the seven-word bound. Admin maps grouped output back to the original flat prefix and appends new choices, preserving saved image identity, versions, reasons and selected indices. Source/hash/revision, image freshness/access, lease and active catalog checks must pass before persistence.

Personal continues to consume only manually published `ai_generations` and shared keyword assignments. The prompt-only save changes no Personal draft, caption, feed record or publication path. The prepared upgrade is an explicit Admin review action; no automatic expansion or backfill of existing drafts is enabled.

## Original source-generated meme proposal — historical preparation

This section records the original **2026-12-11** source proposal rather than current live deployment. Later read-only checks observed the source queue and existing source rows; see the latest shared automatic-draft note at the end of this document. Do not reapply the historical queue migration from this note. It was prepared for shared production project `apbmaxmpvkaltywewlsh` after authorization for application/source preparation only. [Migration `20261211160000_source_meme_queue`](supabase/migrations/20261211160000_source_meme_queue.sql) was initially recorded as **unapplied**; this historical record does not verify its current migration-history status. No source imports, Auth accounts/ingestor memberships, live drafts, Storage objects or publications were written. Read-only live dependency inspection was denied by the connected account's project permissions; the new contract is source-derived and not verified against the current target.

The proposed [source-pipeline data contract](../scraper/datastructure.md) keeps scraped Columbia articles/events in `source_items` and retry/version/input/provenance state in `source_meme_jobs`. Admin creates reviewable nine-option `mixed` drafts owned by the signed-in generating Admin. The existing ten-successful-drafts-per-owner-per-UTC-day quota, canonical saver, image validation, owner publisher, consumed-draft receipts and shared `ai_generations` feed remain the integration points. Approving one option uses canonical publication, so its meme appears in Personal's existing feed. Raw sources are never inserted as published generations.

The migration proposes three RLS-protected tables (including private, unseeded `source_ingestors`), seven declared indexes, ten narrow guarded JWT RPC pairs, six utility helpers and two source-linked lifecycle triggers. Public queue tables grant only Admin-filtered authenticated SELECT; an explicitly allowlisted ingestor can upsert sources but cannot read review data or generate/publish. No service-role key or Studio superadmin grant is introduced. Draft/publication provenance survives draft consumption through an original draft UUID snapshot and nullable published-generation FK. Changed source facts stale unfinished jobs; source hash, eligibility and draft revision are checked by queue publication. A source-linked BEFORE DELETE guard also gates canonical publication from existing owner screens, checking owner, source hash/status/eligibility and saved-image ID/path/update time; non-source drafts and ordinary non-publication deletion are unaffected. Its AFTER DELETE companion records canonical receipt provenance. Image relinking/replacement requires a new generation. Successful regeneration finalization atomically retires superseded options while failures preserve them; explicit skip retires its owned draft immediately; retained successful-source-draft timestamps preserve the queue’s ten-per-UTC-day quota even after those drafts are retired.

Full proposed columns/types/defaults, constraints, index coverage, FKs/delete actions, RLS/grants, exact RPC/JSON shapes, New York date-window rules and source-only verification limits are recorded in the linked source-pipeline reference. All previous published versions remain in review history. The MVP neither automatically publishes nor depends on the separately prepared automatic-keyword/image-description migrations.

Offline SQL/PL/pgSQL parsing and static/source checks do not prove live catalog, runtime, concurrency or authorization behavior. Obtain explicit approval for target and exact write scope before applying the named migration or provisioning/importing/generating/publishing. The marked verified shared snapshot below remains unchanged and identical to Admin and Studio.

### One-time image-description fill — verified 2026-12-11

After schema setup, the user explicitly requested a one-time execution against the same production project `apbmaxmpvkaltywewlsh`, within the previously selected 100-image daily cap. The run used the existing signed-in Admin browser session and CSRF-protected `/api/image-descriptions/run` bridge, local Admin/Prompt Studio services, and the fixed `gemini-3.1-flash-lite` description endpoint. No password login, role change, service-role key, new schema change, Storage-content mutation, caption creation or publication was performed.

This authorized data-only operation initialized the private purpose-derived cache signing key, saved **20 immutable image descriptions** and **20 current-version mappings**, and completed **20 image-description jobs**. The shared New York daily counter records **20 claims**. Read-only verification found **20 eligible images, 20 valid current mappings, zero missing descriptions, zero invalid/blank descriptions, zero failed jobs and zero processing jobs**. The Admin UI also reported `20 saved, 0 already cached, 0 failed`. No key material, image paths, image/user IDs or description text is recorded here.

The manual Images button is available in the local Admin build, reuses the existing Admin session, and stops on the first failed image. The daily GitHub workflow remains local/unpublished and was not enabled by this one-time execution. Both app builds and mocked bridge/client authorization/progress tests passed before the live run. The prior empty-table verification describes the immediate post-migration state; these counts describe the subsequent authorized fill.

## News & Events source workflow — applied and verified, 2026-12-12

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Explicit approval:** after reviewing the prepared production workflow and footer scopes, the user approved **enabling both updates**. [Migration `20261213032244_source_queue_workflow_and_recoverable_deletion`](supabase/migrations/20261213032244_source_queue_workflow_and_recoverable_deletion.sql) is **applied and verified read-only**, following preparation as `20261213030405`. The [workflow contract](../HP_admin_panel/docs/source-queue-workflow.md) and matching shared verified increment below record the current schema, helpers, RPCs, ACLs and verification. Only this migration and the separately approved event-footer reader were applied; the older caption-choice upgrade remains unapplied.

Published news, including older undrafted articles, is automatically eligible without a seven-day expiry. Confirmed future events enter automatic preparation from now up to the same New York wall time 14 calendar days later; any future confirmed event can be drafted manually. Cancelled/tentative/past/deleted sources remain unavailable. Automatic claims retain the three-attempt threshold; a monotonic positive counter permits explicit Admin retries for failed/stale/expired or image-invalid work without bypassing valid ready/skipped draft protection. Source/hash, chain, lease, image and revision checks remain.

Recoverable source tombstones use nullable `deleted_at` and `deleted_by`, an Auth-user SET NULL FK, actor check and two partial indexes. Guarded delete/restore RPCs reject active generation and preserve sources, jobs, captions, receipts and published memes. Ingestion never clears tombstones. Existing text editors/skip functions reject deleted sources. The independent queue capability advertises 14 days, manual future events and source recovery without replacing caption-generation flags.

Personal continues to consume manually published shared generations. The broader news/event availability and source-management changes do not auto-publish or delete feed memes. Published event attribution remains available when its mutable source is deleted because it uses retained publication snapshots.

Read-only verification on **2026-12-12 (America/New_York)** confirmed actual migration history, both columns/defaults, FK/check/indexes, positive counter, source RLS/direct-DML denial, scoped body hashes and ACLs, and all 13 synthetic eligibility cases. Eight new and eight replaced workflow definitions were verified; unaffected legacy public-wrapper service-role grants remain unchanged. Both app builds and all 124 Personal tests pass; the prior full Admin suite has 226 passing tests. Setup deleted/restored no source and invoked no agent-run model, publication or backfill. Existing authorized browser workers may process newly eligible sources as normal activity. Native signed-in Admin refresh verified the 14-day copy, Deleted sources tab and Delete source control, and the previous setup notice was absent. No source action was clicked. The Needs a draft accessibility follow-up timed out, so not every view is claimed visually verified; live delete/restore or provider behavior was not exercised.

<!-- BEGIN SHARED SUPABASE SNAPSHOT -->
## Shared Supabase snapshot

Baseline verified: **2026-11-17** against project **`apbmaxmpvkaltywewlsh`** at `https://apbmaxmpvkaltywewlsh.supabase.co`.

Evidence: read-only Supabase table metadata, PostgreSQL catalogs (constraints, indexes, grants, policies, function signatures, triggers), Storage bucket configuration, and applied migration history. The original baseline was created read-only. Following explicit user approval, migration `20261118015223_admin_meme_keywords` activated the Admin keyword setup on 2026-11-17; its resulting schema, access controls, and eight seed rows were verified read-only. No fixture-writing database tests were run.

Historical baseline scope: **29 application tables** (27 in `public`, 2 in `private`), **4 Storage buckets**, **92 public/private functions**. All cataloged app tables have RLS enabled. No public/private views, materialized views, or custom enum types were present. Supabase-managed Auth/Storage internals are outside the full table inventory; app-facing buckets, policies, and custom Auth triggers are included.

### Relationships and lifecycle

- `auth.users.id` identifies an account. `profiles.user_id` is its shared profile key; account-linked content usually references `auth.users` directly. The exact foreign-key delete/update actions are listed per table below.
- `ai_generations.id` is the published caption identity used by votes and comments. `caption_votes` has composite primary key `(user_id, generation_id)`, with `value = 1` or `-1`; `caption_comment_likes` uses `(comment_id, user_id)`. Totals come from aggregate RPCs. There is no current `captions` table or `captions.like_count` column.
- `caption_drafts.captions` stores three options for one style or nine options for `mixed`. Application selection indexes are zero-based; PostgreSQL text arrays are one-based. `publish_caption_choice` handles that translation for owner publication; Studio uses `studio_publish_caption_draft`.
- Publication retains the chosen caption in `ai_generations` and retires matching drafts/options. Private publication receipts preserve repeat-safe publishing and daily usage; `prompt_chain_published_media` retains chain attribution. Remaining legacy publication columns are documented because they still exist.
- `meme_keywords` is the admin-managed broad keyword catalog. `meme_keyword_assignments` connects catalog IDs to published `ai_generations.id` pairs, so captions sharing an image can have different keywords. Deleting a generation cascades its assignments; deleting a used keyword is restricted. Account deletion clears keyword audit references without removing catalog entries or pair associations.
- Canonical chains use `prompt_chains → prompt_chain_steps`; `prompt_chain_assignments` selects chains per app surface. Generic execution history is `prompt_chain_runs → prompt_chain_run_steps`. Caption-chain visible response history is separately stored in `ai_caption_chain_runs`.
- `image_path` strings identify Storage object paths; these text columns are not foreign keys to `storage.objects`. Image-ID RPCs and private helpers enforce saved-image visibility and reference protection across captions, drafts, profiles, posts, and Studio media. Chain attribution IDs without a declared FK are snapshots, not enforced relationships.
- Shared clients use the publishable key and signed-in user's session. Legacy admin access uses `profiles.role = 'admin'`; Studio access uses `profiles.is_superadmin = true`. Neither flag is an editable profile preference. Column grants, schema access, RLS, and RPC-body checks all affect effective access.

### JSON and array contracts

These shapes are also defined/validated in application source; JSONB column types alone do not enforce every application field.

- `caption_drafts.captions`: `text[]`, three distinct bounded caption strings for `dry`/`wholesome`/`absurd`, or nine grouped options for `mixed` (three per style). See `valid_caption_draft_options` and the table constraints.
- `prompt_chain_runs.steps`: saved step objects with `id, title, prompt, model, model_id, include_image, output_type, enabled` and optional captured provider/endpoint/model-name fields. The snapshot preserves the configuration used by the run.
- `prompt_chain_runs.input_media` and `prompt_chain_run_steps.media`: arrays of media descriptors with `path, mime_type` and optional `bucket` (`caption-images` or legacy `prompt-chain-media`). Signed `url` and `unavailable` fields are response-time presentation fields, not durable object identities.
- `ai_caption_chain_runs.steps` contains per-step response objects with `index, position, title, model, modelName, provider, includeImage, status, response, durationMs` and optional `costAttempts`. Status is `not_run`, `completed`, or `failed`. Response, model and timing fields can be null.
- `prompt_chain_run_steps.cost_attempt` stores the optional usage and estimate for a successful execution attempt. See the [cost history increment](#prompt-studio-cost-history--applied-and-verified-2026-12-13) for both JSON contracts.
- `app_telemetry_events.chain_context`: optional bounded JSON object (database limit 2,000 bytes) for diagnostic context. It is separate from prompt text, credentials, and full response bodies.
- `ai_caption_prompt_chain_steps.model_snapshot`: optional legacy model identity snapshot. Do not treat it as the current model registry.
- Admin keyword catalog RPC: `{keywords: [{id, name, description, active, sort_order, revision, usage_count, updated_at}], total}`, ordered by `sort_order, id`. Usage counts published-pair associations, not distinct images.
- Admin keyword meme RPC: `{memes: [{id, caption, style, image_path, keywords: [{id, name, active}]}], total, offset, limit: 12}`, ordered newest first. The response excludes private prompts and user details. Catalog edits send an expected revision; reorder sends the expected complete catalog order; assignment updates send the expected prior keyword set. These are admin RPC contracts, not a new AI generation response or a Personal browsing API.

### Tables, columns, and constraints

Column defaults and generated expressions are metadata, not migration instructions. “Nullable” describes SQL nullability. Constraints below include exact foreign-key actions and CHECK definitions.

#### `private.caption_publication_receipts`

Minimal publication/idempotency and quota receipts after draft options are retired. Not a client table.

RLS: **enabled**. Primary key: <code>draft_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>draft_id</code> | <code>uuid</code> | no | — |
| <code>draft_owner</code> | <code>uuid</code> | no | — |
| <code>generation_id</code> | <code>uuid</code> | yes | — |
| <code>selected_index</code> | <code>smallint</code> | yes | — |
| <code>draft_created_at</code> | <code>timestamp with time zone</code> | no | — |
| <code>published_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>caption_publication_receipts_draft_owner_fkey</code>: <code>FOREIGN KEY (draft_owner) REFERENCES auth.users(id) ON DELETE CASCADE</code>
- <code>caption_publication_receipts_generation_id_fkey</code>: <code>FOREIGN KEY (generation_id) REFERENCES ai_generations(id) ON DELETE SET NULL</code>
- <code>caption_publication_receipts_pkey</code>: <code>PRIMARY KEY (draft_id)</code>
- <code>caption_publication_receipts_selected_index_check</code>: <code>CHECK (selected_index &gt;= 0 AND selected_index &lt;= 8)</code>

#### `private.saved_image_grants`

Internal durable per-image user access grants for legitimate relinked records. Not a client table.

RLS: **enabled**. Primary key: <code>image_id</code>, <code>user_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>image_id</code> | <code>uuid</code> | no | — |
| <code>user_id</code> | <code>uuid</code> | no | — |

- <code>saved_image_grants_pkey</code>: <code>PRIMARY KEY (image_id, user_id)</code>
- <code>saved_image_grants_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.ai_caption_chain_runs`

Protected caption-chain response snapshots, including partial outputs on failure; separate from generic Studio run rows and aggregate telemetry.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>surface</code> | <code>text</code> | no | — |
| <code>status</code> | <code>text</code> | no | — |
| <code>duration_ms</code> | <code>integer</code> | no | — |
| <code>step_count</code> | <code>smallint</code> | no | — |
| <code>steps</code> | <code>jsonb</code> | no | — |
| <code>failure_phase</code> | <code>text</code> | yes | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>ai_caption_chain_runs_check</code>: <code>CHECK (jsonb_typeof(steps) = 'array'::text AND jsonb_array_length(steps) = step_count AND pg_column_size(steps) &lt;= 2200000)</code>
- <code>ai_caption_chain_runs_check1</code>: <code>CHECK (status = 'completed'::text AND failure_phase IS NULL OR status = 'failed'::text AND failure_phase IS NOT NULL)</code>
- <code>ai_caption_chain_runs_duration_ms_check</code>: <code>CHECK (duration_ms &gt;= 0 AND duration_ms &lt;= 600000)</code>
- <code>ai_caption_chain_runs_failure_phase_check</code>: <code>CHECK (failure_phase = ANY (ARRAY['chain_configuration'::text, 'credentials'::text, 'provider_request'::text, 'provider_response'::text, 'output_validation'::text, 'unknown'::text]))</code>
- <code>ai_caption_chain_runs_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_caption_chain_runs_status_check</code>: <code>CHECK (status = ANY (ARRAY['completed'::text, 'failed'::text]))</code>
- <code>ai_caption_chain_runs_step_count_check</code>: <code>CHECK (step_count &gt;= 1 AND step_count &lt;= 20)</code>
- <code>ai_caption_chain_runs_surface_check</code>: <code>CHECK (surface = ANY (ARRAY['admin_panel'::text, 'humor_project'::text, 'prompt_studio'::text]))</code>
- <code>ai_caption_chain_runs_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.ai_caption_prompt_chain_steps`

Legacy chain steps and model snapshots, retained for compatibility.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>chain_id</code> | <code>uuid</code> | no | — |
| <code>position</code> | <code>smallint</code> | no | — |
| <code>title</code> | <code>text</code> | no | — |
| <code>prompt</code> | <code>text</code> | no | — |
| <code>enabled</code> | <code>boolean</code> | no | <code>true</code> |
| <code>model_id</code> | <code>uuid</code> | no | — |
| <code>include_image</code> | <code>boolean</code> | no | <code>true</code> |
| <code>model_snapshot</code> | <code>jsonb</code> | yes | — |

- <code>ai_caption_prompt_chain_steps_chain_id_fkey</code>: <code>FOREIGN KEY (chain_id) REFERENCES ai_caption_prompt_chains(id) ON DELETE CASCADE</code>
- <code>ai_caption_prompt_chain_steps_chain_id_position_key</code>: <code>UNIQUE (chain_id, "position")</code>
- <code>ai_caption_prompt_chain_steps_model_id_fkey</code>: <code>FOREIGN KEY (model_id) REFERENCES ai_models(id) ON DELETE RESTRICT</code>
- <code>ai_caption_prompt_chain_steps_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_caption_prompt_chain_steps_position_check</code>: <code>CHECK ("position" &gt;= 0 AND "position" &lt;= 4)</code>
- <code>ai_caption_prompt_chain_steps_prompt_check</code>: <code>CHECK (char_length(btrim(prompt)) &gt;= 1 AND char_length(btrim(prompt)) &lt;= 3000)</code>
- <code>ai_caption_prompt_chain_steps_title_check</code>: <code>CHECK (char_length(btrim(title)) &gt;= 1 AND char_length(btrim(title)) &lt;= 80)</code>

#### `public.ai_caption_prompt_chains`

Legacy per-surface sequential caption configuration. Canonical current assignments use prompt_chain_assignments.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>surface</code> | <code>text</code> | no | — |
| <code>execution_mode</code> | <code>text</code> | no | <code>'sequential'::text</code> |
| <code>updated_by</code> | <code>uuid</code> | yes | — |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>ai_caption_prompt_chains_execution_mode_check</code>: <code>CHECK (execution_mode = 'sequential'::text)</code>
- <code>ai_caption_prompt_chains_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_caption_prompt_chains_surface_check</code>: <code>CHECK (surface = ANY (ARRAY['humor_project'::text, 'admin_panel'::text]))</code>
- <code>ai_caption_prompt_chains_surface_key</code>: <code>UNIQUE (surface)</code>
- <code>ai_caption_prompt_chains_updated_by_fkey</code>: <code>FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>

#### `public.ai_generation_attempts`

Per-user attempt timestamps used by generation admission/limits.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>ai_generation_attempts_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_generation_attempts_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.ai_generations`

Published caption posts shared by the community feed, admin dashboard, and Studio. This is the current caption table.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>situation</code> | <code>text</code> | no | — |
| <code>prompt</code> | <code>text</code> | no | — |
| <code>caption</code> | <code>text</code> | no | — |
| <code>style</code> | <code>text</code> | no | — |
| <code>model</code> | <code>text</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>image_path</code> | <code>text</code> | yes | — |
| <code>content_key</code> | <code>text</code> | yes | — |

- <code>ai_generations_caption_check</code>: <code>CHECK (char_length(btrim(caption)) &gt;= 1 AND char_length(btrim(caption)) &lt;= 280)</code>
- <code>ai_generations_image_path_length</code>: <code>CHECK (image_path IS NULL OR char_length(image_path) &lt;= 200)</code>
- <code>ai_generations_model_check</code>: <code>CHECK (char_length(model) &gt;= 1 AND char_length(model) &lt;= 100)</code>
- <code>ai_generations_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_generations_prompt_check</code>: <code>CHECK (char_length(prompt) &gt;= 1 AND char_length(prompt) &lt;= 3000)</code>
- <code>ai_generations_situation_check</code>: <code>CHECK (char_length(btrim(situation)) &gt;= 1 AND char_length(btrim(situation)) &lt;= 500 AND (char_length(btrim(situation)) &gt;= 10 OR image_path IS NOT NULL))</code>
- <code>ai_generations_style_check</code>: <code>CHECK (style = ANY (ARRAY['dry'::text, 'absurd'::text, 'wholesome'::text]))</code>
- <code>ai_generations_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.ai_model_defaults`

Default model IDs for the admin_panel and humor_project surfaces.

RLS: **enabled**. Primary key: <code>surface</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>surface</code> | <code>text</code> | no | — |
| <code>model_id</code> | <code>uuid</code> | no | — |

- <code>ai_model_defaults_model_id_fkey</code>: <code>FOREIGN KEY (model_id) REFERENCES ai_models(id) ON DELETE RESTRICT</code>
- <code>ai_model_defaults_pkey</code>: <code>PRIMARY KEY (surface)</code>
- <code>ai_model_defaults_surface_check</code>: <code>CHECK (surface = ANY (ARRAY['admin_panel'::text, 'humor_project'::text]))</code>

#### `public.ai_models`

Shared provider/model catalog with optional server-decrypted credentials. has_api_key is generated; never place credential values in documentation.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>name</code> | <code>text</code> | no | — |
| <code>provider</code> | <code>text</code> | no | <code>'gemini'::text</code> |
| <code>model_id</code> | <code>text</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>api_base_url</code> | <code>text</code> | yes | — |
| <code>encrypted_api_key</code> | <code>text</code> | yes | — |
| <code>has_api_key</code> | <code>boolean</code> | yes | <code>(encrypted_api_key IS NOT NULL)</code> (generated) |

- <code>ai_models_api_base_url_check</code>: <code>CHECK (provider &lt;&gt; 'openai_compatible'::text AND api_base_url IS NULL OR provider = 'openai_compatible'::text AND api_base_url IS NOT NULL AND char_length(api_base_url) &lt;= 500 AND api_base_url ~ '^https://[^/@?#[:space:]]+(/[^?#[:space:]]*)?$'::text)</code>
- <code>ai_models_custom_key_required</code>: <code>CHECK (provider &lt;&gt; 'openai_compatible'::text OR encrypted_api_key IS NOT NULL)</code>
- <code>ai_models_encrypted_key_check</code>: <code>CHECK (encrypted_api_key IS NULL OR char_length(encrypted_api_key) &gt;= 40 AND char_length(encrypted_api_key) &lt;= 8192 AND encrypted_api_key ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'::text)</code>
- <code>ai_models_model_id_check</code>: <code>CHECK (char_length(model_id) &gt;= 1 AND char_length(model_id) &lt;= 100 AND model_id ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$'::text AND POSITION(('://'::text) IN (model_id)) = 0 AND (provider &lt;&gt; 'gemini'::text OR model_id ~ '^gemini-[a-zA-Z0-9.-]+$'::text))</code>
- <code>ai_models_name_check</code>: <code>CHECK (char_length(btrim(name)) &gt;= 1 AND char_length(btrim(name)) &lt;= 80)</code>
- <code>ai_models_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_models_provider_check</code>: <code>CHECK (provider = ANY (ARRAY['gemini'::text, 'openai'::text, 'grok'::text, 'anthropic'::text, 'openai_compatible'::text]))</code>

#### `public.ai_prompt_templates`

Legacy caption prompt templates retained alongside the canonical Studio chains.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>name</code> | <code>text</code> | no | — |
| <code>prompt_template</code> | <code>text</code> | no | — |
| <code>is_active</code> | <code>boolean</code> | no | <code>false</code> |
| <code>created_by</code> | <code>uuid</code> | yes | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>ai_prompt_templates_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>
- <code>ai_prompt_templates_name_check</code>: <code>CHECK (char_length(btrim(name)) &gt;= 1 AND char_length(btrim(name)) &lt;= 80)</code>
- <code>ai_prompt_templates_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>ai_prompt_templates_prompt_template_check</code>: <code>CHECK (char_length(btrim(prompt_template)) &gt;= 80 AND char_length(btrim(prompt_template)) &lt;= 3000 AND POSITION(('{{style}}'::text) IN (prompt_template)) &gt; 0)</code>

#### `public.allowed_signup_domains`

Normalized exact domain allowlist, managed by admins.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>domain</code> | <code>text</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_by</code> | <code>uuid</code> | yes | — |

- <code>allowed_signup_domains_domain_check</code>: <code>CHECK (domain = lower(btrim(domain)) AND char_length(domain) &gt;= 3 AND char_length(domain) &lt;= 253 AND domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'::text AND char_length(split_part(domain, '.'::text, '-1'::integer)) &gt;= 2 AND split_part(domain, '.'::text, '-1'::integer) !~ '^[0-9]+$'::text)</code>
- <code>allowed_signup_domains_domain_key</code>: <code>UNIQUE (domain)</code>
- <code>allowed_signup_domains_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>allowed_signup_domains_updated_by_fkey</code>: <code>FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>

#### `public.app_telemetry_events`

Bounded request metrics and failure context, written/read through telemetry and operations RPCs.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>bigint</code> | no | <code>GENERATED ALWAYS AS IDENTITY</code> |
| <code>route</code> | <code>text</code> | no | — |
| <code>method</code> | <code>text</code> | no | — |
| <code>success</code> | <code>boolean</code> | no | — |
| <code>duration_ms</code> | <code>integer</code> | no | — |
| <code>error_category</code> | <code>text</code> | yes | — |
| <code>provider_status</code> | <code>integer</code> | yes | — |
| <code>model</code> | <code>text</code> | yes | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>http_status</code> | <code>integer</code> | yes | — |
| <code>chain_context</code> | <code>jsonb</code> | yes | — |

- <code>app_telemetry_events_chain_context_check</code>: <code>CHECK (chain_context IS NULL OR jsonb_typeof(chain_context) = 'object'::text AND pg_column_size(chain_context) &lt;= 2000)</code>
- <code>app_telemetry_events_duration_ms_check</code>: <code>CHECK (duration_ms &gt;= 0 AND duration_ms &lt;= 120000)</code>
- <code>app_telemetry_events_error_category_check</code>: <code>CHECK (error_category IS NULL OR char_length(error_category) &lt;= 80)</code>
- <code>app_telemetry_events_http_status_check</code>: <code>CHECK (http_status IS NULL OR http_status &gt;= 100 AND http_status &lt;= 599)</code>
- <code>app_telemetry_events_method_check</code>: <code>CHECK (method = ANY (ARRAY['GET'::text, 'POST'::text, 'PUT'::text, 'PATCH'::text, 'DELETE'::text, 'SERVER_ACTION'::text]))</code>
- <code>app_telemetry_events_model_check</code>: <code>CHECK (model IS NULL OR char_length(model) &lt;= 100)</code>
- <code>app_telemetry_events_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>app_telemetry_events_provider_status_check</code>: <code>CHECK (provider_status IS NULL OR provider_status &gt;= 100 AND provider_status &lt;= 599)</code>
- <code>app_telemetry_events_route_check</code>: <code>CHECK (char_length(route) &gt;= 1 AND char_length(route) &lt;= 100)</code>

#### `public.caption_comment_likes`

One like per comment and user.

RLS: **enabled**. Primary key: <code>comment_id</code>, <code>user_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>comment_id</code> | <code>uuid</code> | no | — |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>caption_comment_likes_comment_id_fkey</code>: <code>FOREIGN KEY (comment_id) REFERENCES caption_comments(id) ON DELETE CASCADE</code>
- <code>caption_comment_likes_pkey</code>: <code>PRIMARY KEY (comment_id, user_id)</code>
- <code>caption_comment_likes_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.caption_comments`

Comments on published generations; content is limited to 1,000 trimmed characters.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>generation_id</code> | <code>uuid</code> | no | — |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>content</code> | <code>text</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>caption_comments_content_check</code>: <code>CHECK (char_length(btrim(content)) &gt;= 1 AND char_length(btrim(content)) &lt;= 1000)</code>
- <code>caption_comments_generation_id_fkey</code>: <code>FOREIGN KEY (generation_id) REFERENCES ai_generations(id) ON DELETE CASCADE</code>
- <code>caption_comments_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>caption_comments_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.caption_drafts`

Unpublished three-option single-style or nine-option mixed-style captions. edit_revision detects concurrent edits; publication consumes matching drafts.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>image_path</code> | <code>text</code> | no | — |
| <code>prompt</code> | <code>text</code> | no | — |
| <code>model</code> | <code>text</code> | no | — |
| <code>style</code> | <code>text</code> | no | — |
| <code>captions</code> | <code>text[]</code> | no | — |
| <code>published_generation_id</code> | <code>uuid</code> | yes | — |
| <code>selected_index</code> | <code>smallint</code> | yes | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>content_key</code> | <code>text</code> | yes | — |
| <code>edit_revision</code> | <code>integer</code> | no | <code>1</code> |

- <code>caption_drafts_captions_check</code>: <code>CHECK (valid_caption_draft_options(captions))</code>
- <code>caption_drafts_edit_revision_check</code>: <code>CHECK (edit_revision &gt; 0)</code>
- <code>caption_drafts_image_path_check</code>: <code>CHECK (char_length(image_path) &gt;= 1 AND char_length(image_path) &lt;= 200)</code>
- <code>caption_drafts_model_check</code>: <code>CHECK (char_length(model) &gt;= 1 AND char_length(model) &lt;= 100)</code>
- <code>caption_drafts_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>caption_drafts_prompt_check</code>: <code>CHECK (char_length(prompt) &gt;= 1 AND char_length(prompt) &lt;= 3000)</code>
- <code>caption_drafts_published_generation_id_fkey</code>: <code>FOREIGN KEY (published_generation_id) REFERENCES ai_generations(id) ON DELETE SET NULL</code>
- <code>caption_drafts_selected_index_check</code>: <code>CHECK (selected_index &gt;= 0 AND selected_index &lt; cardinality(captions))</code>
- <code>caption_drafts_style_check</code>: <code>CHECK ((style = ANY (ARRAY['dry'::text, 'wholesome'::text, 'absurd'::text])) AND cardinality(captions) = 3 OR style = 'mixed'::text AND cardinality(captions) = 9)</code>
- <code>caption_drafts_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>

#### `public.caption_votes`

One signed vote per user and published generation; value is 1 or -1.

RLS: **enabled**. Primary key: <code>user_id</code>, <code>generation_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>user_id</code> | <code>uuid</code> | no | — |
| <code>generation_id</code> | <code>uuid</code> | no | — |
| <code>value</code> | <code>smallint</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>caption_votes_generation_id_fkey</code>: <code>FOREIGN KEY (generation_id) REFERENCES ai_generations(id) ON DELETE CASCADE</code>
- <code>caption_votes_pkey</code>: <code>PRIMARY KEY (user_id, generation_id)</code>
- <code>caption_votes_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE</code>
- <code>caption_votes_value_check</code>: <code>CHECK (value = ANY (ARRAY['-1'::integer, 1]))</code>

#### `public.meme_keyword_assignments`

Admin-managed keywords for one published image-caption pair. `source = 'ai'` is reserved by the data type; this activation creates no AI assignments. The four-keyword limit is enforced by the mutation RPC, not a table CHECK.

RLS: **enabled**. Primary key: <code>generation_id</code>, <code>keyword_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>generation_id</code> | <code>uuid</code> | no | — |
| <code>keyword_id</code> | <code>uuid</code> | no | — |
| <code>source</code> | <code>text</code> | no | <code>'admin'::text</code> |
| <code>assigned_by</code> | <code>uuid</code> | yes | — |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>meme_keyword_assignments_generation_id_fkey</code>: <code>FOREIGN KEY (generation_id) REFERENCES public.ai_generations(id) ON DELETE CASCADE</code>
- <code>meme_keyword_assignments_keyword_id_fkey</code>: <code>FOREIGN KEY (keyword_id) REFERENCES public.meme_keywords(id) ON DELETE RESTRICT</code>
- <code>meme_keyword_assignments_assigned_by_fkey</code>: <code>FOREIGN KEY (assigned_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>
- <code>meme_keyword_assignments_pkey</code>: <code>PRIMARY KEY (generation_id, keyword_id)</code>
- <code>meme_keyword_assignments_source_check</code>: <code>CHECK (source IN ('admin', 'ai'))</code>

#### `public.meme_keywords`

Broad keyword catalog with stable UUID identities, an AI definition in `description`, active status, display order, and optimistic edit revisions. This feature exposes the catalog only to authenticated admins; it does not yet provide a Personal or AI read contract.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>name</code> | <code>text</code> | no | — |
| <code>description</code> | <code>text</code> | no | — |
| <code>active</code> | <code>boolean</code> | no | <code>true</code> |
| <code>sort_order</code> | <code>integer</code> | no | — |
| <code>revision</code> | <code>integer</code> | no | <code>1</code> |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>created_by</code> | <code>uuid</code> | yes | — |
| <code>updated_by</code> | <code>uuid</code> | yes | — |

- <code>meme_keywords_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>meme_keywords_name_check</code>: <code>CHECK (char_length(name) BETWEEN 1 AND 32 AND name = btrim(name) AND name = regexp_replace(name, '\s+', ' ', 'g'))</code>
- <code>meme_keywords_description_check</code>: <code>CHECK (char_length(description) BETWEEN 1 AND 220 AND description = btrim(description))</code>
- <code>meme_keywords_sort_order_check</code>: <code>CHECK (sort_order BETWEEN 0 AND 1000000)</code>
- <code>meme_keywords_revision_check</code>: <code>CHECK (revision &gt; 0)</code>
- <code>meme_keywords_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>
- <code>meme_keywords_updated_by_fkey</code>: <code>FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>
- Case-insensitive name uniqueness is enforced by the <code>meme_keywords_name_unique</code> index on <code>lower(name)</code>.

#### `public.posts`

Legacy community posts retained for compatibility and shared image reference checks.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>content</code> | <code>text</code> | yes | — |
| <code>image_src</code> | <code>text</code> | yes | — |
| <code>image_alt</code> | <code>text</code> | yes | — |
| <code>likes</code> | <code>bigint</code> | yes | — |
| <code>user_id</code> | <code>uuid</code> | yes | <code>auth.uid()</code> |

- <code>Post_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>posts_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES profiles(user_id)</code>

#### `public.profiles`

Shared account/profile record. Public profile columns and private details have separate column grants; legacy role and Studio superadmin flag are distinct.

RLS: **enabled**. Primary key: <code>user_id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>profile_image</code> | <code>text</code> | yes | — |
| <code>bio</code> | <code>text</code> | yes | — |
| <code>website</code> | <code>text</code> | yes | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>user_id</code> | <code>uuid</code> | no | <code>auth.uid()</code> |
| <code>username</code> | <code>character varying</code> | no | — |
| <code>f_name</code> | <code>character varying</code> | yes | — |
| <code>l_name</code> | <code>character varying</code> | yes | — |
| <code>address</code> | <code>text</code> | yes | — |
| <code>email</code> | <code>text</code> | yes | — |
| <code>first_name</code> | <code>text</code> | yes | — |
| <code>last_name</code> | <code>text</code> | yes | — |
| <code>dorm</code> | <code>text</code> | yes | — |
| <code>caption_persona</code> | <code>text</code> | yes | — |
| <code>role</code> | <code>text</code> | no | <code>'user'::text</code> |
| <code>is_superadmin</code> | <code>boolean</code> | no | <code>false</code> |

- <code>profiles_caption_persona_length</code>: <code>CHECK (caption_persona IS NULL OR char_length(btrim(caption_persona)) &gt;= 1 AND char_length(btrim(caption_persona)) &lt;= 500)</code>
- <code>profiles_pkey</code>: <code>PRIMARY KEY (user_id)</code>
- <code>profiles_role_check</code>: <code>CHECK (role = ANY (ARRAY['user'::text, 'admin'::text]))</code>
- <code>profiles_user_id_fkey</code>: <code>FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE CASCADE ON DELETE CASCADE</code>

#### `public.prompt_chain_assignments`

Maps admin_panel and humor_project to a canonical prompt_chains row.

RLS: **enabled**. Primary key: <code>surface</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>surface</code> | <code>text</code> | no | — |
| <code>chain_id</code> | <code>uuid</code> | no | — |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>prompt_chain_assignments_chain_id_fkey</code>: <code>FOREIGN KEY (chain_id) REFERENCES prompt_chains(id) ON DELETE RESTRICT</code>
- <code>prompt_chain_assignments_pkey</code>: <code>PRIMARY KEY (surface)</code>
- <code>prompt_chain_assignments_surface_check</code>: <code>CHECK (surface = ANY (ARRAY['admin_panel'::text, 'humor_project'::text]))</code>

#### `public.prompt_chain_caption_media`

Associates a caption draft with its originating chain identity/revision. Draft deletion cascades this link.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>chain_id</code> | <code>uuid</code> | no | — |
| <code>chain_name</code> | <code>text</code> | no | — |
| <code>chain_revision</code> | <code>integer</code> | no | — |
| <code>caption_draft_id</code> | <code>uuid</code> | no | — |
| <code>created_by</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>prompt_chain_caption_media_caption_draft_id_fkey</code>: <code>FOREIGN KEY (caption_draft_id) REFERENCES caption_drafts(id) ON DELETE CASCADE</code>
- <code>prompt_chain_caption_media_chain_id_caption_draft_id_key</code>: <code>UNIQUE (chain_id, caption_draft_id)</code>
- <code>prompt_chain_caption_media_chain_name_check</code>: <code>CHECK (char_length(chain_name) &gt;= 1 AND char_length(chain_name) &lt;= 100)</code>
- <code>prompt_chain_caption_media_chain_revision_check</code>: <code>CHECK (chain_revision &gt; 0)</code>
- <code>prompt_chain_caption_media_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE</code>
- <code>prompt_chain_caption_media_pkey</code>: <code>PRIMARY KEY (id)</code>

#### `public.prompt_chain_published_media`

Retains chain attribution for a published ai_generations record after the draft is consumed.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>chain_id</code> | <code>uuid</code> | no | — |
| <code>chain_name</code> | <code>text</code> | no | — |
| <code>chain_revision</code> | <code>integer</code> | no | — |
| <code>generation_id</code> | <code>uuid</code> | no | — |
| <code>created_by</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>prompt_chain_published_media_chain_id_generation_id_key</code>: <code>UNIQUE (chain_id, generation_id)</code>
- <code>prompt_chain_published_media_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE</code>
- <code>prompt_chain_published_media_generation_id_fkey</code>: <code>FOREIGN KEY (generation_id) REFERENCES ai_generations(id) ON DELETE CASCADE</code>
- <code>prompt_chain_published_media_pkey</code>: <code>PRIMARY KEY (id)</code>

#### `public.prompt_chain_run_steps`

Saved outputs for individual generic Studio run steps. The [cost history increment](#prompt-studio-cost-history--applied-and-verified-2026-12-13) adds the nullable `cost_attempt jsonb` column and its validation constraint.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>run_id</code> | <code>uuid</code> | no | — |
| <code>position</code> | <code>integer</code> | no | — |
| <code>title</code> | <code>text</code> | no | — |
| <code>model</code> | <code>text</code> | no | — |
| <code>text</code> | <code>text</code> | no | <code>''::text</code> |
| <code>media</code> | <code>jsonb</code> | no | <code>'[]'::jsonb</code> |
| <code>duration_ms</code> | <code>integer</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>prompt_chain_run_steps_duration_ms_check</code>: <code>CHECK (duration_ms &gt;= 0)</code>
- <code>prompt_chain_run_steps_media_check</code>: <code>CHECK (jsonb_typeof(media) = 'array'::text)</code>
- <code>prompt_chain_run_steps_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>prompt_chain_run_steps_position_check</code>: <code>CHECK ("position" &gt;= 0 AND "position" &lt;= 19)</code>
- <code>prompt_chain_run_steps_run_id_fkey</code>: <code>FOREIGN KEY (run_id) REFERENCES prompt_chain_runs(id) ON DELETE CASCADE</code>
- <code>prompt_chain_run_steps_run_id_position_key</code>: <code>UNIQUE (run_id, "position")</code>
- <code>prompt_chain_run_steps_text_check</code>: <code>CHECK (char_length(text) &lt;= 100000)</code>

#### `public.prompt_chain_runs`

Generic Studio execution snapshots, input/media, progress, leases, display metadata, and edit revision.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>chain_id</code> | <code>uuid</code> | yes | — |
| <code>chain_name</code> | <code>text</code> | no | — |
| <code>chain_revision</code> | <code>integer</code> | no | — |
| <code>steps</code> | <code>jsonb</code> | no | — |
| <code>input_text</code> | <code>text</code> | no | <code>''::text</code> |
| <code>input_media</code> | <code>jsonb</code> | no | <code>'[]'::jsonb</code> |
| <code>status</code> | <code>text</code> | no | <code>'queued'::text</code> |
| <code>next_step</code> | <code>integer</code> | no | <code>0</code> |
| <code>error</code> | <code>text</code> | yes | — |
| <code>lease_token</code> | <code>uuid</code> | yes | — |
| <code>lease_expires_at</code> | <code>timestamp with time zone</code> | yes | — |
| <code>created_by</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>display_name</code> | <code>text</code> | yes | — |
| <code>notes</code> | <code>text</code> | no | <code>''::text</code> |
| <code>edit_revision</code> | <code>integer</code> | no | <code>1</code> |

- <code>prompt_chain_runs_chain_id_fkey</code>: <code>FOREIGN KEY (chain_id) REFERENCES prompt_chains(id) ON DELETE SET NULL</code>
- <code>prompt_chain_runs_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id)</code>
- <code>prompt_chain_runs_display_name_check</code>: <code>CHECK (char_length(display_name) &gt;= 1 AND char_length(display_name) &lt;= 100)</code>
- <code>prompt_chain_runs_edit_revision_check</code>: <code>CHECK (edit_revision &gt; 0)</code>
- <code>prompt_chain_runs_input_media_check</code>: <code>CHECK (jsonb_typeof(input_media) = 'array'::text)</code>
- <code>prompt_chain_runs_input_text_check</code>: <code>CHECK (char_length(input_text) &lt;= 10000)</code>
- <code>prompt_chain_runs_next_step_check</code>: <code>CHECK (next_step &gt;= 0 AND next_step &lt;= 20)</code>
- <code>prompt_chain_runs_notes_check</code>: <code>CHECK (char_length(notes) &lt;= 5000)</code>
- <code>prompt_chain_runs_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>prompt_chain_runs_status_check</code>: <code>CHECK (status = ANY (ARRAY['queued'::text, 'running'::text, 'completed'::text, 'failed'::text]))</code>
- <code>prompt_chain_runs_steps_check</code>: <code>CHECK (jsonb_typeof(steps) = 'array'::text AND jsonb_array_length(steps) &gt;= 1 AND jsonb_array_length(steps) &lt;= 20)</code>

#### `public.prompt_chain_steps`

Ordered chain steps, positions 0–19, per-step model reference, image input, output type, and enabled flag.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>chain_id</code> | <code>uuid</code> | no | — |
| <code>position</code> | <code>integer</code> | no | — |
| <code>title</code> | <code>text</code> | no | — |
| <code>prompt</code> | <code>text</code> | no | — |
| <code>model</code> | <code>text</code> | no | — |
| <code>include_image</code> | <code>boolean</code> | no | <code>false</code> |
| <code>output_type</code> | <code>text</code> | no | <code>'text'::text</code> |
| <code>model_id</code> | <code>uuid</code> | yes | — |
| <code>enabled</code> | <code>boolean</code> | no | <code>true</code> |

- <code>prompt_chain_steps_chain_id_fkey</code>: <code>FOREIGN KEY (chain_id) REFERENCES prompt_chains(id) ON DELETE CASCADE</code>
- <code>prompt_chain_steps_chain_id_position_key</code>: <code>UNIQUE (chain_id, "position")</code>
- <code>prompt_chain_steps_model_check</code>: <code>CHECK (char_length(model) &gt;= 1 AND char_length(model) &lt;= 100 AND model ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$'::text AND model !~~ '%://%'::text)</code>
- <code>prompt_chain_steps_model_id_fkey</code>: <code>FOREIGN KEY (model_id) REFERENCES ai_models(id) ON DELETE SET NULL</code>
- <code>prompt_chain_steps_output_type_check</code>: <code>CHECK (output_type = ANY (ARRAY['text'::text, 'image'::text]))</code>
- <code>prompt_chain_steps_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>prompt_chain_steps_position_check</code>: <code>CHECK ("position" &gt;= 0 AND "position" &lt;= 19)</code>
- <code>prompt_chain_steps_prompt_check</code>: <code>CHECK (char_length(btrim(prompt)) &gt;= 1 AND char_length(btrim(prompt)) &lt;= 12000)</code>
- <code>prompt_chain_steps_title_check</code>: <code>CHECK (char_length(btrim(title)) &gt;= 1 AND char_length(btrim(title)) &lt;= 100)</code>

#### `public.prompt_chains`

Canonical editable chain definitions with optimistic revision checks.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>name</code> | <code>text</code> | no | — |
| <code>description</code> | <code>text</code> | no | <code>''::text</code> |
| <code>revision</code> | <code>integer</code> | no | <code>1</code> |
| <code>created_by</code> | <code>uuid</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |

- <code>prompt_chains_created_by_fkey</code>: <code>FOREIGN KEY (created_by) REFERENCES auth.users(id)</code>
- <code>prompt_chains_description_check</code>: <code>CHECK (char_length(description) &lt;= 1000)</code>
- <code>prompt_chains_name_check</code>: <code>CHECK (char_length(btrim(name)) &gt;= 1 AND char_length(btrim(name)) &lt;= 100)</code>
- <code>prompt_chains_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>prompt_chains_revision_check</code>: <code>CHECK (revision &gt; 0)</code>

#### `public.signup_domain_settings`

Singleton signup restriction switch shared by the domain and email lists.

RLS: **enabled**. Primary key: <code>singleton</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>singleton</code> | <code>boolean</code> | no | <code>true</code> |
| <code>restrict_signup</code> | <code>boolean</code> | no | <code>false</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_by</code> | <code>uuid</code> | yes | — |

- <code>signup_domain_settings_pkey</code>: <code>PRIMARY KEY (singleton)</code>
- <code>signup_domain_settings_singleton_check</code>: <code>CHECK (singleton)</code>
- <code>signup_domain_settings_updated_by_fkey</code>: <code>FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>

#### `public.whitelisted_signup_emails`

Normalized exact email exceptions to signup restrictions, managed by admins.

RLS: **enabled**. Primary key: <code>id</code>.

| Column | SQL type | Nullable | Default / generated |
| --- | --- | --- | --- |
| <code>id</code> | <code>uuid</code> | no | <code>gen_random_uuid()</code> |
| <code>email</code> | <code>text</code> | no | — |
| <code>created_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_at</code> | <code>timestamp with time zone</code> | no | <code>now()</code> |
| <code>updated_by</code> | <code>uuid</code> | yes | — |

- <code>whitelisted_signup_emails_email_check</code>: <code>CHECK (email = lower(btrim(email)) AND char_length(email) &gt;= 3 AND char_length(email) &lt;= 254 AND email ~ '^[^@]+@[^@]+$'::text AND char_length(split_part(email, '@'::text, 1)) &gt;= 1 AND char_length(split_part(email, '@'::text, 1)) &lt;= 64 AND split_part(email, '@'::text, 1) ~ '^[a-z0-9.!#$%&amp;''+/=?^_`{&#124;}~-]+$'::text AND split_part(email, '@'::text, 1) !~ '(^\.&#124;\.$&#124;\.\.)'::text AND split_part(email, '@'::text, 2) ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'::text AND char_length(split_part(split_part(email, '@'::text, 2), '.'::text, '-1'::integer)) &gt;= 2 AND split_part(split_part(email, '@'::text, 2), '.'::text, '-1'::integer) !~ '^[0-9]+$'::text)</code>
- <code>whitelisted_signup_emails_email_key</code>: <code>UNIQUE (email)</code>
- <code>whitelisted_signup_emails_pkey</code>: <code>PRIMARY KEY (id)</code>
- <code>whitelisted_signup_emails_updated_by_fkey</code>: <code>FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL</code>

### Indexes

Includes primary-key/unique backing indexes and partial-index predicates.

- <code>CREATE INDEX caption_publication_receipts_generation_idx ON private.caption_publication_receipts USING btree (generation_id)</code>
- <code>CREATE INDEX caption_publication_receipts_owner_day_idx ON private.caption_publication_receipts USING btree (draft_owner, draft_created_at)</code>
- <code>CREATE UNIQUE INDEX caption_publication_receipts_pkey ON private.caption_publication_receipts USING btree (draft_id)</code>
- <code>CREATE UNIQUE INDEX saved_image_grants_pkey ON private.saved_image_grants USING btree (image_id, user_id)</code>
- <code>CREATE INDEX ai_caption_chain_runs_created_idx ON public.ai_caption_chain_runs USING btree (created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX ai_caption_chain_runs_pkey ON public.ai_caption_chain_runs USING btree (id)</code>
- <code>CREATE INDEX ai_caption_chain_runs_surface_created_idx ON public.ai_caption_chain_runs USING btree (surface, created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX ai_caption_prompt_chain_steps_chain_id_position_key ON public.ai_caption_prompt_chain_steps USING btree (chain_id, "position")</code>
- <code>CREATE INDEX ai_caption_prompt_chain_steps_model_id_idx ON public.ai_caption_prompt_chain_steps USING btree (model_id)</code>
- <code>CREATE UNIQUE INDEX ai_caption_prompt_chain_steps_pkey ON public.ai_caption_prompt_chain_steps USING btree (id)</code>
- <code>CREATE UNIQUE INDEX ai_caption_prompt_chains_pkey ON public.ai_caption_prompt_chains USING btree (id)</code>
- <code>CREATE UNIQUE INDEX ai_caption_prompt_chains_surface_key ON public.ai_caption_prompt_chains USING btree (surface)</code>
- <code>CREATE UNIQUE INDEX ai_generation_attempts_pkey ON public.ai_generation_attempts USING btree (id)</code>
- <code>CREATE INDEX ai_generation_attempts_user_date_idx ON public.ai_generation_attempts USING btree (user_id, created_at)</code>
- <code>CREATE UNIQUE INDEX ai_generations_content_key_unique ON public.ai_generations USING btree (content_key) WHERE (content_key IS NOT NULL)</code>
- <code>CREATE INDEX ai_generations_created_at_idx ON public.ai_generations USING btree (created_at DESC, id)</code>
- <code>CREATE INDEX ai_generations_image_path_idx ON public.ai_generations USING btree (image_path) WHERE (image_path IS NOT NULL)</code>
- <code>CREATE UNIQUE INDEX ai_generations_pkey ON public.ai_generations USING btree (id)</code>
- <code>CREATE INDEX ai_generations_user_id_idx ON public.ai_generations USING btree (user_id)</code>
- <code>CREATE INDEX ai_model_defaults_model_id_idx ON public.ai_model_defaults USING btree (model_id)</code>
- <code>CREATE UNIQUE INDEX ai_model_defaults_pkey ON public.ai_model_defaults USING btree (surface)</code>
- <code>CREATE UNIQUE INDEX ai_models_pkey ON public.ai_models USING btree (id)</code>
- <code>CREATE UNIQUE INDEX ai_models_provider_endpoint_model_key ON public.ai_models USING btree (provider, COALESCE(api_base_url, ''::text), model_id)</code>
- <code>CREATE UNIQUE INDEX ai_prompt_templates_one_active_idx ON public.ai_prompt_templates USING btree (is_active) WHERE is_active</code>
- <code>CREATE UNIQUE INDEX ai_prompt_templates_pkey ON public.ai_prompt_templates USING btree (id)</code>
- <code>CREATE UNIQUE INDEX allowed_signup_domains_domain_key ON public.allowed_signup_domains USING btree (domain)</code>
- <code>CREATE UNIQUE INDEX allowed_signup_domains_pkey ON public.allowed_signup_domains USING btree (id)</code>
- <code>CREATE INDEX app_telemetry_events_created_route_idx ON public.app_telemetry_events USING btree (created_at DESC, route, method)</code>
- <code>CREATE UNIQUE INDEX app_telemetry_events_pkey ON public.app_telemetry_events USING btree (id)</code>
- <code>CREATE INDEX app_telemetry_events_status_method_created_idx ON public.app_telemetry_events USING btree (http_status, method, created_at DESC)</code>
- <code>CREATE UNIQUE INDEX caption_comment_likes_pkey ON public.caption_comment_likes USING btree (comment_id, user_id)</code>
- <code>CREATE INDEX caption_comments_generation_created_idx ON public.caption_comments USING btree (generation_id, created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX caption_comments_pkey ON public.caption_comments USING btree (id)</code>
- <code>CREATE UNIQUE INDEX caption_drafts_content_key_unique ON public.caption_drafts USING btree (content_key) WHERE (content_key IS NOT NULL)</code>
- <code>CREATE INDEX caption_drafts_image_path_idx ON public.caption_drafts USING btree (image_path)</code>
- <code>CREATE INDEX caption_drafts_library_created_idx ON public.caption_drafts USING btree (created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX caption_drafts_pkey ON public.caption_drafts USING btree (id)</code>
- <code>CREATE INDEX caption_drafts_published_idx ON public.caption_drafts USING btree (published_generation_id) WHERE (published_generation_id IS NOT NULL)</code>
- <code>CREATE INDEX caption_drafts_user_created_idx ON public.caption_drafts USING btree (user_id, created_at DESC)</code>
- <code>CREATE INDEX caption_votes_generation_id_idx ON public.caption_votes USING btree (generation_id)</code>
- <code>CREATE UNIQUE INDEX caption_votes_pkey ON public.caption_votes USING btree (user_id, generation_id)</code>
- <code>CREATE UNIQUE INDEX meme_keyword_assignments_pkey ON public.meme_keyword_assignments USING btree (generation_id, keyword_id)</code>
- <code>CREATE INDEX meme_keyword_assignments_keyword_idx ON public.meme_keyword_assignments USING btree (keyword_id, generation_id)</code>
- <code>CREATE INDEX meme_keyword_assignments_assigned_by_idx ON public.meme_keyword_assignments USING btree (assigned_by) WHERE (assigned_by IS NOT NULL)</code>
- <code>CREATE UNIQUE INDEX meme_keywords_pkey ON public.meme_keywords USING btree (id)</code>
- <code>CREATE UNIQUE INDEX meme_keywords_name_unique ON public.meme_keywords USING btree (lower(name))</code>
- <code>CREATE INDEX meme_keywords_sort_order_idx ON public.meme_keywords USING btree (sort_order, id)</code>
- <code>CREATE INDEX meme_keywords_created_by_idx ON public.meme_keywords USING btree (created_by) WHERE (created_by IS NOT NULL)</code>
- <code>CREATE INDEX meme_keywords_updated_by_idx ON public.meme_keywords USING btree (updated_by) WHERE (updated_by IS NOT NULL)</code>
- <code>CREATE UNIQUE INDEX "Post_pkey" ON public.posts USING btree (id)</code>
- <code>CREATE UNIQUE INDEX profiles_pkey ON public.profiles USING btree (user_id)</code>
- <code>CREATE INDEX prompt_chain_assignments_chain_idx ON public.prompt_chain_assignments USING btree (chain_id)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_assignments_pkey ON public.prompt_chain_assignments USING btree (surface)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_caption_media_chain_id_caption_draft_id_key ON public.prompt_chain_caption_media USING btree (chain_id, caption_draft_id)</code>
- <code>CREATE INDEX prompt_chain_caption_media_creator_idx ON public.prompt_chain_caption_media USING btree (created_by)</code>
- <code>CREATE INDEX prompt_chain_caption_media_draft_idx ON public.prompt_chain_caption_media USING btree (caption_draft_id)</code>
- <code>CREATE INDEX prompt_chain_caption_media_page_idx ON public.prompt_chain_caption_media USING btree (chain_id, created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_caption_media_pkey ON public.prompt_chain_caption_media USING btree (id)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_published_media_chain_id_generation_id_key ON public.prompt_chain_published_media USING btree (chain_id, generation_id)</code>
- <code>CREATE INDEX prompt_chain_published_media_creator_idx ON public.prompt_chain_published_media USING btree (created_by)</code>
- <code>CREATE INDEX prompt_chain_published_media_generation_idx ON public.prompt_chain_published_media USING btree (generation_id)</code>
- <code>CREATE INDEX prompt_chain_published_media_page_idx ON public.prompt_chain_published_media USING btree (chain_id, created_at DESC, id DESC)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_published_media_pkey ON public.prompt_chain_published_media USING btree (id)</code>
- <code>CREATE INDEX prompt_chain_output_media_refs_idx ON public.prompt_chain_run_steps USING gin (media)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_run_steps_pkey ON public.prompt_chain_run_steps USING btree (id)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_run_steps_run_id_position_key ON public.prompt_chain_run_steps USING btree (run_id, "position")</code>
- <code>CREATE INDEX prompt_chain_input_media_refs_idx ON public.prompt_chain_runs USING gin (input_media)</code>
- <code>CREATE INDEX prompt_chain_runs_chain_idx ON public.prompt_chain_runs USING btree (chain_id, created_at DESC)</code>
- <code>CREATE INDEX prompt_chain_runs_created_idx ON public.prompt_chain_runs USING btree (created_at DESC)</code>
- <code>CREATE INDEX prompt_chain_runs_creator_idx ON public.prompt_chain_runs USING btree (created_by)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_runs_pkey ON public.prompt_chain_runs USING btree (id)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_steps_chain_id_position_key ON public.prompt_chain_steps USING btree (chain_id, "position")</code>
- <code>CREATE INDEX prompt_chain_steps_model_idx ON public.prompt_chain_steps USING btree (model_id)</code>
- <code>CREATE UNIQUE INDEX prompt_chain_steps_pkey ON public.prompt_chain_steps USING btree (id)</code>
- <code>CREATE INDEX prompt_chains_creator_idx ON public.prompt_chains USING btree (created_by)</code>
- <code>CREATE UNIQUE INDEX prompt_chains_pkey ON public.prompt_chains USING btree (id)</code>
- <code>CREATE INDEX prompt_chains_updated_idx ON public.prompt_chains USING btree (updated_at DESC)</code>
- <code>CREATE UNIQUE INDEX signup_domain_settings_pkey ON public.signup_domain_settings USING btree (singleton)</code>
- <code>CREATE UNIQUE INDEX whitelisted_signup_emails_email_key ON public.whitelisted_signup_emails USING btree (email)</code>
- <code>CREATE UNIQUE INDEX whitelisted_signup_emails_pkey ON public.whitelisted_signup_emails USING btree (id)</code>

### Grants and row-level security

Grants allow operations; RLS and function checks still decide which rows are accessible. A table-level SELECT value of “—” does not rule out SELECT on individual columns. In particular, public profile/caption/comment projections rely on column grants. Avoid `select('*')` on those tables.

| Table | anon table grants | authenticated table grants |
| --- | --- | --- |
| <code>private.caption_publication_receipts</code> | — | — |
| <code>private.saved_image_grants</code> | — | — |
| <code>public.ai_caption_chain_runs</code> | — | SELECT |
| <code>public.ai_caption_prompt_chain_steps</code> | — | — |
| <code>public.ai_caption_prompt_chains</code> | — | — |
| <code>public.ai_generation_attempts</code> | — | SELECT |
| <code>public.ai_generations</code> | — | — |
| <code>public.ai_model_defaults</code> | — | SELECT, INSERT, UPDATE |
| <code>public.ai_models</code> | — | SELECT, INSERT, DELETE |
| <code>public.ai_prompt_templates</code> | — | SELECT, DELETE |
| <code>public.allowed_signup_domains</code> | — | SELECT, DELETE |
| <code>public.app_telemetry_events</code> | — | — |
| <code>public.caption_comment_likes</code> | — | DELETE |
| <code>public.caption_comments</code> | — | — |
| <code>public.caption_drafts</code> | — | SELECT |
| <code>public.caption_votes</code> | — | SELECT, INSERT, DELETE |
| <code>public.meme_keyword_assignments</code> | — | SELECT |
| <code>public.meme_keywords</code> | — | SELECT |
| <code>public.posts</code> | — | SELECT |
| <code>public.profiles</code> | — | — |
| <code>public.prompt_chain_assignments</code> | — | SELECT, INSERT, UPDATE, DELETE |
| <code>public.prompt_chain_caption_media</code> | — | SELECT |
| <code>public.prompt_chain_published_media</code> | — | SELECT |
| <code>public.prompt_chain_run_steps</code> | — | SELECT, INSERT, UPDATE, DELETE |
| <code>public.prompt_chain_runs</code> | — | SELECT, INSERT, UPDATE, DELETE |
| <code>public.prompt_chain_steps</code> | — | SELECT, INSERT, UPDATE, DELETE |
| <code>public.prompt_chains</code> | — | SELECT, INSERT, UPDATE, DELETE |
| <code>public.signup_domain_settings</code> | — | SELECT |
| <code>public.whitelisted_signup_emails</code> | — | SELECT, DELETE |

Column-specific grants are additive to table grants. In the following verified PostgreSQL ACL entries, `r = SELECT`, `a = INSERT`, `w = UPDATE`; `/postgres` identifies the grantor. These entries describe privileges, not example data.

| Table.column | Explicit column ACL |
| --- | --- |
| <code>public.ai_generations.id</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.ai_generations.user_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.ai_generations.situation</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.ai_generations.prompt</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.ai_generations.caption</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.ai_generations.style</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.ai_generations.model</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.ai_generations.created_at</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.ai_generations.image_path</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.ai_models.encrypted_api_key</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.ai_prompt_templates.name</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.ai_prompt_templates.prompt_template</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.ai_prompt_templates.created_by</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.ai_prompt_templates.updated_at</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.allowed_signup_domains.domain</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.caption_comment_likes.comment_id</code> | <code>{authenticated=ar/postgres}</code> |
| <code>public.caption_comment_likes.user_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_comments.id</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.caption_comments.generation_id</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.caption_comments.user_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_comments.content</code> | <code>{anon=r/postgres,authenticated=ar/postgres}</code> |
| <code>public.caption_comments.created_at</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.caption_drafts.user_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.image_path</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.prompt</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.model</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.style</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.captions</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.caption_drafts.edit_revision</code> | <code>{authenticated=r/postgres}</code> |
| <code>public.caption_votes.user_id</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.caption_votes.generation_id</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.caption_votes.value</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.profiles.profile_image</code> | <code>{authenticated=rw/postgres,anon=r/postgres}</code> |
| <code>public.profiles.bio</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.profiles.website</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.profiles.created_at</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.profiles.updated_at</code> | <code>{authenticated=arw/postgres,anon=r/postgres}</code> |
| <code>public.profiles.user_id</code> | <code>{authenticated=ar/postgres,anon=r/postgres}</code> |
| <code>public.profiles.username</code> | <code>{anon=r/postgres,authenticated=r/postgres}</code> |
| <code>public.profiles.f_name</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.profiles.l_name</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.profiles.address</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.profiles.email</code> | <code>{authenticated=aw/postgres}</code> |
| <code>public.profiles.role</code> | <code>{authenticated=r/postgres}</code> |
| <code>public.profiles.is_superadmin</code> | <code>{authenticated=r/postgres}</code> |
| <code>public.prompt_chain_caption_media.chain_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.prompt_chain_caption_media.chain_name</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.prompt_chain_caption_media.chain_revision</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.prompt_chain_caption_media.caption_draft_id</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.prompt_chain_caption_media.created_by</code> | <code>{authenticated=a/postgres}</code> |
| <code>public.signup_domain_settings.restrict_signup</code> | <code>{authenticated=w/postgres}</code> |
| <code>public.whitelisted_signup_emails.email</code> | <code>{authenticated=aw/postgres}</code> |

Policies below are the exact catalog predicates. Permissive policies combine with OR; restrictive policies combine with AND. An EXECUTE or table grant is not permission for an agent to perform a write.

| Table | Policy / mode | Operation / roles | USING | WITH CHECK |
| --- | --- | --- | --- | --- |
| <code>public.meme_keyword_assignments</code> | <code>meme_keyword_assignments_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((( SELECT auth.uid() AS uid) IS NOT NULL) AND ( SELECT is_admin() AS is_admin))</code> | — |
| <code>public.meme_keywords</code> | <code>meme_keywords_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((( SELECT auth.uid() AS uid) IS NOT NULL) AND ( SELECT is_admin() AS is_admin))</code> | — |
| <code>private.saved_image_grants</code> | <code>saved_image_grants_admin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.ai_caption_chain_runs</code> | <code>ai_caption_chain_runs_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT is_admin() AS is_admin) AND (surface &lt;&gt; 'prompt_studio'::text))</code> | — |
| <code>public.ai_caption_chain_runs</code> | <code>caption_responses_prompt_studio_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | — |
| <code>public.ai_generation_attempts</code> | <code>caption_attempts_read_self</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.ai_generations</code> | <code>ai_generations_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((( SELECT auth.uid() AS uid) = user_id) AND ((image_path IS NULL) OR (((storage.foldername(image_path))[1] = (( SELECT auth.uid() AS uid))::text) AND (array_length(storage.foldername(image_path), 1) = 1) AND (storage.extension(image_path) = ANY (ARRAY['jpg'::text, 'png'::text, 'webp'::text])))))</code> |
| <code>public.ai_generations</code> | <code>ai_generations_read</code> / PERMISSIVE | SELECT / <code>anon</code>, <code>authenticated</code> | <code>true</code> | — |
| <code>public.ai_model_defaults</code> | <code>Admins can change app model defaults</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.ai_model_defaults</code> | <code>Admins can create app model defaults</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.ai_model_defaults</code> | <code>Signed-in users can read app model defaults</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) IS NOT NULL)</code> | — |
| <code>public.ai_models</code> | <code>Admins can add AI models</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.ai_models</code> | <code>Admins can delete AI models</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.ai_models</code> | <code>Admins can rotate model API keys</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.ai_models</code> | <code>Signed-in users can choose AI models</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) IS NOT NULL)</code> | — |
| <code>public.ai_prompt_templates</code> | <code>ai_prompt_templates_delete_inactive_admin</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>(( SELECT is_admin() AS is_admin) AND (NOT is_active))</code> | — |
| <code>public.ai_prompt_templates</code> | <code>ai_prompt_templates_insert_admin</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT is_admin() AS is_admin) AND (created_by = ( SELECT auth.uid() AS uid)) AND (NOT is_active))</code> |
| <code>public.ai_prompt_templates</code> | <code>ai_prompt_templates_read_active_or_admin</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(is_active OR ( SELECT is_admin() AS is_admin))</code> | — |
| <code>public.ai_prompt_templates</code> | <code>ai_prompt_templates_update_admin</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.allowed_signup_domains</code> | <code>allowed_signup_domains_admin_delete</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.allowed_signup_domains</code> | <code>allowed_signup_domains_admin_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.allowed_signup_domains</code> | <code>allowed_signup_domains_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.allowed_signup_domains</code> | <code>allowed_signup_domains_admin_update</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.caption_comment_likes</code> | <code>caption_comment_likes_delete_self</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.caption_comment_likes</code> | <code>caption_comment_likes_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.caption_comment_likes</code> | <code>caption_comment_likes_read_self</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.caption_comments</code> | <code>caption_comments_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.caption_comments</code> | <code>caption_comments_read_all</code> / PERMISSIVE | SELECT / <code>anon</code>, <code>authenticated</code> | <code>true</code> | — |
| <code>public.caption_drafts</code> | <code>caption_drafts_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((( SELECT auth.uid() AS uid) = user_id) AND private.can_use_caption_image(image_path))</code> |
| <code>public.caption_drafts</code> | <code>caption_drafts_prompt_studio_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | — |
| <code>public.caption_drafts</code> | <code>caption_drafts_read_self</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.caption_votes</code> | <code>caption_votes_delete_self</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.caption_votes</code> | <code>caption_votes_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.caption_votes</code> | <code>caption_votes_read_self</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | — |
| <code>public.caption_votes</code> | <code>caption_votes_update_self</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.posts</code> | <code>posts_read_authenticated</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>true</code> | — |
| <code>public.profiles</code> | <code>profiles_insert_self</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.profiles</code> | <code>profiles_read_authenticated</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>true</code> | — |
| <code>public.profiles</code> | <code>profiles_read_public</code> / PERMISSIVE | SELECT / <code>anon</code>, <code>authenticated</code> | <code>true</code> | — |
| <code>public.profiles</code> | <code>profiles_update_self</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> | <code>(( SELECT auth.uid() AS uid) = user_id)</code> |
| <code>public.prompt_chain_assignments</code> | <code>prompt_chain_assignments_superadmin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> |
| <code>public.prompt_chain_caption_media</code> | <code>prompt_chain_caption_media_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>(( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin) AND (created_by = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1 FROM caption_drafts d WHERE ((d.id = prompt_chain_caption_media.caption_draft_id) AND (d.user_id = ( SELECT auth.uid() AS uid))))))</code> |
| <code>public.prompt_chain_caption_media</code> | <code>prompt_chain_caption_media_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | — |
| <code>public.prompt_chain_published_media</code> | <code>prompt_chain_published_media_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | — |
| <code>public.prompt_chain_run_steps</code> | <code>prompt_chain_outputs_superadmin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> |
| <code>public.prompt_chain_runs</code> | <code>prompt_chain_runs_superadmin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> |
| <code>public.prompt_chain_steps</code> | <code>prompt_chain_steps_superadmin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> |
| <code>public.prompt_chains</code> | <code>prompt_chains_superadmin</code> / PERMISSIVE | ALL / <code>authenticated</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> | <code>( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin)</code> |
| <code>public.signup_domain_settings</code> | <code>signup_domain_settings_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.signup_domain_settings</code> | <code>signup_domain_settings_admin_update</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.whitelisted_signup_emails</code> | <code>whitelisted_signup_emails_admin_delete</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.whitelisted_signup_emails</code> | <code>whitelisted_signup_emails_admin_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>public.whitelisted_signup_emails</code> | <code>whitelisted_signup_emails_admin_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | — |
| <code>public.whitelisted_signup_emails</code> | <code>whitelisted_signup_emails_admin_update</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>( SELECT is_admin() AS is_admin)</code> | <code>( SELECT is_admin() AS is_admin)</code> |
| <code>storage.objects</code> | <code>Give anon users access to JPG images in folder qzf2z0_0</code> / PERMISSIVE | SELECT / <code>public</code> | <code>((bucket_id = 'profile pictures'::text) AND (storage.extension(name) = 'jpg'::text) AND (lower((storage.foldername(name))[1]) = 'public'::text) AND (auth.role() = 'anon'::text))</code> | — |
| <code>storage.objects</code> | <code>admin_images_delete</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND ( SELECT is_admin() AS is_admin))</code> | — |
| <code>storage.objects</code> | <code>admin_images_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND ( SELECT is_admin() AS is_admin) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (array_length(storage.foldername(name), 1) = 1) AND (storage.extension(name) = ANY (ARRAY['jpg'::text, 'png'::text, 'webp'::text])))</code> |
| <code>storage.objects</code> | <code>admin_images_preserve_location</code> / RESTRICTIVE | UPDATE / <code>authenticated</code> | — | <code>((NOT ( SELECT is_admin() AS is_admin)) OR private.admin_storage_location_unchanged(id, bucket_id, name))</code> |
| <code>storage.objects</code> | <code>admin_images_protect_references</code> / RESTRICTIVE | DELETE / <code>authenticated</code> | <code>((NOT ( SELECT is_admin() AS is_admin)) OR (bucket_id &lt;&gt; ALL (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) OR (private.admin_image_reference_count(bucket_id, name) = 0))</code> | — |
| <code>storage.objects</code> | <code>admin_images_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND ( SELECT is_admin() AS is_admin))</code> | — |
| <code>storage.objects</code> | <code>admin_images_update</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND ( SELECT is_admin() AS is_admin))</code> | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND ( SELECT is_admin() AS is_admin))</code> |
| <code>storage.objects</code> | <code>caption_images_owner_cleanup</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>((bucket_id = 'caption-images'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (NOT (EXISTS ( SELECT 1 FROM ai_generations g WHERE (g.image_path = objects.name)))) AND (NOT (EXISTS ( SELECT 1 FROM caption_drafts d WHERE (d.image_path = objects.name)))))</code> | — |
| <code>storage.objects</code> | <code>caption_images_owner_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((bucket_id = 'caption-images'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text) AND (array_length(storage.foldername(name), 1) = 1) AND (storage.extension(name) = ANY (ARRAY['jpg'::text, 'png'::text, 'webp'::text])))</code> |
| <code>storage.objects</code> | <code>caption_images_owner_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = 'caption-images'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))</code> | — |
| <code>storage.objects</code> | <code>caption_images_prompt_studio_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = 'caption-images'::text) AND ( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin))</code> | — |
| <code>storage.objects</code> | <code>caption_images_read_own_drafts</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = 'caption-images'::text) AND (EXISTS ( SELECT 1 FROM caption_drafts d WHERE ((d.user_id = ( SELECT auth.uid() AS uid)) AND (d.image_path = objects.name)))))</code> | — |
| <code>storage.objects</code> | <code>caption_images_read_published</code> / PERMISSIVE | SELECT / <code>anon</code>, <code>authenticated</code> | <code>((bucket_id = 'caption-images'::text) AND (EXISTS ( SELECT 1 FROM ai_generations g WHERE (g.image_path = objects.name))))</code> | — |
| <code>storage.objects</code> | <code>profile_photos_owner_delete</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>((bucket_id = 'profile-photos'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))</code> | — |
| <code>storage.objects</code> | <code>profile_photos_owner_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((bucket_id = 'profile-photos'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))</code> |
| <code>storage.objects</code> | <code>profile_photos_owner_update</code> / PERMISSIVE | UPDATE / <code>authenticated</code> | <code>((bucket_id = 'profile-photos'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))</code> | <code>((bucket_id = 'profile-photos'::text) AND ((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))</code> |
| <code>storage.objects</code> | <code>profile_photos_public_read</code> / PERMISSIVE | SELECT / <code>public</code> | <code>(bucket_id = 'profile-photos'::text)</code> | — |
| <code>storage.objects</code> | <code>prompt_studio_media_delete</code> / PERMISSIVE | DELETE / <code>authenticated</code> | <code>((bucket_id = 'prompt-chain-media'::text) AND ( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin))</code> | — |
| <code>storage.objects</code> | <code>prompt_studio_media_insert</code> / PERMISSIVE | INSERT / <code>authenticated</code> | — | <code>((bucket_id = 'prompt-chain-media'::text) AND ( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin))</code> |
| <code>storage.objects</code> | <code>prompt_studio_media_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = 'prompt-chain-media'::text) AND ( SELECT prompt_studio_is_superadmin() AS prompt_studio_is_superadmin))</code> | — |
| <code>storage.objects</code> | <code>saved_images_granted_read</code> / PERMISSIVE | SELECT / <code>authenticated</code> | <code>((bucket_id = ANY (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) AND private.has_saved_image_grant(id))</code> | — |
| <code>storage.objects</code> | <code>saved_images_protect_all_references</code> / RESTRICTIVE | DELETE / <code>authenticated</code> | <code>((bucket_id &lt;&gt; ALL (ARRAY['caption-images'::text, 'profile-photos'::text, 'profile pictures'::text])) OR private.saved_image_is_unused(id))</code> | — |

### Functions and RPC signatures

All public/private functions are listed, including trigger functions and legacy RPCs. Identity arguments omit defaults. “Definer” runs with the owner's privileges and requires its internal authorization checks; “invoker” uses caller privileges. EXECUTE grants below are effective role grants only: schema USAGE, RLS, column privileges, and the function body still apply. Private helpers are internal implementation details. Do not call a mutating RPC without user authorization.

| Function (identity arguments) | Returns | Security | EXECUTE granted to |
| --- | --- | --- | --- |
| <code>private.admin_delete_meme_keyword(p_id uuid, p_expected_revision integer)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.admin_reorder_meme_keywords(p_ids uuid[], p_expected_ids uuid[])</code> | <code>boolean</code> | definer | authenticated |
| <code>private.admin_save_meme_keyword(p_id uuid, p_name text, p_description text, p_active boolean, p_expected_revision integer)</code> | <code>uuid</code> | definer | authenticated |
| <code>private.admin_set_meme_keywords(p_generation_id uuid, p_keyword_ids uuid[], p_expected_keyword_ids uuid[])</code> | <code>boolean</code> | definer | authenticated |
| <code>public.admin_delete_meme_keyword(p_id uuid, p_expected_revision integer)</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.admin_reorder_meme_keywords(p_ids uuid[], p_expected_ids uuid[])</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.admin_save_meme_keyword(p_id uuid, p_name text, p_description text, p_active boolean, p_expected_revision integer)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.admin_set_meme_keywords(p_generation_id uuid, p_keyword_ids uuid[], p_expected_keyword_ids uuid[])</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.admin_list_keyword_memes(p_keyword_id uuid, p_offset integer)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.admin_list_meme_keywords()</code> | <code>jsonb</code> | invoker | authenticated |
| <code>private.admin_delete_linked_caption(p_image_id uuid, p_caption_id uuid)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.admin_delete_linked_draft(p_image_id uuid, p_draft_id uuid)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.admin_image_linked_records(p_image_id uuid, p_offset integer)</code> | <code>jsonb</code> | definer | authenticated |
| <code>private.admin_image_reference_count(p_bucket text, p_name text)</code> | <code>bigint</code> | definer | authenticated |
| <code>private.admin_relink_saved_image(p_target_id uuid, p_source_id uuid)</code> | <code>jsonb</code> | definer | authenticated |
| <code>private.admin_save_linked_caption(p_image_id uuid, p_caption_id uuid, p_caption text, p_style text, p_image_path text)</code> | <code>uuid</code> | definer | authenticated |
| <code>private.admin_save_linked_draft(p_image_id uuid, p_draft_id uuid, p_captions text[], p_style text, p_image_path text)</code> | <code>uuid</code> | definer | authenticated |
| <code>private.admin_storage_images(p_bucket text, p_search text, p_offset integer, p_id uuid)</code> | <code>jsonb</code> | definer | authenticated |
| <code>private.admin_storage_location_unchanged(p_id uuid, p_bucket text, p_name text)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.can_use_caption_image(p_name text)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.caption_draft_content_key()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>private.caption_draft_daily_usage(p_user uuid)</code> | <code>bigint</code> | invoker | neither anon nor authenticated |
| <code>private.caption_draft_edit_revision()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>private.caption_generation_content_key()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>private.caption_publication_cleanup()</code> | <code>trigger</code> | definer | neither anon nor authenticated |
| <code>private.caption_publication_owner_lock()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>private.caption_result_key(p_user uuid, p_image text, p_style text, p_captions text[])</code> | <code>text</code> | invoker | authenticated |
| <code>private.has_saved_image_grant(p_id uuid)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.image_reference_matches(p_value text, p_bucket text, p_name text, p_id uuid)</code> | <code>boolean</code> | invoker | neither anon nor authenticated |
| <code>private.image_reference_total(p_bucket text, p_name text, p_id uuid)</code> | <code>bigint</code> | invoker | neither anon nor authenticated |
| <code>private.prompt_chain_run_revision()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>private.retire_published_caption_drafts(p_generation_id uuid)</code> | <code>void</code> | definer | neither anon nor authenticated |
| <code>private.saved_image_is_unused(p_id uuid)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.saved_image_visible_to(p_id uuid, p_user uuid)</code> | <code>boolean</code> | invoker | neither anon nor authenticated |
| <code>private.studio_delete_caption_draft(p_draft_id uuid, p_expected_revision integer)</code> | <code>boolean</code> | definer | authenticated |
| <code>private.studio_publish_caption_draft(p_draft_id uuid, p_choice_index integer, p_expected_revision integer)</code> | <code>uuid</code> | definer | authenticated |
| <code>private.studio_update_caption_draft(p_draft_id uuid, p_expected_revision integer, p_captions text[], p_style text, p_prompt text, p_model text, p_image_path text)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.activate_ai_prompt_template(p_prompt_id uuid)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.admin_create_image_generation(p_user_id uuid, p_caption text, p_situation text, p_style text, p_model text, p_prompt text, p_image_path text)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.admin_delete_generation(p_id uuid)</code> | <code>boolean</code> | definer | authenticated |
| <code>public.admin_delete_linked_caption(p_image_id uuid, p_caption_id uuid)</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.admin_delete_linked_draft(p_image_id uuid, p_draft_id uuid)</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.admin_get_image_linked_records(p_image_id uuid, p_offset integer)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.admin_get_storage_image(p_id uuid)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.admin_list_caption_prompt_chains()</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.admin_list_storage_images(p_bucket text, p_search text, p_offset integer)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.admin_relink_saved_image(p_target_id uuid, p_source_id uuid)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.admin_save_caption_prompt_chain(p_surface text, p_execution_mode text, p_steps jsonb)</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.admin_save_generation(p_id uuid, p_user_id uuid, p_caption text, p_situation text, p_style text, p_model text)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.admin_save_linked_caption(p_image_id uuid, p_caption_id uuid, p_caption text, p_style text, p_image_path text)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.admin_save_linked_draft(p_image_id uuid, p_draft_id uuid, p_captions text[], p_style text, p_image_path text)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.assign_prompt_chain(p_surface text, p_chain_id uuid, p_expected_chain_id uuid, p_expected_updated_at timestamp with time zone, p_revision integer)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.caption_comment_like_counts(comment_ids uuid[])</code> | <code>TABLE(comment_id uuid, likes bigint)</code> | definer | anon, authenticated |
| <code>public.caption_scores(generation_ids uuid[])</code> | <code>TABLE(generation_id uuid, score bigint)</code> | definer | anon, authenticated |
| <code>public.caption_vote_counts(generation_ids uuid[])</code> | <code>TABLE(generation_id uuid, likes bigint, dislikes bigint)</code> | definer | anon, authenticated |
| <code>public.claim_caption_attempt()</code> | <code>boolean</code> | definer | authenticated |
| <code>public.claim_prompt_chain_step(p_run_id uuid, p_retry boolean)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.delete_ai_prompt_template(p_prompt_id uuid)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.delete_prompt_chain_run(p_id uuid, p_revision integer)</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.enforce_signup_email_domain()</code> | <code>trigger</code> | definer | neither anon nor authenticated |
| <code>public.enforce_successful_caption_quota()</code> | <code>trigger</code> | definer | neither anon nor authenticated |
| <code>public.finish_prompt_chain_step(p_run_id uuid, p_token uuid, p_output jsonb)</code> | <code>void</code> | invoker | authenticated |
| <code>public.get_admin_dashboard()</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_admin_operations_metrics(p_window_hours integer)</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_admin_operations_request_page(p_window_hours integer, p_status_class text, p_method text, p_route text, p_sort_by text, p_sort_direction text, p_limit integer, p_offset integer)</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_admin_panel_caption_prompt_chain()</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_humor_project_caption_prompt_chain()</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_my_profile_details()</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_prompt_chain_for_surface(p_surface text, p_include_disabled boolean)</code> | <code>jsonb</code> | definer | authenticated |
| <code>public.get_saved_image(p_image_id uuid)</code> | <code>jsonb</code> | invoker | anon, authenticated |
| <code>public.handle_new_auth_user()</code> | <code>trigger</code> | definer | neither anon nor authenticated |
| <code>public.handle_new_user()</code> | <code>trigger</code> | definer | neither anon nor authenticated |
| <code>public.is_admin()</code> | <code>boolean</code> | definer | authenticated |
| <code>public.is_signup_email_allowed(p_email text)</code> | <code>boolean</code> | definer | anon, authenticated |
| <code>public.link_prompt_chain_caption_media(p_chain_id uuid, p_chain_name text, p_chain_revision integer, p_draft_id uuid)</code> | <code>void</code> | invoker | authenticated |
| <code>public.list_saved_images(p_bucket text, p_offset integer, p_exclude_id uuid)</code> | <code>jsonb</code> | invoker | authenticated |
| <code>public.prompt_studio_is_superadmin()</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.publish_caption_choice(draft_id uuid, choice_index integer)</code> | <code>uuid</code> | definer | authenticated |
| <code>public.ranked_caption_feed()</code> | <code>TABLE(id uuid, situation text, caption text, style text, created_at timestamp with time zone, image_path text)</code> | definer | anon, authenticated |
| <code>public.record_app_telemetry(p_route text, p_method text, p_success boolean, p_duration_ms integer, p_error_category text, p_provider_status integer, p_model text)</code> | <code>void</code> | definer | authenticated |
| <code>public.record_app_telemetry_v2(p_route text, p_method text, p_success boolean, p_duration_ms integer, p_http_status integer, p_error_category text, p_provider_status integer, p_model text)</code> | <code>void</code> | definer | authenticated |
| <code>public.record_app_telemetry_v3(p_route text, p_method text, p_success boolean, p_duration_ms integer, p_http_status integer, p_error_category text, p_provider_status integer, p_model text, p_chain_context jsonb)</code> | <code>void</code> | definer | authenticated |
| <code>public.record_caption_chain_run(p_surface text, p_status text, p_duration_ms integer, p_steps jsonb, p_failure_phase text)</code> | <code>void</code> | definer | authenticated |
| <code>public.save_caption_chain(p_surface text, p_id uuid, p_revision integer, p_name text, p_description text, p_steps jsonb)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.save_caption_draft(p_image_path text, p_prompt text, p_model text, p_style text, p_captions text[])</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.save_prompt_chain(p_id uuid, p_revision integer, p_name text, p_description text, p_steps jsonb)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.stamp_signup_domain_change()</code> | <code>trigger</code> | invoker | neither anon nor authenticated |
| <code>public.studio_delete_caption_draft(p_draft_id uuid, p_expected_revision integer)</code> | <code>boolean</code> | invoker | authenticated |
| <code>public.studio_publish_caption_draft(p_draft_id uuid, p_choice_index integer, p_expected_revision integer)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.studio_update_caption_draft(p_draft_id uuid, p_expected_revision integer, p_captions text[], p_style text, p_prompt text, p_model text, p_image_path text)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.update_prompt_chain_run(p_id uuid, p_revision integer, p_name text, p_input text, p_notes text)</code> | <code>uuid</code> | invoker | authenticated |
| <code>public.valid_caption_draft_options(options text[])</code> | <code>boolean</code> | invoker | authenticated |

### Keyword catalog seed and mutation contract

Applied reference: **`20261118015223_admin_meme_keywords`**; execution date **2026-11-17 America/New_York** (**2026-11-18 UTC**). The user approved applying the prepared setup to the current shared project `apbmaxmpvkaltywewlsh`; this scope covered the two tables, ten functions, related indexes/access controls, and eight seed catalog labels only.

The approved activation seeds only the catalog below, with `active = true`, `revision = 1`, and null initial audit-user references. Read-only verification found eight catalog entries and zero pair assignments after migration. Existing captions, drafts, images, and AI contracts were not backfilled or changed.

| Order | Keyword | AI definition |
| --- | --- | --- |
| 0 | Academics | Classes, studying, exams, and assignments. |
| 1 | Campus life | Dorms, clubs, and the everyday campus experience. |
| 2 | Food & drink | Meals, coffee, cooking, and dining. |
| 3 | Transportation | Subways, commuting, traffic, and getting around. |
| 4 | Relationships | Friends, dating, family, and social connections. |
| 5 | Work | Jobs, internships, meetings, and workplace life. |
| 6 | Money | Budgets, spending, saving, and the cost of living. |
| 7 | Everyday life | Daily routines, small frustrations, and familiar moments. |

- Every keyword operation requires a non-null `auth.uid()` and `public.is_admin()`. New functions use an empty `search_path`; only the four private mutation functions are SECURITY DEFINER. The public mutation RPCs are SECURITY INVOKER wrappers. Both read RPCs are STABLE SECURITY INVOKER and obey table RLS. Public/anon execution is revoked; authenticated execution remains guarded by the function body. Existing authenticated `USAGE` on `private` is unchanged.
- Both keyword tables grant authenticated SELECT under admin-only policies, with no anon access or direct client INSERT/UPDATE/DELETE grants. Database writes use the guarded mutation RPCs. No new triggers, Auth/Storage changes, or service-role requirement are introduced.
- `admin_list_meme_keywords()` returns the complete ordered catalog and per-keyword published-pair usage counts. `admin_list_keyword_memes()` accepts null for all published pairs or a catalog UUID (including an inactive historical keyword); offset is 0–1,000,000 and pages contain at most 12 pairs.
- `admin_save_meme_keyword()` creates when `p_id` and expected revision are null; otherwise it locks the row and compares the expected revision before editing. Names are trimmed and whitespace-normalized, definitions are trimmed, case-insensitive duplicate names are rejected, and the catalog is capped at 500 entries. Edits increment `revision` and update audit fields.
- `admin_reorder_meme_keywords()` compares the expected complete order, requires every catalog UUID exactly once, and writes zero-based order positions. Moved entries receive a new revision and audit timestamp. `admin_delete_meme_keyword()` compares the expected revision and deletes only an unused keyword; used entries must be deactivated.
- `admin_set_meme_keywords()` compares the expected prior assignment set for a published generation before replacing it with zero to four distinct catalog UUIDs. New assignments require active keywords; already-associated inactive keywords may be retained or removed. Saved associations record `source = 'admin'` and the acting admin. Tags on another generation remain independent even when the image is shared.
- All four mutation helpers take the same catalog advisory transaction lock before row locks. Stale revision/order/set comparisons raise SQLSTATE `40001`; invalid input uses `22023`, missing records `P0002`, non-admin access `42501`, and attempted deletion of a used keyword `23503`.

Read-only activation checks: under an authenticated admin JWT context, the catalog returned all eight entries, published-pair browsing returned 41 existing memes with a 12-item first page, all usage counts were zero, and the first keyword filter returned no pairs. Under authenticated non-admin synthetic claims, both listing RPCs raised `42501` and direct RLS-filtered reads exposed zero rows from either new table. These transactions used `BEGIN READ ONLY` and were rolled back without mutations. Security-advisor finding identities were unchanged (36 before/36 after), with no keyword-related findings.

### Application and Auth triggers

These are observed trigger definitions. Built-in Supabase Storage lifecycle/protection triggers are managed platform internals and omitted here. Do not remove or reconcile triggers solely from older SQL files.

- <code>CREATE TRIGGER enforce_signup_email_domain BEFORE INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION enforce_signup_email_domain()</code>
- <code>CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user()</code>
- <code>CREATE TRIGGER on_auth_user_created_profile AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_auth_user()</code>
- <code>CREATE TRIGGER ai_generations_consume_drafts AFTER INSERT ON ai_generations FOR EACH ROW EXECUTE FUNCTION private.caption_publication_cleanup()</code>
- <code>CREATE TRIGGER ai_generations_publication_lock BEFORE INSERT ON ai_generations FOR EACH ROW EXECUTE FUNCTION private.caption_publication_owner_lock()</code>
- <code>CREATE TRIGGER ai_generations_set_content_key BEFORE INSERT OR UPDATE OF user_id, image_path, style, caption ON ai_generations FOR EACH ROW EXECUTE FUNCTION private.caption_generation_content_key()</code>
- <code>CREATE TRIGGER stamp_allowed_signup_domain BEFORE INSERT OR UPDATE OF domain ON allowed_signup_domains FOR EACH ROW EXECUTE FUNCTION stamp_signup_domain_change()</code>
- <code>CREATE TRIGGER caption_drafts_edit_revision BEFORE INSERT OR UPDATE ON caption_drafts FOR EACH ROW EXECUTE FUNCTION private.caption_draft_edit_revision()</code>
- <code>CREATE TRIGGER caption_drafts_set_content_key BEFORE INSERT OR UPDATE OF user_id, image_path, style, captions ON caption_drafts FOR EACH ROW EXECUTE FUNCTION private.caption_draft_content_key()</code>
- <code>CREATE TRIGGER successful_caption_quota BEFORE INSERT ON caption_drafts FOR EACH ROW EXECUTE FUNCTION enforce_successful_caption_quota()</code>
- <code>CREATE TRIGGER prompt_chain_run_revision BEFORE INSERT OR UPDATE ON prompt_chain_runs FOR EACH ROW EXECUTE FUNCTION private.prompt_chain_run_revision()</code>
- <code>CREATE TRIGGER stamp_signup_domain_setting BEFORE UPDATE OF restrict_signup ON signup_domain_settings FOR EACH ROW EXECUTE FUNCTION stamp_signup_domain_change()</code>
- <code>CREATE TRIGGER stamp_whitelisted_signup_email BEFORE INSERT OR UPDATE OF email ON whitelisted_signup_emails FOR EACH ROW EXECUTE FUNCTION stamp_signup_domain_change()</code>

### Storage

Object identity is `(bucket_id, name)` plus the Storage object UUID used by image RPCs. New shared caption/Studio uploads use `caption-images`; older Studio objects remain in `prompt-chain-media`. An image can be referenced by multiple records and apps. Use the Storage API for authorized object mutations; do not mutate Storage bytes/metadata through SQL.

| Bucket | Public | Database size limit | Allowed MIME types |
| --- | --- | --- | --- |
| <code>caption-images</code> | no | 3145728 bytes | <code>image/jpeg</code>, <code>image/png</code>, <code>image/webp</code> |
| <code>profile pictures</code> | no | not set | <code>image/*</code> |
| <code>profile-photos</code> | yes | 5242880 bytes | <code>image/jpeg</code>, <code>image/png</code>, <code>image/webp</code>, <code>image/gif</code> |
| <code>prompt-chain-media</code> | no | 10485760 bytes | <code>image/png</code>, <code>image/jpeg</code>, <code>image/webp</code> |

Bucket limits above are live database settings. Application forms may enforce stricter limits (for example 3 MiB). Private media uses short-lived signed links; public `profile-photos` has a different visibility contract. Storage object policies are included in the RLS table above.

### Applied migration history

Live history is shown for provenance. Some older local SQL filenames/version timestamps differ from live history; SQL files are not proof that a change is applied. Never reapply them without approval and checking the target state.

| Version | Name |
| --- | --- |
| <code>20261001203142</code> | <code>create_profile_on_auth_user_insert</code> |
| <code>20261001210559</code> | <code>populate_profile_names_on_signup</code> |
| <code>20261008194701</code> | <code>ai_captions_votes_and_strict_rls</code> |
| <code>20261008201115</code> | <code>caption_image_uploads</code> |
| <code>20261008201705</code> | <code>private_caption_choices_and_publication</code> |
| <code>20261008215753</code> | <code>private_caption_persona</code> |
| <code>20261027201307</code> | <code>shared_ai_models</code> |
| <code>20261027202847</code> | <code>multi_provider_ai_models</code> |
| <code>20261027205526</code> | <code>prompt_link_models</code> |
| <code>20261027212029</code> | <code>caption_chain_failure_diagnostics</code> |
| <code>20261028020704</code> | <code>multi_style_caption_choices</code> |
| <code>20261028025444</code> | <code>admin_chain_response_history</code> |
| <code>20261028034832</code> | <code>allowed_signup_domains</code> |
| <code>20261028043743</code> | <code>whitelisted_signup_emails</code> |
| <code>20261028052530</code> | <code>admin_image_library</code> |
| <code>20261028053320</code> | <code>fix_admin_image_reference_matching</code> |
| <code>20261028055945</code> | <code>admin_image_linked_records</code> |
| <code>20261028061633</code> | <code>saved_image_selection</code> |
| <code>20261028075854</code> | <code>admin_linked_caption_management</code> |
| <code>20261028202925</code> | <code>admin_linked_draft_management</code> |
| <code>20261104192446</code> | <code>prompt_studio_superadmin_chains_and_runs</code> |
| <code>20261104230358</code> | <code>prompt_chain_shared_model_catalog</code> |
| <code>20261104233732</code> | <code>centralized_caption_chains</code> |
| <code>20261104235805</code> | <code>preserve_legacy_caption_model_guard_until_cutover</code> |
| <code>20261105003449</code> | <code>prompt_studio_application_chain_selection</code> |
| <code>20261105182453</code> | <code>unified_caption_media_storage_and_idempotent_saves</code> |
| <code>20261105183544</code> | <code>include_studio_in_shared_image_reference_tools</code> |
| <code>20261105183905</code> | <code>caption_media_chain_associations</code> |
| <code>20261105184942</code> | <code>protect_prompt_studio_response_history</code> |
| <code>20261105185059</code> | <code>block_duplicate_caption_edits</code> |
| <code>20261105185940</code> | <code>prompt_studio_caption_draft_crud</code> |
| <code>20261105191201</code> | <code>publish_shared_drafts_from_prompt_studio</code> |
| <code>20261105194242</code> | <code>consume_drafts_after_publication_across_apps</code> |
| <code>20261105194243</code> | <code>manage_general_chain_run_metadata_and_deletion</code> |
| <code>20261118015223</code> | <code>admin_meme_keywords</code> |

### Change log

| Date | Change | Verification |
| --- | --- | --- |
| 2026-11-17 | Created the shared documentation baseline. No schema, data, Auth, or Storage changes were made. | Read-only metadata from project `apbmaxmpvkaltywewlsh`; latest applied migration `20261105194243_manage_general_chain_run_metadata_and_deletion`. |
| 2026-11-17 | Applied the user-approved prepared Admin keyword setup to shared project `apbmaxmpvkaltywewlsh` (current shared environment): `meme_keywords`, `meme_keyword_assignments`, eight catalog seed rows, ten functions, indexes, admin-only RLS/grants. Migration `20261118015223_admin_meme_keywords`; source `HP_admin_panel/database/meme-keywords.sql`. Approval scope was this prepared setup only; no existing-pair backfill or AI/Personal integration. | Read-only post-apply metadata verified 29 app tables (27 public, 2 private), RLS enabled on all 29, 92 public/private functions, the new columns/keys/delete actions/indexes/policies/grants/function security and signatures, eight seeded keywords in order, zero assignments, and the applied migration record. Storage remains four buckets; no fixture-writing tests or additional data mutations were run. |
| 2026-12-01 | With explicit approval for production project `apbmaxmpvkaltywewlsh`, uploaded 16 unique images from the 24-row mock template set to private `caption-images` through the authenticated Admin `/api/images` flow. No schema migration was applied; no `ai_generations.image_path` values were changed. | Read-only Admin library queries verified all 16 objects and image-file requests returned 200 with valid JPEG/PNG bytes; each object had zero linked records. The 24 mock generation rows remain unlinked to these Storage objects. |
| 2026-12-11 | Explicitly user-approved production setup in `apbmaxmpvkaltywewlsh`: migration `20261211202734_shared_image_descriptions_and_daily_jobs`; five cache/config/job tables, two additional indexes, two read policies and nine guarded functions. Scope was schema setup only; no initial descriptions, keys, jobs, model calls, Auth or Storage-content changes. | Read-only catalogs verified columns/defaults/nullability, PK/FK/delete/check/index definitions, RLS/grants and function signatures/security; all five tables empty. Public test-only HMAC agreed between app and PostgreSQL. App/workflow rollout remains pending. |
| 2026-12-11 | At the user's explicit request, ran the image-description fill once in production `apbmaxmpvkaltywewlsh` through the existing signed-in Admin session. Data-only scope: initialize the derived signing-key configuration, save descriptions/current-image mappings and job/daily-limit records with Gemini 3.1 Flash-Lite, up to the existing 100-image daily cap. No schema, Auth/role, Storage-content, caption or publication changes. | Read-only verification: 20 descriptions, 20 current mappings covering all 20 eligible images, 20 completed jobs, 20 NY-date claims, one private configuration row; zero missing/invalid descriptions, failed jobs or processing jobs. Admin UI confirmed 20 saved/0 cached/0 failed. Daily workflow remains inactive. |
| 2026-12-12 | Applied the user-approved production source-draft setup in `apbmaxmpvkaltywewlsh`: `20261213002045_source_concept_chain_readers` then `20261213002050_shared_source_concept_drafts`. Scope: four chain readers, two protected tables, nine draft/settings RPC pairs, two private helpers and the image-reference-total extension. No assignments, accounts, sources, drafts or publications were seeded; the user chooses chains in Admin. | Read-only migration/catalog verification: both records, 25 scoped function definitions/security/search paths/grants, two RLS tables with no direct client access, six indexes and 27 constraints; zero settings/draft rows. Admin guard verified; advisors unchanged (four before/after, no new findings). Local browser worker build/mock checks pass; user-saved choices and live AI verification remain pending. Optional cloud deployment/configuration remains paused; no fixture-writing tests. |
| 2026-12-13 | Applied the explicitly user-authorized data-only rename in production project `apbmaxmpvkaltywewlsh`: change `batch-meme-model-label-2026-12-13` atomically updated exactly 24 `public.ai_generations.model` values from `mock-internet-memes-v1` to `batch meme`, guarded against changes to the inspected rows. No migration entry, schema, Auth, Storage or other data change was made. | Separate read-only verification found zero old labels, 24 new labels and 43 total memes. Every non-model field in the target cohort matched its pre-update state; votes (18), comments (3) and keyword assignments (38) were unchanged. All 24 original private `prompt.batch` markers remain intact. Historical seed-cleanup instructions and the unapplied image-relink proposal still select the old model label and must be revised before future use. |

For a subsequent authorized database change, add a dated entry with the target environment, approval scope, migration/change reference, affected objects/apps, and read-only verification result. Record proposed work separately until applied.

### Incremental live verification — image descriptions, 2026-12-11

**Target:** production project `apbmaxmpvkaltywewlsh`. **Approval scope:** the user explicitly approved the prepared image-description cache/daily-job database setup only. Applied migration **`20261211202734_shared_image_descriptions_and_daily_jobs`**, matching [local source](../HumorProject_personal/supabase/migrations/20261211202734_shared_image_descriptions_and_daily_jobs.sql); source was initially prepared as `20261211201312` and renamed to the actual recorded version. No other pending migration was applied. The original `20261208120042` cache proposal remains unexecuted and is archived outside pending migrations.

The baseline table/function counts above describe the 2026-11-17 verification, not a fresh full inventory. This increment was checked independently against live catalogs after application. It adds the following five RLS-enabled tables; all columns listed are NOT NULL unless marked nullable.

| Table | Verified columns, keys and checks |
| --- | --- |
| `public.caption_image_descriptions` | `image_hash text PRIMARY KEY`, 64 lowercase hex; `source_image_path text`, 1–2,000 characters; `description text`, trimmed length 1–10,000; `created_at timestamptz DEFAULT now()`. Description writes are first-wins by hash. |
| `public.caption_image_description_sources` | `image_id uuid PRIMARY KEY REFERENCES storage.objects(id) ON DELETE CASCADE`; `image_updated_at timestamptz`; `image_hash text REFERENCES public.caption_image_descriptions(image_hash)` with default NO ACTION; `created_at timestamptz DEFAULT now()`. One mapping per current object identity/version. |
| `private.image_description_cache_config` | `singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton)`; `signing_key text`, 64 lowercase hex. Stores only the purpose-derived cache key; no key is seeded by migration. |
| `private.image_description_daily_limits` | `job_date date PRIMARY KEY`; `attempts integer DEFAULT 0 CHECK(attempts BETWEEN 0 AND 100)`. Dates follow America/New_York. |
| `private.image_description_jobs` | `image_id uuid PRIMARY KEY REFERENCES storage.objects(id) ON DELETE CASCADE`; `image_updated_at timestamptz`; `last_attempt_day date`; `status text` restricted to processing/done/failed; nullable `token uuid`, `owner_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL`, `lease_expires_at timestamptz`. CHECK requires token/expiry for processing and both null for done/failed. |

Each primary key has its unique B-tree index. Additional B-tree indexes are `caption_image_description_sources_hash_idx(image_hash)` and partial `image_description_jobs_owner_idx(owner_user_id) WHERE owner_user_id IS NOT NULL`. No custom triggers, bucket changes or new Storage policies were installed.

Authenticated users have SELECT only on the two public tables. `caption_image_description_sources_read_current_images` requires a signed-in user and an accessible live `caption-images` Storage row with the same ID/exact update time; existing Storage RLS determines access. `caption_image_descriptions_read_current_sources` requires a visible current mapping for the requested hash. No direct client INSERT/UPDATE/DELETE grants exist. The three private tables have RLS with no policies and no client privileges: this is intentional deny-all access outside the guarded functions. The security advisor reports informational [RLS enabled without policies](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) for those private tables; no new warning-level security finding concerned this contract.

| Public RPC | Return / private counterpart / guard |
| --- | --- |
| `caption_image_description_source(p_image_path text)` | `jsonb`, STABLE SECURITY INVOKER; returns current accessible `{id,name,updatedAt}` or null under Storage RLS. |
| `configure_image_description_cache(p_signing_key text)` | `boolean`; public INVOKER → same-name private DEFINER; signed-in legacy Admin only. First derived key wins; conflicting keys return false; no overwrite/rotation endpoint. |
| `save_caption_image_description(p_payload text, p_signature text)` | `boolean`; public INVOKER → private DEFINER. Authenticated owner-folder/Admin plus HMAC of exact UTF-8 JSON required. Payload: exactly version:1/image_hash/image_path/image_updated_at/description, max 100,000 bytes; signature 64 lowercase hex. Signature is verified before parsing. Locks current Storage object FOR SHARE; stale versions return false. Inserts immutable cache text and binds current version. |
| `admin_claim_image_description()` | `jsonb`; public INVOKER → private DEFINER; legacy Admin only. Locks shared NY-date budget row, selects a missing live PNG/JPEG/WebP (1 byte–3 MiB), issues owner/token/90-second lease, and spends one of 100 global daily claims. Returns `{image_id,image_path,image_updated_at,token}` or null. Cache hits/failures/timeouts also spend claims; same version is not retried again that day. |
| `admin_finish_image_description(p_image_id uuid, p_token uuid, p_success boolean)` | `boolean`; public INVOKER → private DEFINER; legacy Admin plus matching owner/token, processing state, live lease and unchanged Storage timestamp. Success requires a current cached mapping; clears token/lease and retains attempted day. |

All nine public/private functions have `search_path = ''`; only the read lookup is STABLE and the rest are VOLATILE. All grant EXECUTE to authenticated and revoke it from PUBLIC, anon and service_role. Private configuration/signature/save/claim/completion functions recheck identity and authorization; the wrappers do not bypass those checks. No unsigned save function was installed. Missing signing configuration raises 55000, malformed payloads raise 22023 and unauthorized/bad signatures raise 42501.

All apps derive the purpose key using HKDF-SHA256 from the existing server-only `AI_MODEL_ENCRYPTION_KEY`, salt `caption-image-descriptions-v1`, info `cache-attestation`. The database receives only that derived key from an authorized Admin flow. Normal Personal users can sign through the server but cannot initialize/read configuration. Read-only application/Postgres HMAC agreement was verified with a public test-only vector; no real key appears in this documentation. Descriptions remain untrusted model content. Correcting immutable cache entries or rotating a configured key requires its own approved database scope.

**Read-only result:** migration provenance, five tables, 19 columns/types/nullability/defaults, all FK/delete/check/PK definitions, seven indexes, two SELECT policies, nine signatures/return types/security/search paths/grants and zero rows in every new table were verified. No description/backfill/model request, cache key initialization, job claim, Auth change, Storage-content write or publication was run. App code and GitHub scheduling remain local/unpublished. See [full cache/rollout contract](../HP_admin_panel/docs/image-description-cache.md).

### One-time image-description fill — verified 2026-12-11

After schema setup, the user explicitly requested a one-time execution against the same production project `apbmaxmpvkaltywewlsh`, within the previously selected 100-image daily cap. The run used the existing signed-in Admin browser session and CSRF-protected `/api/image-descriptions/run` bridge, local Admin/Prompt Studio services, and the fixed `gemini-3.1-flash-lite` description endpoint. No password login, role change, service-role key, new schema change, Storage-content mutation, caption creation or publication was performed.

This authorized data-only operation initialized the private purpose-derived cache signing key, saved **20 immutable image descriptions** and **20 current-version mappings**, and completed **20 image-description jobs**. The shared New York daily counter records **20 claims**. Read-only verification found **20 eligible images, 20 valid current mappings, zero missing descriptions, zero invalid/blank descriptions, zero failed jobs and zero processing jobs**. The Admin UI also reported `20 saved, 0 already cached, 0 failed`. No key material, image paths, image/user IDs or description text is recorded here.

The manual Images button is available in the local Admin build, reuses the existing Admin session, and stops on the first failed image. The daily GitHub workflow remains local/unpublished and was not enabled by this one-time execution. Both app builds and mocked bridge/client authorization/progress tests passed before the live run. The prior empty-table verification describes the immediate post-migration state; these counts describe the subsequent authorized fill.

### Incremental live verification — shared source drafts, 2026-12-12

**Target:** production project `apbmaxmpvkaltywewlsh`. **Approval:** the user explicitly approved the prepared source-draft database setup and background configuration. Applied only migrations **`20261213002045_source_concept_chain_readers`** and **`20261213002050_shared_source_concept_drafts`**, in that order. The local SQL files now match the actual recorded migration versions; their original prepared timestamps were `20261212233933` and `20261213000121`. No unrelated pending migration was run. This is an incremental verification; baseline inventory counts above remain historical.

Read-only catalogs verified two new RLS-enabled tables, six indexes, 27 constraints and 25 affected function definitions. Both tables deny direct SELECT and DML to anonymous, authenticated and service-role clients. No table policies grant client access. All affected functions have an empty search path. The 22 public/private Admin RPC definitions retain authenticated-only execution, private definer implementations and public invoker wrappers; the existing guard requires `auth.uid()` and `is_admin()`. The narrow image-reference helper also grants authenticated execution so image owners can receive a count without reading private draft data. The image-current helper and existing image-reference-total helper have no direct authenticated execution grant. Anonymous/service-role execution is denied throughout this increment.

All columns below are NOT NULL unless explicitly marked nullable; defaults and constraints were checked against live metadata.

| Table | Verified columns and lifecycle |
| --- | --- |
| `private.source_draft_settings` | `singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton)`; `revision integer DEFAULT 1 CHECK(revision > 0)`; nullable `article_chain_id uuid`, `event_chain_id uuid`; `auto_enabled boolean DEFAULT false`; nullable `updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL`; `updated_at timestamptz DEFAULT now()`. Enabling requires both chain selections. Chain IDs are saved references validated on save/claim, not destructive FKs to mutable Studio chains. |
| `public.source_concept_drafts` | `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`; `source_item_id uuid REFERENCES public.source_items(id) ON DELETE RESTRICT`; `source_hash text` (64 lowercase hex); object-valued `source_snapshot jsonb`, `chain_snapshot jsonb`; `chain_id uuid`; positive `chain_revision integer`; `status text` (`processing`, `draft_ready`, `published`, `failed`, `stale`, `skipped`); `attempt_count integer DEFAULT 1` (1–3); nullable `lease_token uuid`, `lease_expires_at timestamptz`; `last_attempt_at timestamptz DEFAULT now()`; `options jsonb DEFAULT '[]'` (array, 0–3 elements, at most 20,000 bytes); nullable `recommended_image_id uuid`, `model text` (trimmed 1–100), `error text` (1–700); positive `revision integer DEFAULT 1`; nullable `created_by uuid`, `claimed_by uuid`, `published_by uuid` with Auth FKs `ON DELETE SET NULL`; nullable `published_generation_id uuid REFERENCES public.ai_generations(id) ON DELETE SET NULL`; nullable `selected_index integer` (0–2), `published_style text` (`dry`, `wholesome`, `absurd`); `created_at`, `updated_at timestamptz DEFAULT now()`. Unique `(source_item_id,source_hash)`. Processing requires a token/lease; other states require no active lease expiry. Ready/published states require 1–3 options, a recommendation and model; published requires selection/style. |

The six verified indexes are the settings primary key; the draft primary key and source/hash unique index; `source_concept_drafts_status_idx(status, updated_at DESC, id DESC)`; the processing-only lease index; and the ready-only GIN options index. Source/chain/image identities retain immutable snapshots; image JSON identities are checked against current Storage versions before save/publication rather than declared Storage FKs.

| Installed Admin RPC pair | Public signature and contract |
| --- | --- |
| Concept read | `admin_get_source_concept_chain(uuid) → jsonb`; canonical saved chain plus enabled steps, requiring 1–20 text-only steps with registered model IDs. |
| Concept catalog | `admin_list_source_concept_chains() → jsonb`; compatible `{chains:[{id,name,revision}]}`. |
| Settings read | `admin_get_source_draft_settings() → jsonb`; `{revision,article_chain_id,event_chain_id,auto_enabled}`. An absent row returns revision 1/null choices/false without writing. |
| Settings save | `admin_save_source_draft_settings(integer,uuid,uuid,boolean) → jsonb`; revision-checked shared Events/Articles selections. |
| Draft list | `admin_list_source_concept_drafts(text,text,integer,uuid) → jsonb`; source/draft/history page, 20 rows, no token or audit identity disclosure. |
| Claim | `admin_claim_source_concept_draft(uuid,integer,boolean) → jsonb`; source/hash locking and a six-minute claimant/token lease. Automatic null-source claims require enabled settings and both choices; manual claims require the current source revision. |
| Finish | `admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text) → uuid`; claimant/token/source/image checks and atomic persistence of actual image/caption pairs. |
| Fail | `admin_fail_source_concept_draft(uuid,uuid,text) → void`; only the current claimant/token can mark its active attempt failed. |
| Edit | `admin_update_source_concept_draft(uuid,integer,text[]) → uuid`; shared Admin edits, expected revision, stable option count/order and image identities. |
| Publish | `admin_publish_source_concept_draft(uuid,integer,integer,text) → uuid`; explicit Admin publication, selected style, current source/image checks and repeat-safe matching selection. |
| Skip | `admin_skip_source_concept_draft(uuid,integer) → void`; source revision check, active-lease rejection and retirement from review without changing published history. |

Each public RPC has the same-name private guarded implementation. Additional scoped objects are `private.source_concept_images_current(public.source_concept_drafts)` (non-client current-version check), `private.source_concept_image_references(text,text,uuid)` (authenticated count only), and replaced `private.image_reference_total(text,text,uuid)`. The replacement preserves its six prior reference terms and adds all ready option images for the current available source hash. Superseded hashes and skipped/failed historical options release these new references; published generation images retain their ordinary protection. No Auth/Storage policies or contents were changed.

Stored option JSON is `{image_id,image_path,image_updated_at,caption,reason}`; generated options use 1–3 unique image IDs, a recommended first image, one single-line caption of at most seven words/280 Unicode characters, and bounded reasoning. Human edits allow single-line captions of at most 280 characters without the seven-word bound. Captions are distinct after NFKC/case/whitespace normalization. All Admins may review/edit/publish these shared drafts; only the active claimant may finish/fail generation. Existing legacy jobs and caption drafts are unchanged. There is no ten-draft daily cap; concurrency/retry protection is one durable source/hash record, source locks, six-minute leases and at most three claims per hash, with automatic failed/expired retries after 24 hours.

Post-apply read-only counts were **zero settings rows and zero draft rows**. No chain assignments were seeded: the user chooses and saves both chains in Admin. No model call, source import, draft, publication, Auth/role change or Storage-content write was performed by the migration application. Security advisors remained at four findings before/after with no new findings. Code/provider execution and the browser-session worker remain separate activation checks. The password-free session worker is implemented locally and passes Admin build/160 mocked tests (including eight runner checks); Studio build/172 tests also pass. It works only while an Admin tab stays open and the browser permits background work; it does not guarantee execution after browser closure or Mac sleep. The optional closed-browser cloud workflow remains unpublished and has separate deployment/default-branch/secret requirements; those credentials are not required for the local browser-session option. Full JSON/RPC behavior is also described in the [reader contract](../HP_admin_panel/docs/source-concept-chains.md) and [shared-draft contract](../HP_admin_panel/docs/source-concept-drafts.md).

Read-only runtime verification on **2026-12-12** confirmed that a fresh signed-in Admin page has enabled **Events prompt chain** and **Articles prompt chain** dropdowns and an enabled **Save prompt choices** button. Events revision 1 and News revision 2 were displayed as editable, name-preferred local selections, not saved assignments; no selection/save or AI action was performed. Opening the Events menu showed the saved Events, News and compatible local smoke-test chains. Anonymous read requests reached the installed catalog/settings/draft-list RPCs and were denied with authorization errors rather than missing-RPC errors, confirming PostgREST discovery. The signed-in page successfully read the catalog, initial settings and empty new draft list.

### Incremental live verification — source caption choices, styles and keywords, 2026-12-12

**Current contract and supersession:** this verified increment supersedes the earlier shared-source-draft increment's one-to-three option bound, singular style choice and single-publication implementation. The earlier section records its historical installation state. **Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Approval scope:** after the named production target and prepared setup were presented, the user explicitly requested enabling automatic caption styles and keywords for Admin (“enable this please”). Applied only **`20261213015814_source_concept_multiple_publications`**, then **`20261213015819_source_concept_caption_options`**. Local filenames now match recorded migration history; their original prepared versions were `20261213004522` and `20261213011022`. The already approved News revision **3** and Events revision **2** prompts were not re-saved by this activation. No unrelated pending migration was applied.

#### Receipt table and existing draft constraints

The new **`private.source_concept_publications`** table has RLS enabled, zero policies, and no direct SELECT/DML grants to anonymous, authenticated or service-role clients. Narrow guarded RPCs own access. Its six columns are:

| Column | Verified type, nullability, default and relationship |
| --- | --- |
| `draft_id` | `uuid NOT NULL`; FK to `public.source_concept_drafts(id) ON DELETE CASCADE`. |
| `choice_index` | `integer NOT NULL`; CHECK 0–8. Together with `draft_id`, forms the primary key. |
| `generation_id` | Nullable `uuid`; FK to `public.ai_generations(id) ON DELETE SET NULL`. Deleting a published result never causes it to be recreated on retry. |
| `published_style` | `text NOT NULL`; CHECK `dry`, `wholesome` or `absurd`, recorded separately for each chosen caption. |
| `published_by` | Nullable `uuid`; FK to `auth.users(id) ON DELETE SET NULL`. |
| `created_at` | `timestamptz NOT NULL DEFAULT now()`. |

No other column defaults were added. The table has six constraints (one primary key, three foreign keys and two checks) and three indexes: `source_concept_publications_pkey(draft_id,choice_index)`, `source_concept_publications_generation_idx(generation_id)` and `source_concept_publications_publisher_idx(published_by)`.

Three existing named checks on **`public.source_concept_drafts`** were widened in place: `source_concept_drafts_options_check` now requires an array of **0–9** options and `pg_column_size(options) <= 60000`; `source_concept_drafts_check1` requires **1–9** options, a recommended image and model for ready/published states; `source_concept_drafts_selected_index_check` accepts **0–8**. Its existing unique source/hash key, columns/defaults, relationships, indexes and RLS/direct-grant boundaries are preserved. No row backfill or reset was executed.

#### JSON, validation and editing

New classified options are exactly `{image_id,image_path,image_updated_at,caption,reason,style,keyword_ids}`. Older five-key `{image_id,image_path,image_updated_at,caption,reason}` finalization remains compatible; each finished array must consistently use one format. A draft permits at most **three distinct images and three captions per image**. Repeated image IDs must carry the exact same path and update-timestamp string. Original flat order/indices remain stable. All captions are distinct after NFKC/case/whitespace normalization. Generated captions stay single-line, at most seven normalized whitespace-separated words and 280 Unicode characters; reasons are 1–400 characters. Current saved image identity/path/version and the existing publisher's 200-character path plus `jpg`/`png`/`webp` constraints remain checked.

Each classified caption has one stored `dry`, `wholesome` or `absurd` style and **0–4** distinct active keyword UUIDs from the shared catalog; an empty keyword list is valid. The existing `meme-keywords:catalog` advisory lock serializes keyword validation with catalog and assignment changes. Metadata stays on the draft until explicit publication. The finalizer preserves the claimant/token/six-minute lease, source/hash/window, model and recommended-first-image checks. Human editing retains a distinct single-line 1–280-character caption per saved option, with no seven-word bound. The new metadata editor saves text and matching classification atomically with an expected revision, preserving images, versions, reasons, count and order. A failed classification/save leaves the stored draft intact. If any text changes through the older text-only editor, all style/keyword metadata is removed from the array so stale classifications cannot survive an edit; a no-op keeps it.

#### Installed RPCs and internal functions

Six public-invoker/private-guarded implementation pairs are installed:

| Public RPC signature | Verified return and behavior |
| --- | --- |
| `admin_get_source_draft_capabilities()` | `jsonb`: `{caption_options_per_image:3,max_images:3,max_options:9,caption_metadata:true}`. Read before paid generation. |
| `admin_get_source_caption_metadata_context(p_job_id uuid)` | `jsonb`: `{id,revision,options,source_snapshot,chain_id,chain_revision}` for a current eligible ready draft with unchanged accessible images. Uses the chain's current canonical revision for classification; original generation snapshots remain intact. No lease/audit identity is returned. |
| `admin_update_source_concept_draft_metadata(p_job_id uuid,p_expected_revision integer,p_captions text[],p_metadata jsonb)` | `uuid`; positional `p_metadata` is exactly one `{style,keyword_ids}` object per saved option, with guarded optimistic text/metadata persistence. |
| `admin_publish_source_concept_choices_auto(p_job_id uuid,p_expected_revision integer,p_choice_indices integer[])` | `uuid[]`; publishes 1–9 distinct existing option indices using each selected option's stored style and keyword IDs. No client style is accepted. |
| `admin_publish_source_concept_choices(p_job_id uuid,p_expected_revision integer,p_choice_indices integer[],p_style text default 'dry')` | `uuid[]`; compatible four-argument wrapper now delegates to automatic classification-based publication. Its style argument cannot override the saved metadata. |
| `admin_get_source_concept_publications(p_job_ids uuid[])` | `jsonb`: `{publications:[{draft_id,choice_index,generation_id,published_style}]}` for 0–20 unique draft IDs, at most 180 receipts. Nullable generation IDs remain null. Includes virtual receipts for old single publications without a backfill. |

Fourteen functions are new and four pre-existing private implementations are replaced, for **18 unique affected functions** (19 definitions across the two migrations because the private four-argument publisher is installed then delegated in the capability migration). In addition to the six pairs, the affected private implementations are `admin_publish_source_concept_draft(uuid,integer,integer,text) → uuid`, `admin_finish_source_concept_draft(uuid,uuid,jsonb,uuid,text) → uuid`, `admin_update_source_concept_draft(uuid,integer,text[]) → uuid`, `source_concept_images_current(public.source_concept_drafts) → boolean`, `source_validate_caption_metadata(jsonb) → void`, and `source_create_image_generation(text,text,text,text,text,text) → TABLE(generation_id uuid,created boolean)`.

All 18 functions have an empty search path. All six public wrappers are SECURITY INVOKER. The 12 private functions comprise 11 SECURITY DEFINER implementations and the invoker metadata validator. The capability/context/receipt read pairs plus current-image helper are STABLE (seven functions); the remainder are VOLATILE. Authenticated EXECUTE is present on 15 guarded functions and absent on the three internal current-image/metadata-validator/source-creation helpers. `PUBLIC`, anonymous and service-role execution is denied on all 18. All client-callable paths retain the existing Admin guard. No broad existing canonical publisher or Auth/Storage policy was replaced.

#### Atomic publication and verification result

Automatic publication takes catalog, owner and sorted fingerprint locks, then reserves required source/canonical-draft/generation/image rows in a consistent order with retryable contention checks. Each selected image/source/hash/revision and current active keyword set is validated before publication. The narrow source creation helper mirrors canonical Admin validation, locks and retirement behavior while reporting `created` from its own `INSERT ... RETURNING`. Reused generations are pinned with `FOR SHARE NOWAIT` to prevent concurrent legacy edits. AI keyword assignments (`source='ai'`) are inserted **only when that helper inserted a new generation**; existing/deduplicated generations, repeated requests and later Admin corrections, including an empty corrected assignment set, retain their existing tags. All selected generations, chain-media provenance, receipts and final draft state commit in one transaction. The draft's singular compatibility fields retain the first chosen result/style. Exact-selection retries return recorded IDs; different selections conflict and deleted results are not recreated.

Read-only verification on **2026-12-12 (America/New_York)** checked both recorded migrations, all 18 function definitions/signatures/security/search paths/grants, the new receipt columns/defaults/keys/delete actions/checks/indexes/RLS/client denials, and all three widened draft checks. Immediately afterward the new receipt table had **zero rows**; existing aggregate draft counts remained **33 ready / 6 failed**, and the existing **35 keyword assignments** were unchanged. This activation created no model request, classification, draft, publication, keyword assignment, seeded choice, Auth/role change or Storage-content write. It did not expand or rewrite existing caption options.

A signed-in native Chrome read of **`localhost:4300/admin/sources`** confirmed the setup warning was gone, **Assign styles and keywords** was enabled, and the saved Events revision **2** / News revision **3** selections were available. No classification or publication button was clicked. The capability read therefore works through the actual signed-in Admin application, beyond catalog inspection. Existing three security warning-group counts remained **7 / 28 / 1**; the no-policy RLS informational count increased **10 → 11** for the deliberately private, non-client receipt table. No new security warning appeared. Builds/mock tests and offline parsing remain separate from live AI/concurrency/publication evidence; those live executions were not performed by this setup.

#### Activation change-log entry

| Date / environment | Authorized scope and applied references | Read-only result and limits |
| --- | --- | --- |
| 2026-12-12 / production `apbmaxmpvkaltywewlsh` | Explicit user request to enable Admin automatic styles/keywords; applied only `20261213015814_source_concept_multiple_publications` and `20261213015819_source_concept_caption_options`. Added the private receipt table, 14 functions and three indexes; replaced four private implementations and widened three existing draft checks. | Both migration records, 18 functions, receipt contract and permissions verified; capability/UI read enabled. Existing 33 ready/6 failed drafts and 35 assignments retained, zero new receipts. No live AI, draft rewrite, publication, Auth/Storage change or fixture-writing test. |



## Verified increment — 14-day source workflow and published event footer, 2026-12-12

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Explicit approval scope:** after both prepared migrations and their public-read/deletion scope were presented, the user approved **enabling both updates**. Applied only **`20261213032244_source_queue_workflow_and_recoverable_deletion`** and **`20261213032247_published_event_sources`**. Their prepared versions were `20261213030405` and `20261213031608`; local SQL filenames now match recorded migration history. The independently proposed **`20261213021052_source_caption_choice_upgrades` remains unapplied**. This increment supersedes the older seven-day source-eligibility rule and hard three-attempt ceiling for explicit retries of unusable drafts; earlier sections retain their historical installation state.

### Source schema and availability

`public.source_items` gains nullable `deleted_at timestamptz` and `deleted_by uuid`, both without defaults. `source_items_deleted_by_fkey` references `auth.users(id)` with **ON DELETE SET NULL**. `source_items_deleted_actor_check` requires `deleted_at IS NOT NULL OR deleted_by IS NULL`: a restored/nondeleted source cannot retain an actor, while deletion survives removal of the actor account. Two partial indexes are installed: `source_items_deleted_page_idx` on `(deleted_at DESC,id DESC)` where deleted, and `source_items_deleted_by_idx` on nonnull `deleted_by`. No table, trigger, sequence, source status value or scheduler was added. Source RLS remains enabled and authenticated clients still have no direct source INSERT, UPDATE or DELETE privilege.

`private.source_is_eligible(public.source_items)` now requires an available, undeleted source and either already-published news or a future confirmed event. Timestamped news must be at or before `now()`; date-only news must be at or before the current New York date. News no longer expires solely because it is older than seven days. Confirmed events at or after the current instant remain available for explicit manual generation even more than 14 days away; past, tentative and cancelled events are unavailable. The new internal `private.source_is_auto_eligible(public.source_items)` additionally limits events to the half-open interval from now to the same **America/New_York wall time 14 calendar days later**. A start exactly at the upper horizon waits; news has no additional age limit. Only the automatic selection branch uses this narrower predicate. Existing source/hash identity, chain assignment, six-minute lease, token, source/image checks and failed-job retry schedule remain.

`source_concept_drafts_attempt_count_check` now requires a positive integer rather than `1..3`; existing counters were not reset. Automatic selection retains the **three-total-claim threshold**. Explicit Admin retries may continue only for eligible sources without a usable current draft: failed/stale/expired-processing jobs or ready jobs whose saved image is stale. Valid ready drafts and skipped jobs retain their three-attempt protection, and integer overflow is rejected. The existing two-minute browser/CLI pause between automatic generations remains an application behavior.

### Guarded queue and source lifecycle contract

The source workflow scopes **16 definitions: eight new and eight replaced**. Existing public wrapper signatures and permissions are retained unless listed as new below.

| Function or pair | Current contract |
| --- | --- |
| Private `source_is_eligible(public.source_items)` | Replaced general/manual availability helper described above. |
| Private `source_is_auto_eligible(public.source_items)` and `source_has_active_generation(uuid)` | New internal read helpers; the latter checks legacy/concept active leases and an optional independently installed caption-upgrade lease without depending on that proposal. |
| Private `admin_claim_source_concept_draft(uuid,integer,boolean)` | Automatic branch uses the 14-day predicate and existing automatic retry threshold; explicit retries retain revision/lease/chain guards. |
| Private `admin_list_source_concept_drafts(text,text,integer,uuid)` | Adds `queue` and `deleted` to `sources`, `drafts`, `history`; filters the complete set before 20-row pagination and totals. |
| Private `admin_list_source_memes(text,text,integer,uuid)` | Original legacy views remain, now excluding deleted sources. |
| Private `admin_update_source_concept_draft(uuid,integer,text[])`, `admin_update_source_meme_draft(uuid,integer,text[])`, `admin_skip_source_concept_draft(uuid,integer)`, `admin_skip_source_meme(uuid,integer)` | Existing editors/skip paths additionally reject a deleted source after locking it; prior owner, revision, source/image, caption and publication guards remain. |
| New public/private `admin_delete_source_item(uuid,integer)` and `admin_restore_source_item(uuid,integer)` | Admin-only revision-checked recoverable deletion/restoration; return the source UUID, lock source then sorted job rows, reject active generation, and increment source revision. |
| New public/private `admin_get_source_queue_capabilities()` | Returns `{version:2,event_window_days:14,article_expiry_days:null,manual_future_events:true,source_deletion:true}` independently of caption-generation capabilities. |

Queue contains manually eligible, undeleted sources without a usable current draft/publication, including active/failed/stale work and later future events. Sources blocked by current legacy ready/published/active work are excluded. All sources retains past/cancelled records for management; Drafts and History exclude tombstones. Deleted sources appears once per identity, ordered by deletion time, and exposes restore. Source items add `auto_eligible`, `deleted_at`, `can_delete`, `can_restore`; `latest_job.manual_retryable` distinguishes explicit retries from the existing automatic `retryable` threshold. Undrafted later events use `manual_ready`, and tombstones use `deleted`. No claimant token or deletion actor is exposed.

Deletion sets only the tombstone/actor and source revision/time; it preserves source identity, jobs, caption options, published generations, receipts, votes, keywords and images. Restore clears tombstone/actor while retaining the earlier available/skipped state. Existing ingestion names updated columns explicitly and never clears these flags, so re-scraping the same stable identity cannot silently revive it. Metadata, finalization and publication paths honor deleted-source availability; the added editor/skip checks protect preserved drafts until restore. The setup itself deleted/restored no source and invoked no generation/publication action.

All 16 scoped definitions have an empty search path. The three new public wrappers are invokers and their three private implementations are Admin-guarded definers. Scoped guarded RPC implementations permit authenticated execution; the three internal availability/active helpers deny client execution. **All 16 scoped definitions deny PUBLIC, anonymous and service-role execution.** Existing public legacy wrappers were not replaced; their earlier service-role EXECUTE grants remain unchanged and still lead to the existing Admin guard. No blanket denial is claimed for those unaffected wrappers. Anonymous private-schema USAGE remains absent; authenticated private-schema usage is unchanged.

### Public event attribution and Personal rendering

The seventeenth scoped definition is new `public.published_event_sources(p_generation_ids uuid[])`, returning exactly `(generation_id uuid,title text,url text)`. It is **STABLE SECURITY DEFINER**, has an empty search path and accepts a nonnull one-dimensional one-based array of **0–100 distinct nonnull UUIDs**, including an ordinary empty array. EXECUTE is granted only to `anon` and `authenticated`; PUBLIC and service-role execution are denied. It adds no schema or table access. This deliberate public projection is limited to actual existing public published-generation IDs and published event associations.

The reader joins published concept receipts and immutable source snapshots, older single-choice concept publications without receipt rows, and legacy published source-job snapshots. It excludes news/unpublished drafts and missing generations. It returns trimmed titles of 1–500 characters and original HTTPS URLs of at most 2,048 characters on the exact `events.columbia.edu` host; credentials, ports, fragments, whitespace/control characters and backslashes are rejected. Each generation/exact-URL association is distinct. If one canonical caption was published for multiple events, all distinct URLs are retained; repeated URLs use the earliest publication's title with stable tie-breakers. Mutable source edits/deletion do not erase or change an already published snapshot's attribution. No private prompt, facts, reviewer/user ID, model or token is returned.

Personal batch-loads this projection after its existing public caption reads and displays the escaped event title followed by its clickable original URL under the joke in feed/detail/appended/ranked/keyword results, expanded meme dialogs and liked memes. Links remain outside caption buttons and open with `noopener noreferrer`. Caption text, its 280-character bound, image references, publication logic, votes, keywords, fingerprints and Studio prompts are unchanged. Missing predeployment setup leaves captions usable; attribution read failures produce a nonblocking notice. No data backfill or model call is needed for existing published-event provenance.

### Read-only deployment verification and limits

On **2026-12-12 (America/New_York)**, migration history matched both actual versions. Read-only catalog verification confirmed the two nullable/no-default columns, Auth FK/SET NULL, actor check, both partial indexes, positive attempt constraint, source RLS/direct-DML denials and unchanged private-schema usage. All **17 scoped function bodies** matched the prepared definitions, including security modes, volatility, empty search paths and exact scoped ACLs. The broader verification query included unaffected legacy public wrappers; their unchanged service-role grants are distinguished above. All **13 SELECT-only synthetic eligibility cases** passed, covering old/future news, lower/upper event horizons, later manual events and deleted/skipped/cancelled/tentative/past sources. No stored fixtures were created. The post-apply source tombstone count was zero.

Local verification passed both Personal and Admin production builds, all **124 Personal tests**, the previously passing **226 Admin tests**, targeted ESLint and nonincremental TypeScript checks. The migrations performed setup only; no agent-clicked source deletion/restoration, AI generation, publication or backfill was performed. Existing authorized background workers may process the newly eligible queue as normal app activity. During the read-only Admin check, the displayed ready-event-draft count increased from 21 to 22 while the tab remained open; no generation control was clicked. This count observation does not claim a positive published-event association or a controlled provider test. Native signed-in Admin refresh displayed the 14-day rules, Deleted sources tab and Delete source control, with the old setup notice gone. No Delete/Restore/Generate/Publish control was clicked. The follow-up Needs a draft accessibility read timed out, so complete visual coverage of every workflow view is not claimed. An ordinary anonymous SDK read for 43 existing public generation IDs successfully called the installed event reader with no setup/error flag; it returned zero event associations because no existing published event associations were present. Empty-array API access also succeeded. Positive title/link output is covered by synthetic SQL and SSR tests rather than a newly published live meme. Catalog, synthetic, UI-control and mocked checks do not claim live deletion/restoration, provider or publication success.

Post-deployment project checks completed. The anonymous public-definer finding count rose from 7 to 8 and authenticated public-definer count from 28 to 29, exactly for the deliberately public three-field event reader. This is the reviewed public projection of already public published event associations; no private-schema/table access was broadened. The existing leaked-password finding count (1) and multiple-policy findings (3) were unchanged. These expected public-read notices do not indicate an unreviewed broader grant. Full contracts: [source workflow](../HP_admin_panel/docs/source-queue-workflow.md) and [published event sources](../HP_admin_panel/docs/published-event-sources.md).



## Verified increment — content reporting and Admin review, 2026-12-13

**Target/environment:** shared production Supabase project **`apbmaxmpvkaltywewlsh`**. **Approval scope:** the user replied, “implement what we talked about into database,” to the explicit request to apply the prepared production reporting/review setup. This authorized only the reviewed two private tables, ten guarded functions and supporting indexes, with no existing content or visibility changes. [Migration `20261213092349_content_reporting_and_admin_review`](../HumorProject_personal/supabase/migrations/20261213092349_content_reporting_and_admin_review.sql) was **applied and verified read-only on 2026-12-13 (America/New_York)**. The approved proposal SHA-256 was `7562d61bb3e32a884d236a95eecf882918a7815abf6037748192da68051f6317`. Unrelated pending migrations remain outside this approval.

### Installed tables and integrity

The increment adds **18 columns, 17 constraints and 11 indexes** across the two new private tables and one supporting existing-comment index. The index total includes three primary-key/unique constraint indexes and eight explicit indexes. Both private tables have RLS enabled and **zero policies by design**; direct table privileges remain limited to their PostgreSQL owner. PUBLIC, anonymous, authenticated and service-role callers have no direct table access.

| Object | Verified column and integrity contract |
| --- | --- |
| `private.content_reports` | `id uuid` primary key defaults to `gen_random_uuid()`. Nullable `reporter_id uuid` references Auth with `ON DELETE SET NULL`. Nonnull `target_type text` is `meme` or `comment`; `target_id uuid` and `generation_id uuid` are nonnull and intentionally have no content foreign key, preserving evidence after content deletion. Meme target ID must equal generation ID. |
| Report reason/evidence | Nonnull `reason text` accepts `spam`, `harassment`, `hate`, `sexual_content`, `violence`, `misinformation`, `other`. Nonnull `details text` defaults to `''` and has a 1,000-character bound. Nonnull `target_content text` is 1–1,000 characters and `meme_caption text` is 1–280 characters. Optional `image_path text` is at most 200 characters. Submission captures the actual caption/comment, trimming surrounding padding to match existing content constraints; it stores a path, never a signed URL. |
| Report lifecycle | Nonnull `status text` defaults to `needs_review` and accepts only `needs_review` or `reviewed`; nonnull `created_at timestamptz` defaults to `now()`. Nullable `reviewed_at timestamptz` and `reviewed_by uuid` record the review; the reviewer Auth foreign key uses `ON DELETE SET NULL`. Nonnull `review_note text` defaults to `''` and is limited to 1,000 characters. Open reports have no reviewer/time/note; reviewed reports require a timestamp. Unique `(reporter_id, target_type, target_id)` permits one report per caller and target, including after review. |
| `private.caption_comment_reviews` | `comment_id uuid` is the primary key and references `caption_comments(id) ON DELETE CASCADE`. Nonnull `reviewed_at timestamptz` and nullable `reviewed_by uuid` record the current check. The reviewer Auth foreign key uses `ON DELETE SET NULL`. Deleting content removes its current comment-review marker while preserving separate report evidence. |

Explicit indexes are `content_reports_open_target_idx`, `content_reports_queue_idx`, `content_reports_created_idx`, `content_reports_reporter_created_idx`, `content_reports_generation_idx`, `content_reports_reviewer_idx`, `caption_comment_reviews_reviewer_idx`, and the existing-table sort index `public.caption_comments_admin_created_idx`. Open-target and nonnull-reviewer indexes are partial as defined in the migration. Existing content policies, Auth/role configuration, publication/deletion behavior and Storage access remain unchanged.

### Guarded RPC and JSON contract

All five public functions are **SECURITY INVOKER** wrappers of private **SECURITY DEFINER** implementations. Every function uses an empty search path, returns JSONB, and grants execution only to the PostgreSQL owner and `authenticated`; PUBLIC, anonymous and service-role execution are revoked. Private implementations derive identity from `auth.uid()`; all Admin functions also require the existing `public.is_admin()` role check. Existing authenticated private-schema usage was verified and was not broadened. Both list pairs are STABLE; submission/review pairs are VOLATILE.

| Public RPC | Returned contract |
| --- | --- |
| `submit_content_report(p_target_type text, p_target_id uuid, p_reason text, p_details text default '')` | `{id, status: 'needs_review' \| 'reviewed', already_reported}` for the caller's own receipt only. No reporter identity, report details, review notes or other people's reports are exposed to Personal. |
| `admin_list_caption_comments(p_filter text default 'needs_review', p_query text default '', p_limit integer default 25, p_offset integer default 0, p_generation_id uuid default null)` | `{items, total, limit, offset, has_more}`; items contain comment/generation IDs, content/date, public author ID/username, caption/image path, `needs_review`, `open_report_count`, `reviewed_at`, `reviewed_by`. |
| `admin_review_caption_comment(p_comment_id uuid)` | `{id, reviewed_at, reviewed_by, resolved_reports}`. Marks the comment checked and resolves its currently open reports atomically. |
| `admin_list_content_reports(p_filter text default 'needs_review', p_target_type text default 'all', p_query text default '', p_limit integer default 25, p_offset integer default 0, p_generation_id uuid default null)` | `{items, total, limit, offset, has_more}`; items include report/target/generation IDs, reason/details/status/date, reporter ID/public username, evidence snapshot/image path, `target_available`, reviewer metadata and note. |
| `admin_review_content_report(p_report_id uuid, p_review_note text default '')` | `{id, status: 'reviewed', reviewed_at, reviewed_by, resolved_reports}`. Resolves current open reports for the same target and, for a current comment, records its comment review. |

List filters accept exactly `needs_review` or `all`; report target filters accept `all`, `meme` or `comment`. Limits are 1–100, offsets 0–100,000 and trimmed query length at most 200 characters. Search is case-insensitive literal substring matching, including IDs, with no wildcard interpretation. Sorting is `created_at DESC, id DESC`. The [full reporting contract](../HP_admin_panel/docs/content-reporting.md) records exact per-item JSON keys, SQL errors and application entry points.

Duplicate retries return the saved receipt before rate/target checks. New reports are limited to **ten per caller per rolling hour**, serialized with a per-caller transaction advisory lock. Submissions and reviews coordinate on the same per-target transaction advisory lock. A new other-user report after review remains open and returns its comment to Needs review. Re-reviewing an already resolved report preserves its original actor/time/note and does not resolve newer reports. A comment needs review when never checked or when any report is open. Review records an Admin check; it changes no content visibility.

### Read-only verification and limits

Post-application catalog verification confirmed migration history, all 18 columns/defaults/nullability, 17 constraints/delete actions, 11 indexes, both RLS flags, zero private-table policies and owner-only table ACLs. All ten function body MD5 hashes matched the reviewed source; argument names/defaults/JSONB results, volatility, definer/invoker placement, empty search paths and exact execution ACLs were verified. Existing `ai_generations` and `caption_comments` policies and authenticated private-schema usage remained unchanged. Initial `content_reports` and `caption_comment_reviews` counts were both **zero**. Ordinary anonymous Supabase SDK calls confirmed that both read-only Admin list RPCs are registered in the REST schema and deny anonymous access with **HTTP 401 / SQLSTATE `42501`**. No mutation RPC was invoked for this check.

Security-advisor warning counts remained unchanged: eight anonymous-executable definer findings, 29 authenticated-executable definer findings and one password-protection finding. The only advisor change was the intentional informational RLS-without-policy count from 11 to 13 for the two new private deny-all tables. These observations describe the reviewed increment, not a remediation or full re-audit of unrelated legacy findings.

Application verification before installation passed **141 Personal tests, 270 Admin tests and both production Webpack builds**, plus Personal targeted ESLint and nonincremental TypeScript checks. Offline parsing covered 46 SQL statements and five PL/pgSQL bodies. These checks and read-only catalog verification do not establish a live submission/review or real concurrency test. No live report/review, fixture, backfill, Auth mutation, Storage mutation or existing content mutation was performed. The migration/setup was the only agent-driven database write in this activation.



## Verified increment — report-driven comment review, 2026-12-13

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. Under the existing explicit production reporting/review authorization, the user clarified that a comment “only needs review when reported” and requested a single review control. [Migration `20261213094125_reported_comment_review_queue`](../HumorProject_personal/supabase/migrations/20261213094125_reported_comment_review_queue.sql) was **applied and verified read-only on 2026-12-13 (America/New_York)**. This increment **supersedes the initial unchecked-comment queue semantics** recorded in the earlier reporting migration; that earlier entry remains the historical installation record.

Only `private.admin_list_caption_comments(text, text, integer, integer, uuid)` was replaced. Its arguments/defaults, JSONB result, STABLE volatility, SECURITY DEFINER mode, empty search path and existing owner/authenticated execution ACLs remain unchanged; anonymous and service-role execution remain denied. The public invoker wrapper and all other functions are unchanged. A preimage guard required prior body MD5 `c2a88fd8bea4efcd1dcb8a11bfc43910`; the installed replacement body MD5 is `b3b24d2f329808a61ca56c5c17041ab4`.

The reader now groups report counts per comment. Each returned item adds **`report_count`**, the total historical report count, while `open_report_count` remains the pending-report count. **`needs_review` is true only when `open_report_count > 0`**. **Needs review** therefore shows only comments with open reports; **All comments** also includes never-reported and previously reviewed comments. The current Admin UI uses one **Needs review** or **Reviewed** button for reported comments and leaves the Review cell empty for a never-reported comment. The compact row, date-only list and full content/time in details are retained.

Read-only verification confirmed the migration record, exact function body, unchanged signature/security/ACLs and the new JSON field/predicate. The exact extracted reader query evaluated with its default parameters returned **two comments** in All comments, both with `report_count = 0` and `needs_review = false`; Needs review returned **zero**. This was a SELECT-only query evaluation, with no identity impersonation or mutating RPC. Reports and comment-review markers remained empty. No table, index, role, grant, stored data, Auth, Storage or content change was performed by this correction.

Security-advisor counts were unchanged: 13 informational RLS/no-policy findings, eight anonymous-definer warnings, 29 authenticated-definer warnings and one password-protection warning. **19 focused mocked Admin tests and the required production Webpack build passed**. No live report, review or fixture-writing test was performed. The [reporting contract](../HP_admin_panel/docs/content-reporting.md) records the current reader shape and UI semantics.


## Community Insights reader — applied and verified, 2026-12-13

**Target/environment:** shared production Supabase project **`apbmaxmpvkaltywewlsh`**. After the exact two-function production setup was presented, the user explicitly replied, “implemnet databaase too.” [Migration `20261213133353_community_insights_reader`](../HumorProject_personal/supabase/migrations/20261213133353_community_insights_reader.sql) was **applied and verified read-only**. Approval covered this Admin-only analytics reader and its narrow execution grants. No table, index, policy, role, stored record, Auth, Storage, model, report or publication mutation was part of this setup; unrelated pending proposals remain unapplied.

The increment adds **`public.get_admin_community_insights`** and **`private.get_admin_community_insights`**, each with `(p_window text default 'all', p_meme_filter text default 'all', p_min_votes integer default 0, p_query text default '', p_limit integer default 25, p_offset integer default 0) → jsonb`. Both are **STABLE** with empty search paths. The public wrapper is **SECURITY INVOKER**; the private implementation is **SECURITY DEFINER** and requires nonnull `auth.uid()` plus the existing legacy `is_admin()` role guard. Both ACLs grant EXECUTE only to the database owner and authenticated callers; PUBLIC, anonymous and service-role execution is denied. Existing authenticated private-schema usage, table grants and RLS are unchanged. Studio's superadmin flag does not replace the Admin role check.

Inputs accept publication windows `all|7d|30d`, meme filters `all|without_votes`, minimum votes `0|5`, a trimmed literal search of at most 200 characters, limits 1–100 and offsets 0–100,000. Invalid filters raise `22023`; unauthorized calls raise `42501`. JSON contains `generated_at`, `window`, `window_since`, `totals`, `coverage`, `featured_memes`, paged `memes`, `styles`, `topics`, `prompts` and `people`; exact nested fields are defined in the [read contract](../HP_admin_panel/docs/community-insights-data.md) and [application types](../HP_admin_panel/lib/community-insights.ts). Database meme rows contain `image_path`; the Admin adapter supplies the existing safe image URL projection and removes raw paths. Private profile details, prompt bodies, generic run inputs, credentials and report evidence are excluded.

All metrics share one statement snapshot and the complete selected meme-publication cohort, with its current votes/comments. Time windows do not claim historical vote-action activity. Votes/comments aggregate separately before joining, approval is likes ÷ votes, and zero-vote approval/empty-cohort coverage is null. Meme pagination/search/minimum votes affect only the meme list. Styles include empty groups; topics include inactive catalog entries and may overlap. Prompt feedback uses saved chain ID/name/revision and immutable source-purpose snapshots, with exact generation/chain/revision attribution deduplicated before feedback joins. Overall prompt/keyword coverage deduplicates memes; prompt-purpose groups may overlap and News/Events are not competing rankings. People counts distinct contributing accounts and their union/overlap; registered profiles remain all-time and are not visitor measurements.

Read-only post-apply verification confirmed the migration, both signatures/defaults and JSONB/STABLE modes, empty search paths, private-definer/public-invoker placement and exact ACLs. Installed body MD5 hashes match the reviewed source: private **`a04126cf380ff27015b225fabd24da12`**, public **`e0b826184774d5a2df5ad480f4176dcf`**. An ordinary anonymous Supabase SDK request reached the registered public reader and was denied with **HTTP 401 / `42501`**; no Admin app endpoint, telemetry writer or mutating RPC was invoked. Content counts remained **43 published memes, 18 current votes and three comments** before/after application. Security-advisor counts were unchanged: 13 informational RLS/no-policy notices, eight anonymous-definer warnings, 29 authenticated-definer warnings and one password-protection warning; no new finding was introduced.

Before application, eight SQL statements and the private PL/pgSQL body parsed offline. SELECT-only evaluations of the exact reader query and its filter/empty-state probes passed against existing data, and the complete output passed the new server parser. The integrated Admin suite passed **292 tests**, TypeScript passed and the required production Webpack build passed. These checks do not claim a positive signed-in browser test or concurrent-request test. No test votes/comments, fixtures, report/review actions or other data writes were performed. The [contract and verification](../HP_admin_panel/docs/community-insights-data.md) records full measurement and attribution limits.

## Columbia Now readers — applied and verified, 2026-12-13

On **2026-12-13 (America/New_York)** the user explicitly approved applying the Columbia Now migration to production Supabase project **`apbmaxmpvkaltywewlsh`**. [Migration `20261213195851_published_campus_memes`](../HumorProject_personal/supabase/migrations/20261213195851_published_campus_memes.sql) was applied, with the local filename updated from prepared version `20261213195614` to match production history. This added one private view and two read-only functions. No stored content, Auth, Storage, publication workflow, existing table privileges or RLS policy was changed.

- `private.published_campus_source_links` is a `security_invoker` view with owner-only SELECT. It projects published receipt snapshots, older published single-choice draft snapshots without receipts, and published legacy source-job snapshots. Its columns are `generation_id uuid`, `kind text`, `title text`, `url text`, `published_at timestamptz`, `job_id uuid` and `publication_path integer`. Titles and approved HTTPS source links are bounded and validated by source type. Mutable source edits do not rewrite published attribution.
- `public.published_campus_sources(uuid[])` accepts up to 100 distinct nonnull IDs and returns only `generation_id uuid`, `kind text` (`article` or `event`), `title text` and `url text` for existing published generations. It retains distinct associated links and resolves repeated titles deterministically. The installed `published_event_sources(uuid[])` remains available for older consumers.
- `public.personal_campus_caption_feed(text, uuid[], text, text, timestamptz, timestamptz, integer, integer)` returns `{id: uuid}[]` for `campus`, `news` or `events`. It applies source, existing topic/keyword, style, and inclusive post-date filters before pagination. Results are ordered by publication time (`ai_generations.created_at DESC`) then generation ID descending, with limit 1–31 and offset 0–119988.

Both functions are `STABLE SECURITY DEFINER` with empty search paths. Only `anon` and `authenticated` have caller EXECUTE. `PUBLIC` and `service_role` lack EXECUTE, and anonymous callers still lack private-schema USAGE. No private snapshot or internal identifier other than the already-public generation ID is returned.

Read-only production verification matched migration history and both deployed bodies (MD5 `c89a24244b24623ec5ae7b317ad370fc` for attribution and `4e510bdf51f498099fb8d48ddf85980d` for browse), signatures, security settings, view privileges and the unchanged event-reader body. Anonymous SDK checks at verification time returned one Campus result, one News result, zero Event results, and one source row with exactly the four public fields. Authenticated execution was verified through catalog privileges. Advisors added two expected public-definer findings for each of the anonymous and authenticated roles (8 → 10 and 29 → 31). No other advisor group changed. The migration was the only database write.

## Studio model and provider catalog — applied and verified, 2026-12-13

On **2026-12-13 (America/New_York)** the user explicitly approved the catalog setup in production Supabase project **`apbmaxmpvkaltywewlsh`** and the compatible HP Admin rollout. HP Admin production deployment `dpl_DEymRvSf3BnHKdU9MRkqzsymDE36` reached Ready before the database change. [Migration `20261213215311_studio_model_provider_crud`](../HumorProject_personal/supabase/migrations/20261213215311_studio_model_provider_crud.sql)

- `public.ai_model_providers` has `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`, `name text NOT NULL`, `provider text NOT NULL`, nullable `api_base_url text`, and `catalog_revision bigint NOT NULL DEFAULT 1`. Names must have 1–80 trimmed characters, revisions must be positive, and adapters are limited to `gemini`, `openai`, `grok`, `anthropic` and `openai_compatible`. Only the OpenAI-compatible adapter requires an HTTPS base URL of at most 500 characters. The unique `ai_model_providers_endpoint_key` index keys provider type and the endpoint, treating a null endpoint as empty text.
- `public.ai_models` adds required `provider_id uuid` with `ON DELETE RESTRICT`, backed by `ai_models_provider_id_idx`, and `catalog_revision bigint NOT NULL DEFAULT 1 CHECK (catalog_revision > 0)`. The backfill created four native providers and one provider from the existing compatible endpoint. All three existing model rows gained matching provider links. The `bind_ai_model_provider` trigger uses the private `private.bind_ai_model_provider()` definer to resolve legacy Admin inserts, validate the provider identity and increment revisions on updates. The existing direct model ACLs and policies remain in effect.
- The provider table enables RLS. Authenticated callers have SELECT through the Studio superadmin policy and the table has no direct client writes. `public.prompt_studio_mutate_model_catalog(text, text, uuid, bigint, jsonb)` delegates to a same-signature private definer. The definer checks the Studio superadmin flag, validates resource and revision, and returns safe catalog JSON or the deleted ID. The model payload accepts server-encrypted key data. Responses omit credential fields. Model identity changes and deletion require reassignment of canonical steps, legacy steps and legacy defaults using the model. Provider identity changes and deletion require removal or reassignment of linked models. The separate proposed Legacy Admin delete-guard migration remains pending.
- The existing invoker `public.save_prompt_chain(uuid, integer, text, text, jsonb)` uses `private.lock_prompt_chain_model(uuid, text)` to hold the chosen model’s identity through the save. The superadmin-guarded lookup returns only model identity fields and the save rejects stale adapter, slug or endpoint choices. The mutation pair and lock helper grant EXECUTE to authenticated callers and check authorization inside the private definer. The trigger function has owner-only direct execution. The existing save RPC retains its signature, execution grants and assignment checks. All five reviewed functions use empty search paths.

Read-only production verification confirmed the recorded migration, five provider rows, three matching model links, initial revisions of 1, and the provider RLS policy, three supporting indexes and restrictive provider foreign key. Aggregate checksums matched original model fields and credentials, canonical and legacy step rows, and legacy defaults. Existing model ACLs and foreign-key actions matched preflight. All five function bodies, modes, search paths and ACLs matched the reviewed SQL. Anonymous PostgREST probes recognized the provider table and new model columns and returned HTTP 401 with `42501`. Security advisors matched the prior baseline of three warnings and one informational finding. No live catalog mutations or fixture writes were used for verification.

## Prompt Studio cost history — applied and verified, 2026-12-13

The user explicitly approved applying [migration `20261214000922_prompt_studio_run_costs`](../HumorProject_personal/supabase/migrations/20261214000922_prompt_studio_run_costs.sql) to production project **`apbmaxmpvkaltywewlsh`**. Supabase recorded version **`20261214000922`** on **2026-12-13 (America/New_York)**. The migration was prepared as `20261214000217` and the local file matches the recorded version.

- `public.prompt_chain_run_steps.cost_attempt` is nullable `jsonb` with the implicit NULL default. `prompt_chain_run_steps_cost_attempt_check` validates `{id, position, cost}`, including a UUID ID and the output row’s zero-based position. The existing lease-guarded `public.finish_prompt_chain_step(uuid, uuid, jsonb)` saves that payload atomically with the successful output and step advancement. Existing callers can omit it.
- `public.record_caption_chain_run(text, text, integer, jsonb, text)` accepts the optional `costAttempts` array on a step in `public.ai_caption_chain_runs.steps`. It holds up to two usage entries. An empty array records that a step made no provider call. A JSON null entry records an attempt with unavailable usage. An omitted array means the historical instrumentation did not capture attempts for the step. The writer retains its signed-in caller and surface guards and forbids nonempty attempts on a step marked `not_run`.
- Both histories use the five nullable numeric fields `inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens` and `estimatedCostUsd`. Cached tokens are part of input and reasoning tokens are part of output. The private immutable invoker `private.prompt_studio_is_step_cost(jsonb)` checks the shape, token counts and numeric estimate consistency. USD estimates use configured standard provider rates where available.
- Read-only production verification matched the migration record, nullable column and default, and validated constraint. Generic outputs are protected by the existing Studio superadmin RLS policy. Caption history uses its existing two policies for legacy Admin and Studio superadmin readers. The public writers retain authenticated and service-role execution ACLs with anonymous execution denied. The new private helper grants client execution to authenticated callers only, using the existing authenticated private-schema USAGE. All three functions are owned by `postgres` and use empty search paths.

Installed body MD5s matched the reviewed SQL. The generic invoker is `61428124fb09ea0982bc250292db8d41`, the caption definer is `73632306d6597ad36225ec75700b9fe2`, and the private validator is `43e6e8294339b8823a1b70db32a37d78`. Read-only calls to the pure validator accepted a synthetic valid metric and JSON null and rejected inconsistent cached counts and extra keys. Neither history contained cost metrics at verification. The approved schema migration was the only database write. Offline parsing covered ten SQL statements and four PL/pgSQL bodies, and verification used neither fixtures nor provider calls.

<!-- END SHARED SUPABASE SNAPSHOT -->

### Personal app-specific change log

| Date | Change | Verification |
| --- | --- | --- |
| 2026-12-01 | Implemented active keyword browsing in Personal source and prepared approved read-only RPC migration `20261201151521_personal_keyword_browse`. Approval scope: active catalog fields and matching published caption IDs in shared project `apbmaxmpvkaltywewlsh`; no table access changes or data/tag writes. | Source review only; migration unapplied and live state not verified because authenticated Supabase access was unavailable. Focused search tests, TypeScript, lint, and production build passed; lint reports three existing warnings in `app/components/HumorLanding.tsx`. |

## News & Events concept chain — approved data-only save, 2026-12-11

The user explicitly approved saving **News & Events — Meme Concepts** in production project **`apbmaxmpvkaltywewlsh`**, with the additional requirement that its steps remain editable in Prompt Studio. Scope was one chain and three text-only steps, saved through the existing authenticated Studio editor and `save_prompt_chain`; execution and Admin integration were excluded. This created one `public.prompt_chains` row and three `public.prompt_chain_steps` rows. No migration, schema/RLS/grant change, Auth/Storage change, app assignment, model execution, render, draft or publication was performed.

Read-only verification confirmed chain `e7c06197-2937-435a-b8c5-b57b03d1ddab`, revision **1**, and exactly three enabled steps in order: **Extract tension and protect the facts** (1,257 prompt characters), **Match real templates and write lines** (1,783), and **Punch up, fact-check, and recommend** (2,008). Every step uses the existing registered `gemini-3.1-flash-lite` model, `include_image = false`, and `output_type = text`. The matching chain count changed from zero before the save to one afterward; all three saved prompt hashes match the local configuration snapshot. The saved chain was reopened from Studio's list: all prompt/name fields remained settable and all model selectors remained editable; the UI reported **All changes saved · Revision 1**. The marked shared schema snapshot is unchanged because this was a configuration-data change only.

Personal usage: no chain assignment, caption behavior or publication flow changed. This new standalone Studio chain has not been run or connected to Personal. Reference: [saved configuration](../prompt_chain/chains/news-events-meme-concepts.json).

## Separate News and Events chains — approved data-only save, 2026-12-12

The user's existing approval to save editable production chain configuration in **`apbmaxmpvkaltywewlsh`**, followed by the explicit request to split News and Events and complete the work, authorized this configuration-data change. The existing combined chain was updated into **News — Meme Concepts**, and a separate **Events — Meme Concepts** chain was created. This supersedes the combined name; the 2026-12-11 entry above records its earlier revision rather than a third current chain.

| Saved chain | ID | Verified revision | Enabled text steps |
| --- | --- | --- | --- |
| News — Meme Concepts | `e7c06197-2937-435a-b8c5-b57b03d1ddab` | 2 | 3 |
| Events — Meme Concepts | `7292cedc-f307-41fe-a552-7fbd62d173c0` | 1 | 3 |

News was saved through the authenticated Studio editor, retaining its three step IDs. After persistent native browser-control failures prevented the Events save, Events was created through the authorized Supabase connector in one atomic data-only operation: one `public.prompt_chains` row and three `public.prompt_chain_steps` rows, using the same existing creator by database reference. No creator identity or credential is copied into this document. Existing model configuration and duplicate-name absence were checked before insertion; no service-role key, new role/grant, RLS bypass configuration, or Auth change was introduced.

Independent read-only SQL on **2026-12-12** verified exactly two target chains, three ordered steps at positions 0/1/2 each, and all six saved prompt hashes matching the local JSON snapshots. All steps use the existing registered `gemini-3.1-flash-lite` model, are enabled, have `include_image = false`, and return text. News prompt lengths are **1,569 / 1,909 / 2,116** characters; Events lengths are **2,696 / 2,863 / 3,090**. The combined-name count is zero; these chains have zero app assignments and zero generic runs, and both retain the same creator. The News save was observed in Studio. Events was not reopened in the UI because browser control remained unavailable; its persistence and contents were verified by SQL. Both are ordinary canonical chain/step rows editable through Studio's existing controls after refreshing its list.

This operation changed chain configuration data only. No DDL/migration, schema/RLS/grant, model execution, Admin integration, rendering, draft, publication, Auth, or Storage change was performed. All three marked shared schema snapshots remain unchanged and identical.

Personal usage: this configuration split does not change Personal's chain assignment, caption generation, or publication flow. Neither chain has been run or connected to Personal. Saved configurations: [News](../prompt_chain/chains/news-meme-concepts.json), [Events](../prompt_chain/chains/events-meme-concepts.json), and [usage/verification notes](../prompt_chain/chains/README.md).

### Follow-up Chrome verification — 2026-12-12

A fresh deployed Prompt Studio tab visibly listed exactly one **News — Meme Concepts** entry and one **Events — Meme Concepts** entry, each showing three steps. Opening the saved Events entry showed **All changes saved · Revision 1**, three editable prompt/title fields and three Gemini 3.1 Flash-Lite model selectors, with Save disabled and no empty fourth-step error. Chrome was left on the refreshed saved-chain list. This supersedes the earlier limitation on observing an Events UI reopen; it was read-only UI verification, with no chain save, model run or other database mutation performed by the agent during this check.

## Shared Admin automatic source drafts — database applied, 2026-12-12

Admin selects and saves shared Events and Articles prompt-chain choices in its own settings card, then runs saved text-only Studio chains and persists one to three image/caption pairs for review. This supersedes the preview-only concept → manual image selection → separate nine-caption chain proposal. Admin opens Drafts to review by default. New shared drafts can be reviewed/edited/published by any authenticated Admin; publication remains manual. Legacy nine-caption drafts retain their original permissions and remain separate.

The installed shared-draft publisher writes the selected pair to existing `ai_generations` through the existing Admin publication operation, records reviewer/publication provenance and chain attribution, and rechecks source/hash eligibility plus exact image ID/path/update time. Personal reads the ordinary published row through its existing feed. Neither new concept chain is assigned to Personal; its normal caption generation, caption-set quota and publication flow are unchanged. No content is copied to a second Personal table.

Production migrations [20261213002045_source_concept_chain_readers](supabase/migrations/20261213002045_source_concept_chain_readers.sql) and [20261213002050_shared_source_concept_drafts](supabase/migrations/20261213002050_shared_source_concept_drafts.sql) are **applied and verified read-only**. The first installed four guarded chain-reader functions; the second installed two protected tables, nine guarded RPC pairs, two private helpers and the image-reference-total extension protecting ready concept images. Existing legacy queue functions/jobs, Auth, source imports and publication rows were not changed. The user explicitly approved the prepared production setup for project **`apbmaxmpvkaltywewlsh`**. Only the two named migrations were applied; no unrelated pending migration was run. The prepared source timestamps were `20261212233933` and `20261213000121`; local files were renamed to the actual recorded migration versions after application. The user will choose and save the Events and Articles assignments **in Admin**; the agent did not seed those choices.

Read-only post-apply verification on **2026-12-12** confirmed both recorded migrations, two RLS-enabled tables with no direct anonymous/authenticated/service-role SELECT or DML access, 25 affected function definitions with empty search paths, scoped execution grants, six indexes and 27 constraints. The 22 public/private RPC functions are executable only by authenticated callers and retain the Admin guard; public wrappers are invokers and private implementations are definers. The narrow image-reference counter is also executable by authenticated callers; the image-current helper and existing image-reference-total helper remain non-client functions. Both new tables contained zero rows immediately after setup. No chain assignments, accounts, sources, drafts, model calls, Auth/role changes, Storage-content changes or publications were created by this migration application. Security advisor findings were unchanged (four before and four after; no new findings).

The new concept service omits the unrelated ten-caption-draft allowance gate. One record per source/content hash, source locks, six-minute leases and at most three claims per hash bound work. The [worker setup](../HP_admin_panel/docs/source-draft-automation.md) provides an implemented, locally build/mock-verified password-free browser-session option; an optional five-minute cloud runner can drain available work independently of an open browser. There is no ten-draft daily cap. The database setup is installed and the password-free browser-session worker is **implemented locally**. Admin's production build and all **160 Admin tests** pass, including eight mocked session-runner tests; Studio's prior build and **172 tests** remain passing. The worker uses the existing signed-in Admin session after the user saves both chain choices, with no worker email/password, GitHub secrets or additional DDL. It mounts globally after CSRF initialization, drains serially under a Web Lock, polls every five minutes and wakes after Save. It defers refresh while captions are dirty or generation is busy, broadcasts successful progress to other tabs, and preserves normal Auth cookies without placing a new JWT in browser storage. An Admin tab must stay open and the browser must permit execution; browser closure, background throttling or Mac sleep stops a reliable execution guarantee. Enabled selectors and the installed read APIs were verified read-only in Chrome/PostgREST, but the final browser-worker UI check was blocked by `cgWindowNotFound`; no end-to-end AI run is claimed. Those zero-row counts describe the immediate post-setup state. A later read-only readiness check observed 33 ready concept drafts and six failed jobs from normal app activity; the agent did not create or rewrite those rows. Shared prompt selections are managed in Admin. The optional closed-browser cloud runner remains unpublished and paused; no remote code/workflow/environment change, live AI/draft run or publication was performed. Preflight observed 200 sources, 39 eligible (14 articles/25 events), zero legacy jobs and compatible saved chains. The marked shared snapshot contains the same verified increment as Admin and Studio; this is incremental evidence rather than a full schema re-audit. See [Admin's contract](../HP_admin_panel/datastructure.md), the [reader contract](../HP_admin_panel/docs/source-concept-chains.md) and the [shared-draft contract](../HP_admin_panel/docs/source-concept-drafts.md).


## Configuration change log — News & Events prompts, 2026-12-12

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Explicit approval:** the user stated, “can you update the prompts i give you permission,” after the production project and four prompt changes had been presented. Scope was the existing News/Events prompts only. **Change reference:** `news-events-caption-metadata-prompts-2026-12-12`; this was data-only and created no migration history entry.

One atomic, optimistic update changed four `public.prompt_chain_steps.prompt` values and advanced two `public.prompt_chains.revision` / `updated_at` values. Both chains and all six steps were locked and compared against their full pre-save configurations before writing, so a concurrent edit would have rolled back the entire update. Chain/step IDs, names/descriptions/titles, model selections, enabled/image/output flags, first extraction prompts, creator and editor permissions remain intact. The write used the authorized Supabase connector, with no JWT impersonation, Auth/role or schema change.

| Saved chain | ID | Previous → verified revision | Verified prompt lengths, steps 1/2/3 |
| --- | --- | --- | --- |
| News — Meme Concepts | `e7c06197-2937-435a-b8c5-b57b03d1ddab` | 2 → **3** | 1,569 / 6,240 / 7,579 |
| Events — Meme Concepts | `7292cedc-f307-41fe-a552-7fbd62d173c0` | 1 → **2** | 2,696 / 6,827 / 8,199 |

Independent read-only verification on **2026-12-12 (America/New_York)** matched all six saved prompt texts/hashes, positions, flags and model fields to the updated local snapshots. News hashes: `622b0e15e0b0d93593b49d431b650ca6` / `23b5aee2b0d9d4bfe70d175a3401f9fa` / `bd27136f8869670f856caec3e284f421`. Events hashes: `d05982216bbc6efa5c5ffcadadc1992a` / `91fe78e7f5fd2e49e906eec2d4fc41bd` / `659865bd1e392cc350e258b895819982`. At that prompt-only verification, both `admin_get_source_draft_capabilities()` and `admin_publish_source_concept_choices_auto(...)` were absent, confirming the prompt save itself did not apply schema setup. The later separately approved activation is recorded in the verified shared increment above. The earlier configuration snapshots are retained under [chain history](../prompt_chain/chains/history/).

The saved prompts support three alternatives per image, per-caption AI style and active-catalog keyword IDs when requested, and exact-text/image classification of existing captions. Explicit one-caption and no-metadata requests retain compatible output. One wording conflict was corrected before the save: final style/keyword instructions are conditional on `caption_metadata=true`. No live AI request, draft regeneration/classification, keyword assignment, publication, app assignment, Storage-content write, schema/RLS/grant change or unrelated data mutation was part of this operation. The marked shared schema snapshot remains unchanged and identical in all three apps.

Personal had no new generation or publication action from the prompt-only configuration save. Its feed/keyword browse contract remains unchanged after the later Admin activation, which uses those existing shared records.


## Configuration change log — seed-preserving News/Events prompts, 2026-12-12

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Approval scope:** the existing explicit user permission to update the four News/Events step 2/3 prompt texts, preserving ordinary Studio editability. **Change reference:** `news-events-seed-caption-prompts-2026-12-12` ([applied review inputs](../prompt_chain/chains/proposed/README.md)); data-only, with no migration-history entry. Four `public.prompt_chain_steps.prompt` values and the two canonical `public.prompt_chains.revision` / `updated_at` values changed under full pre-save configuration guards. All IDs, titles/models/flags, first extraction prompts and editor permissions were preserved.

| Chain | Previous → verified revision | Verified prompt lengths, steps 1/2/3 |
| --- | --- | --- |
| News — Meme Concepts | 3 → **4** | 1,569 / 7,617 / 9,058 |
| Events — Meme Concepts | 2 → **3** | 2,696 / 8,204 / 9,678 |

Independent read-only verification on **2026-12-12 (America/New_York)** matched all six saved prompt hashes, positions, models and flags against the approved change artifact and current local snapshots. News MD5s: `622b0e15e0b0d93593b49d431b650ca6` / `bf5ca98f6f814ca7b7434881d73307e7` / `a19545ba0610c1a0f2098404e6c8d562`. Events MD5s: `d05982216bbc6efa5c5ffcadadc1992a` / `1675ed94eb992b14ec7ff16a8485996a` / `d1ebb3d5e7d131ddcd7a22b7c3ba7ea9`. Earlier revisions are archived in [chain history](../prompt_chain/chains/history/).

This save ran no AI, classification, draft regeneration/upgrade, keyword assignment, publication, schema/RLS/grant, Auth or Storage-content mutation. The separate upgrade migration remains **unapplied**. All three marked verified shared schema snapshots remain unchanged and identical; this entry records the authorized configuration-data change outside that historical schema block.


## Published event title/link footer — applied and verified, 2026-12-12

**Target/environment:** production Supabase project **`apbmaxmpvkaltywewlsh`**. **Explicit approval:** the user approved **enabling both updates**, including the prepared public event-title/link projection. [Migration `20261213032247_published_event_sources`](supabase/migrations/20261213032247_published_event_sources.sql) is **applied and verified read-only**, prepared earlier as `20261213031608`. The [read-projection contract](../HP_admin_panel/docs/published-event-sources.md) and matching shared verified increment record its exact scope. The source workflow was applied independently under the same explicit approval; the caption-choice upgrade remains unapplied.

`public.published_event_sources(p_generation_ids uuid[])` is a `STABLE SECURITY DEFINER` with an empty search path, accepting 0–100 distinct nonnull IDs and returning only `generation_id`, `title`, `url`. It projects published event snapshots through multi-choice receipts, old single-choice fallback and legacy source jobs; news, unpublished drafts and missing generations are excluded. All distinct event URLs for a deduplicated generation are retained, with deterministic earliest titles for repeated URLs. Exact HTTPS Columbia Events URLs are validated; no private prompt, facts, user ID, token, model or draft options are exposed. Mutable source edits/deletion do not change retained published attribution.

The original Personal implementation batch-enriched the public caption projection across feed, direct-caption, appended/ranked/keyword results and liked memes, then displayed the escaped event title and URL. The Columbia Now implementation above uses the title as a link, labels the source, and keeps this public event reader as a fallback. Duplicate URLs render once, distinct event associations remain visible, and metadata failures preserve captions/reactions with a nonblocking notice.

Read-only verification on **2026-12-12 (America/New_York)** confirmed migration history, exact body hash, three-column result, volatility/definer mode, empty search path and execution granted only to anonymous/authenticated callers; PUBLIC/service-role execution is denied. Existing schema/table grants and RLS remain, including absent anonymous private-schema USAGE. Predeployment SELECT-only synthetic checks covered seven attribution associations, twelve unsafe URL forms and nine input-array cases without stored fixtures. Both app builds, all 124 Personal tests, targeted ESLint and Personal TypeScript pass; ordinary anonymous SDK access for 43 existing public caption IDs and for an empty array succeeded with no setup/error flag. No published event association was present in that existing data, so no positive live event footer or new publication is claimed; synthetic SQL and SSR cover positive output. Setup rewrote no caption, performed no backfill and invoked no source deletion/restoration, model or publication action.


## Operations metrics completeness — proposed, unapplied, 2026-12-12

**Proposed target/environment:** shared production Supabase project **`apbmaxmpvkaltywewlsh`**. The user requested accurate Operations measurements; this authorizes app-code work, **not a database change**. [Migration `20261213041246_operations_metrics_completeness`](../HumorProject_personal/supabase/migrations/20261213041246_operations_metrics_completeness.sql) and the [review contract](../HP_admin_panel/docs/operations-metrics-completeness.md) are prepared and **unapplied**. No production migration/event backfill/fixture, Auth or Storage change was performed. The marked verified shared snapshot remains unchanged.

The proposal adds three `app_telemetry_events` columns (`surface` and `activity`, nullable text with allowlist checks; `measurement_version`, nonnull smallint default 1), their enum/version checks, and widens the duration check to **0–3,600,000 ms**. Six new functions form three public-invoker/private-guarded-definer pairs: authenticated `record_app_telemetry_v4`, Admin-only `get_admin_operations_metrics_v2`, and Admin-only `get_admin_operations_request_page_v2`. Scoped EXECUTE excludes PUBLIC/anonymous/service-role callers. Existing table RLS/direct-DML denials, indexes, Auth/Storage access, schema usage and old RPCs remain unchanged. A narrow already-allowlisted-ingestor exception permits only its `source.ingest` request diagnostics.

Local callers are prepared for wider request/job/AI coverage, separate HTTP status and business outcome, returned-RPC-error handling, and rolling fallback to the installed v3 writer/readers. Until the named migration is separately approved/applied, fallback records retain the historical 120-second cap, unknown app/activity dimensions and caption-only AI aggregation limitations. Historical clipped timings cannot be recovered or safely attributed. The v2 reader reports these gaps rather than inventing values. Prepared SQL/PL/pgSQL parsing and SELECT-only synthetic cases are source verification; they do not establish live migration, runtime/RLS/provider success. See the contract for the exact fields, security checks and deployment sequence.


## Content reporting and Admin review — applied and verified, 2026-12-13

**Target/environment:** shared production Supabase project **`apbmaxmpvkaltywewlsh`**. After the prepared setup and target were presented, the user explicitly instructed, “implement what we talked about into database.” [Migration `20261213092349_content_reporting_and_admin_review`](../HumorProject_personal/supabase/migrations/20261213092349_content_reporting_and_admin_review.sql) was **applied and verified read-only**. This approval covered reporting/review tables, guarded functions and supporting indexes only. It did not authorize test reports or content visibility changes.

Personal adds Report controls to feed/favorite meme cards, meme details and individual comments. The server action verifies Auth and calls `submit_content_report` with a target reference, selected reason and optional details. Identity and evidence are derived server-side; a success is acknowledged only for a valid saved receipt. Personal receives no report list, reporter identity or Admin notes. The prepared app code passed its production build/tests; this database activation does not itself publish a new app deployment.

Read-only production verification on **2026-12-13 (America/New_York)** confirmed the installed two-table/ten-function contract, supporting indexes and unchanged existing content policies. Initial report/review tables were empty. Ordinary anonymous SDK requests to both read-only Admin list RPCs were registered and denied with HTTP 401 / `42501`; no mutation RPC was invoked. All function bodies and scoped ACLs matched the reviewed source; existing warning counts were unchanged and the two new private deny-all tables added only the expected informational RLS/no-policy notices. Local checks passed 141 Personal tests, 270 Admin tests and both production Webpack builds. No live report/review, fixture, backfill, Auth, Storage or existing content mutation was performed; the schema setup was the only agent-driven database write. Full details and limits are in the shared increment and reporting contract.

## Report-driven comment review — applied and verified, 2026-12-13

[Migration `20261213094125_reported_comment_review_queue`](../HumorProject_personal/supabase/migrations/20261213094125_reported_comment_review_queue.sql) is installed in production **`apbmaxmpvkaltywewlsh`** under the existing reporting/review approval and the user's report-only review clarification. The shared Admin comment reader now queues only comments with open reports. Personal submission behavior and its receipt/privacy contract are unchanged; `report_count` is an Admin reader field and is not exposed through Personal submission receipts.

Read-only verification confirmed the exact replacement body/security/ACLs, All comments = two never-reported rows and Needs review = zero, with empty report/review tables. This correction changed only the private reader function; no data or access grants changed. The shared increment records the 19 focused mocked tests, production build, verification method and limits. The initial reporting entry above remains historical; this follow-up defines current comment queue behavior.


## Shared Community Insights reader — applied and verified, 2026-12-13

After the exact production target and two-function scope were presented, the user explicitly requested database implementation. [Migration `20261213133353_community_insights_reader`](../HumorProject_personal/supabase/migrations/20261213133353_community_insights_reader.sql) is installed in production **`apbmaxmpvkaltywewlsh`**. Personal has no Community Insights UI or caller and receives no new vote-table/report access. Existing public feed, signed-in vote/comment actions and report receipts are unchanged. Its shared published memes and current feedback are measured only through the protected Admin reader.

The only setup changes are the public/private read-only function pair and scoped execution grants. Read-only verification confirmed matching body hashes, signatures/defaults, JSONB/STABLE modes, empty search paths and Admin guards/ACLs. Existing content counts and security-advisor findings were unchanged. The identical shared increment above and [full contract](../HP_admin_panel/docs/community-insights-data.md) record fields, cohort/provenance semantics, 292 passing Admin tests/build and verification limits. No fixture, data, model, Auth or Storage mutation was performed.

## Humor Project captions revision 2

The user approved applying two revised step titles and prompts in production Supabase project `apbmaxmpvkaltywewlsh` on **2026-12-13 (America/New_York)**. Configuration change `humor-project-captions-visual-grounding-2026-12-13` updated those `public.prompt_chain_steps` fields and advanced the chain's `public.prompt_chains.revision` and `updated_at`. Read-only verification confirmed **Humor Project captions** (`73503960-e8e3-4318-967f-da128ff427ff`) moved from revision **1** to **2**, matched both approved titles and prompt texts, and was still assigned only to `humor_project`. [Studio configuration record](../prompt_chain/datastructure.md#humor-project-captions-revision-2)

Personal resolves the assigned chain at generation time. **Observe the photo** produces a factual brief for a fresh image, and **Write and edit caption options** uses that brief or a cached description to generate three choices per humor style. Both paths passed mocked runner checks. The production save covered configuration data, with live caption quality still to be evaluated. [Saved chain snapshot](../prompt_chain/chains/humor-project-captions.json)
