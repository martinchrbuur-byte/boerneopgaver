# boerneopgaver (Chore Champions)

Opgavehelte is a landscape touchscreen app for children's pocket-money chores and the daily getting-ready checklist. Children choose their name, complete or undo chores, and tick their assigned morning items. The checklist carries forward each day without its checkmarks. Parents can add and edit chores, manage the checklist, and close a paid period from **Forældre**. Parent access is a simple navigation button, not a security boundary; family account login is unchanged.

The redesign starts with empty chores, checklists and earnings. It uses separate per-account local storage and the `opgavehelte_v2` cloud table; existing local data, queues and cloud tables are not migrated or deleted. To enable cloud sync, apply [`supabase/migrations/20261218000000_opgavehelte_v2.sql`](supabase/migrations/20261218000000_opgavehelte_v2.sql) in Supabase before deploying. Without that table the app keeps changes locally and reports the sync error in the parent area.

The parent area retains the existing four-digit PIN and provides a touchscreen keypad. Returning to a child view locks the parent area again.

The [legacy policy migration](supabase/migrations/20261218000001_legacy_owner_policies.sql) replaces only the identified unrestricted public policies with authenticated owner policies, without modifying legacy rows. Apply both migrations in order before deploying.

Offline edits to the morning checklist and pocket-money data can merge when the devices share a synced baseline. Automatic checklist carry-forward also merges with a completion on another device. Conflicting manual edits to the same group (including chores, earnings, periods and settings), or edits made without a shared baseline, stop sync and show a conflict in the parent area. Both copies remain intact, but there is no in-app conflict resolver: stop editing, back up each device's `opgavehelte_v2_<account-id>` local storage and the account's cloud row, and reconcile them manually before resuming sync. Signing out or clearing browser data is not a resolution and can hide or erase the local copy.

If recovery reports a damaged journal, sync remains stopped for manual review. Preserve all local storage keys with the same account prefix, including `__damaged`, `__damaged_journal`, `__before_journal_recovery`, backups and sync metadata, before attempting recovery.

The app holds an exclusive browser Web Lock per family data namespace while it is open. Another tab or window in the same browser profile is blocked from opening that namespace until the first closes. A browser without Web Locks is blocked rather than allowed to write unsafely; use a current Chromium browser in a secure context (HTTPS or localhost). Separate browser profiles and devices continue to synchronize through the cloud conflict checks.

The redesigned daily checklist retains the most recent 14 dates to keep local storage bounded; this does not remove legacy checklist data.

After one minute of inactivity the existing screensavers rotate. On the first Monday of each local month the idle screen shows **Store Legetøjsdag** instead; touching or pressing a key wakes the app. Reduced-motion settings are respected.

## Data Persistence with Supabase

This app integrates with Supabase for cloud data persistence while maintaining offline support through localStorage.

### Quick Start

1. **Get your Supabase API key:**
   - Visit: https://app.supabase.com/project/mfydufcizonxjmgyrwkj/settings/api
   - Copy the "anon public" key

2. **Set your publishable key for local browser use (choose one):**
   - **index.html runtime config (recommended):**
     Add this before the app script in `index.html`:
     ```html
     <script>
       window.SUPABASE_PUBLISHABLE_KEY = 'your_copied_key_here';
     </script>
     ```
   - **Browser storage (one-time):**
     In DevTools Console run:
     ```javascript
     localStorage.setItem('SUPABASE_PUBLISHABLE_KEY', 'your_copied_key_here');
     ```

3. **Set up the database:**
   - Follow the detailed instructions in [docs/supabase-setup.md](docs/supabase-setup.md)
   - Run the SQL migrations in your Supabase SQL Editor

### Architecture

- **Hybrid Storage**: Redesign data syncs between localStorage and the separate Supabase v2 table
- **Offline First**: App works offline using localStorage, syncs when online
- **Fallback**: If Supabase is unavailable, app uses localStorage only
- **No Data Loss**: All saves are persisted locally before attempting cloud sync

### Environment Variables

- `SUPABASE_PUBLISHABLE_KEY` - Your Supabase publishable key for the client app

See [docs/supabase-setup.md](docs/supabase-setup.md) for complete setup instructions.

## Build and Raspberry Pi app install

- Build a deployable static site with local vendored browser dependencies:
   - `npm run build`
- The output is written to `dist/` and includes the PWA manifest and service worker.
- For local browser testing, serve the app over `http://localhost` rather than opening `file://` directly.
- Raspberry Pi install and boot guidance: [docs/raspberry-pi-pwa.md](docs/raspberry-pi-pwa.md)
- Full Raspberry Pi installation walkthrough: [docs/raspberry-pi-install.md](docs/raspberry-pi-install.md)
- Raspberry Pi rollout checklist: [docs/raspberry-pi-checklist.md](docs/raspberry-pi-checklist.md)

## Token Efficiency Gates

- Generate a baseline snapshot:
   - `npm run token:baseline`
- Initialize or refresh token budgets:
   - `npm run token:budget:init`
- Inspect current estimated token footprint:
   - `npm run token:report`
- Enforce token budget gate:
   - `npm run token:gate`

## CI/CD Policy

- Pull requests targeting `main` must pass:
   - `npm test`
   - `npm run token:gate`
   - `npm run ci:secret-guard`
- Deployment to GitHub Pages runs only after a PR is merged into `main`.
- Validation now includes `npm run build` so the deployable static site stays healthy.
- Deploy workflow publishes the generated `dist/` artifact without modifying the source branch.
- Secret safety is blocking: tracked `.env` files or obvious hardcoded secrets fail CI.
