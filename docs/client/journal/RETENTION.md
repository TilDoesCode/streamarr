# RETENTION

Status: partial (feature implemented, full suites have failures)

Persist advertised provider retention and show when a release exceeds it.

## Implementation

- Provider writes validate 1–20,000 days. Explicit null clears the value and omitted
  edits preserve it. First-run configuration can seed it.
- The provider service caches the longest enabled retention, including backups.
  Writes invalidate the cached value independently of the indexer results cache.
- New release registrations persist the post date in the existing JSON. Older
  registrations with a positive stored age retain that known minimum. A legacy zero
  age without a date is unknown.
- The viewer warning and age are rendered in existing rows. The admin search and
  debug search also show the warning. Dev World uses 1,000 days and its existing
  3,000-day Tears of Steel DVD release exercises the chip.

## Verification

- Dev World in Chromium, isolated at 39350/39351. Saved, cleared and restored the
  provider field. Checked the chip text, threshold tooltip, accessible name, and equal
  card height with and without the chip at phone and large-screen widths.
- The viewer has a dark theme by design. Both OS appearance settings show that
  theme. The large web layout shares the TV shell. Native TV was not used.
- Verified that the live OpenAPI document matched the frozen spec and regenerated
  both generated TypeScript schemas.
- Web typecheck and all 332 Vitest tests passed. The focused server retention tests
  and focused client version/download tests passed.

### Screenshots

- `docs/client/screenshots/RETENTION/web-provider-light.png`
- `docs/client/screenshots/RETENTION/web-provider-dark.png`
- `docs/client/screenshots/RETENTION/client-phone-os-dark.png`
- `docs/client/screenshots/RETENTION/client-phone-os-light.png`
- `docs/client/screenshots/RETENTION/client-large-os-dark.png`
- `docs/client/screenshots/RETENTION/client-large-os-light.png`

### Full-suite diagnostics

- `dotnet build Streamarr.sln --disable-build-servers -m:2` passed. EF
  `migrations has-pending-model-changes --no-build` reported no pending changes.
- The CI Node version is 24. A second full Jest run uses Node 24.14.0. The progress
  sync fixture's November timestamps already failed against base commit
  `f2f14804` under December's system date.
- Feature commits `f85303ca`, `ba5e05fc`, `f20c7e78`, screenshot commit
  `f48291a8`. Viewer version cache implementation and client queries were untouched.

### Final results and handoff

- Full `dotnet test Streamarr.sln --no-build --disable-build-servers -m:2`:
  2,896 passed, 18 failed. Failures included FFmpeg 9.0.2 decode/HDR assertions,
  media timing and download scheduling. The final build included the merged-copy
  age fix. On that build, the focused provider/catalog/contract selection passed
  all 83 tests.
- `npm run typecheck` and `npm run lint` passed for the client. The focused
  version and download Jest selection passed 26 tests. Full
  `npx jest --maxWorkers=4` on Node 24.14.0: 3,181 passed, 83 failed across
  17 suites. The Retention test, TV version fit, version chip tests and
  localization checks passed in that run. A targeted screen rerun confirmed
  the two remaining version-screen failures also occurred on base
  `f2f14804`, as did the progress-sync fixture failure.
- Web production build, typecheck and all 332 Vitest tests passed.
- Browser capture used the existing Chrome installation through Playwright over
  its debugging pipe. The Dev World and Expo servers were stopped and the
  baseline scratch checkout was removed. The assigned worktree is left in place.
