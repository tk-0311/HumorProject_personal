# Operations telemetry coverage

Prepared application changes: **2026-12-12**, shared production target **apbmaxmpvkaltywewlsh**. This is a source contract, not verification of deployment. The separately prepared v4 database setup requires explicit production approval. No migration, backfill, live AI request or agent-created telemetry row was executed for this change.

| Boundary | Fixed route | Activity |
| --- | --- | --- |
| Generate caption options | `caption.generate` | `ai` |
| Publish chosen caption | `caption.publish` | `request` |
| Submit/remove a vote | `vote.submit` | `request` |
| Read/create/heart comments | `comments.list`, `comments.create`, `comments.like` | `request` |
| Load the next signed-in feed batch | `feed.load` | `request` |
| Save a profile | `profile.save` | `request` |
| Authenticated saved-image GET | `images.saved` | `request` |

Existing handled action outcomes keep their actual normal server-action transport status of HTTP 200, independently recording whether the operation succeeded. Outer action measurement records unexpected failures as HTTP 500 and rethrows the original error, while avoiding a second metric for an already recorded result. Caption authentication, allowance and persistence failures now use meaningful categories. The final remote-chain model remains available without inventing a provider HTTP 200.

All records identify `surface=humor_project`. The writer tries `record_app_telemetry_v4` with actual elapsed duration up to one hour, HTTP status, operation success and bounded failure diagnostics. It checks returned RPC errors and has a total 1.5-second deadline with abort support; failed telemetry never fails a product operation. Only a missing-function error permits one v3 fallback. That fallback clips duration to 120 seconds and includes diagnostic context only for a failed legacy-compatible `caption.generate` event (old surfaces, at most five links, bounded duration). Surface/activity and full slow-request timing therefore require the new database setup. Existing historical unknowns are not backfilled or guessed.

Excluded: initial rendered-page timing, anonymous feed/image traffic, OAuth/login/signup/logout, public caption-image GETs, direct client Storage/Auth calls, static assets and browser/network timings. Some validation failures occur before identity can be verified and cannot be stored by an authenticated-only writer. AI activity counts logical operations; Studio records its own distinct HTTP request on `surface=prompt_studio`. Neither figure represents provider calls, retries, token usage or costs. Profile photo uploads happen directly through Storage and are not claimed as measured server requests.

No request bodies, captions, prompts, images, user IDs, credentials, JWTs or provider error messages are recorded. Mocked tests cover writer fallback/timeouts/privacy plus handled outcomes, unexpected exceptions, deduplication and guest exclusion. The tests create no live database rows or provider calls.
