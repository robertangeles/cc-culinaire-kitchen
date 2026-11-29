# CulinAIre Kitchen — Lessons Learned

Format: Problem / Fix / Rule

---

## 1. Never use Google Drive for Node.js projects
- **Problem**: pnpm install failed repeatedly — Google Drive doesn't support symlinks, which pnpm (and npm workspaces) require for linking packages
- **Fix**: Moved project to local drive `D:\My AI Projects\cc-culinaire-kitchen\`. Install completed in 32s (vs hanging for 10+ minutes on Google Drive)
- **Rule**: Always use a local filesystem for Node.js projects. Use Git + GitHub for backup instead of cloud sync drives

---

## 2. Monorepo dotenv path requires explicit config
- **Problem**: `import "dotenv/config"` defaults to `process.cwd()`, which in a monorepo with turbo is the package directory (e.g., `packages/server`), not the root where `.env` lives
- **Fix**: Use `config({ path: "../../.env" })` from dotenv instead of `import "dotenv/config"`
- **Rule**: In monorepos, always use explicit dotenv path relative to the package

---

## 3. DB module must use lazy initialization in monorepos
- **Problem**: `db/index.ts` read `process.env.DATABASE_URL` at module load time, before dotenv had a chance to populate it (ESM import ordering)
- **Fix**: Used a Proxy to lazily initialize the DB connection on first access, so env vars are loaded by the time the DB is actually used
- **Rule**: Never read env vars at module top-level in shared modules; use lazy init or factory functions

---

## 4. Database naming conventions
- **Table names**: Always **singular** (e.g. `prompt`, not `prompts`)
- **Boolean columns**: Use `_ind` suffix (indicator) — e.g. `default_ind`
- **Timestamp columns**: Use `_dttm` suffix — e.g. `created_dttm`, `updated_dttm`
- **Foreign keys**: Always use integer FKs (e.g. `prompt_id`) instead of joining on strings — better performance and proper relational design
- **Column names**: Prefix with table name — e.g. `prompt_id`, `prompt_name`, `prompt_body`
- **Rule**: Apply these conventions to all new tables and when renaming existing columns

---

## 5. Services that depend on optional API keys must use lazy init
- **Problem**: `emailService.ts` called `new Resend(process.env.RESEND_API_KEY)` at module load time. When the env var was unset, Resend threw immediately and crashed the entire server on startup — preventing all routes (including auth) from working
- **Fix**: Lazy-initialize the Resend client inside a `getResend()` function; return `null` and skip email sending when the key isn't configured
- **Rule**: Never instantiate SDK clients at module top-level when the API key is optional. Use lazy init and degrade gracefully

---

## 6. Keep imports consistent across route files
- **Problem**: `credentials.ts` imported `requireRole` from a nonexistent `../middleware/rbac.js`, while every other route imported it from `../middleware/auth.js`. This caused `ERR_MODULE_NOT_FOUND` and crashed the server on startup
- **Fix**: Changed the import to `../middleware/auth.js` to match all other routes
- **Rule**: When adding new routes, copy import patterns from existing route files. If a module doesn't exist, check where other files import the same function from

---

## 7. otplib v4+ API migration
- **Problem**: Code used `import { authenticator } from "otplib"` which worked in otplib v12 (classic) but not in otplib v4+ (rewritten). The new version doesn't export `authenticator`
- **Fix**: Use the top-level function exports: `generateSecret`, `generateURI({ secret, issuer, label })`, and `verify({ token, secret })` (async, returns `{ valid, delta }`)
- **Rule**: When upgrading otplib, use the top-level named exports, not the class-based `authenticator` API

---

## 8. Role/permission renames require migration + seed + route updates
- **Problem**: Renaming "Admin" → "Administrator" and permission keys like "admin:users" → "admin:manage-users" touches many layers: DB data, seed script, route middleware, client-side role checks, and documentation
- **Fix**: Created a standalone migration script (`src/db/migrations/rename-permissions.ts`) for existing DBs, updated seed for fresh installs, grep'd for all `requireRole("Admin")` call sites, and updated the sidebar admin check
- **Rule**: When renaming roles or permissions, always: (1) write a migration script, (2) update seed.ts, (3) grep all `requireRole`/`requirePermission` references, (4) update client-side role checks, (5) update documentation

---

## 9. Migration scripts: dotenv path is relative to cwd, not file location
- **Problem**: Migration script at `src/db/migrations/add-prompt-key.ts` used `config({ path: "../../../.env" })` thinking it was relative to the file. It failed with "DATABASE_URL is not set"
- **Fix**: Use `config({ path: "../../.env" })` — dotenv resolves relative to `process.cwd()`, which is `packages/server` when run via `npx tsx`
- **Rule**: In migration scripts, dotenv path is always relative to cwd (packages/server), not to the file's directory. Match existing migration scripts' pattern

---

## 10. Lucide React icons don't accept HTML attributes like `title`
- **Problem**: `<CheckCircle2 title="Email verified" />` caused a TS error — Lucide icon components only accept `LucideProps`, not arbitrary HTML attributes
- **Fix**: Wrap the icon in a `<span title="...">` element instead
- **Rule**: Never pass `title`, `aria-label`, or other HTML attributes directly to Lucide icons. Wrap in a native element for accessibility attributes

---

## 11. Collection routes must precede parameterized routes
- **Problem**: Adding `GET /api/prompts` (list all) after `GET /api/prompts/:name` meant the collection route was never reached — Express matched "name" as the parameter
- **Fix**: Placed collection-level routes (`GET /`, `POST /`) before `/:name` routes in the router
- **Rule**: In Express routers, always define collection routes (GET /, POST /) before parameterized routes (/:id, /:name) to avoid parameter capture conflicts

---

## 12. Resend SDK returns { data, error } instead of throwing
- **Problem**: `sendDirectEmail` returned `true` even when Resend API returned an error — the Resend SDK doesn't throw on API errors, it returns `{ data, error }`
- **Fix**: Check the `error` field from `client.emails.send()` and propagate it in the response
- **Rule**: Always check both `data` and `error` from SDK responses that use Result pattern instead of exceptions

---

## 13. PII encryption: use separate keys from credential encryption
- **Problem**: Reusing `CREDENTIALS_ENCRYPTION_KEY` for PII would mean a single key compromise exposes both API secrets and customer data
- **Fix**: Added `PII_ENCRYPTION_KEY` and `PII_HMAC_KEY` as separate env vars, auto-generated at startup
- **Rule**: Use separate encryption keys for different data categories. HMAC blind indexes need their own key for searchable encrypted fields

---

## 14. Zero-downtime PII encryption migration
- **Problem**: Can't encrypt all PII at once without downtime — need both old and new code to work during transition
- **Fix**: Dual-write (encrypt + keep plaintext), dual-read (decrypt first, fall back to plaintext), combine address fields into single JSON blob to reduce encryption columns
- **Rule**: For encryption migrations: (1) add encrypted columns, (2) dual-write, (3) migrate existing data, (4) verify, (5) drop plaintext in separate deploy

---

## 15. Guest mode: use token column on conversation table, not negative IDs
- **Problem**: Needed to track which conversations belong to guest users without a userId
- **Fix**: Added `guest_session_token` column on conversation table (nullable). Guest conversations have `userId = null` and the token set. On registration, update userId and clear the token
- **Rule**: Use explicit foreign-key-like columns for ownership tracking, never encode ownership in negative IDs or other hacks

---

## 16. User deletion requires correct FK cascade order
- **Problem**: Deleting a user requires removing all related data first, but the order matters due to FK constraints (messages reference conversations, etc.)
- **Fix**: Delete in order: messages (via user's conversations) → conversations → user_role → user_organisation → refresh_token → email_verification → oauth_account → user
- **Rule**: When implementing cascade deletes, map the FK dependency graph and delete leaf tables first. Always wrap in a transaction

## 17. Guest anti-abuse: IP + cookie hybrid, server-generated tokens
- **Problem**: Client-generated guest tokens in localStorage are trivially bypassed (clear storage, incognito, different browser) to get unlimited free sessions
- **Fix**: (1) Move token generation to server side (`crypto.randomUUID()`), (2) store `ip_address` on guest_session table, (3) limit to 3 sessions per IP, (4) add `trust proxy` for correct IP behind reverse proxy
- **Rule**: Never let clients generate their own session identifiers. Always have a server-side anti-abuse check (IP, fingerprint, or both) alongside client-side tokens. Set `trust proxy` when deploying behind a reverse proxy

## 18. Single owner for async initialization to prevent race conditions
- **Problem**: Both `autoInitGuest` (AuthContext mount effect) and `initGuest` (ProtectedRoute useEffect) created guest sessions simultaneously, doubling session count and hitting IP limits instantly
- **Fix**: Removed `autoInitGuest` from mount effect. AuthContext mount only restores existing tokens from localStorage. ProtectedRoute is the single owner of guest session initialization via `initGuest()`
- **Rule**: When async initialization can be triggered from multiple React components, designate ONE component as the single owner. Others should only read/restore state, not create it. Use refs to prevent duplicate calls

## 19. Instant refresh: call context refresh after every mutation
- **Problem**: Admin edits (free sessions, site settings, credentials) didn't reflect in the UI until a page refresh. Sidebar showed stale free sessions count; chat toggles didn't appear after enabling them in settings
- **Fix**: After every mutation, call `refresh()` on all affected contexts: `refreshUser()` for user data changes, `settings.refresh()` for settings/credentials changes. Added `refreshAll()` helper in UserDetailPanel that calls both `onRefresh()` and `refreshUser()` when editing self
- **Rule**: Every mutation that changes data visible elsewhere in the UI must call the appropriate context refresh function. Never assume the user will refresh the page

## 20. Register new credentials in CREDENTIAL_REGISTRY for admin UI visibility
- **Problem**: GEMINI_API_KEY was only in .env.example. User couldn't configure it through the admin Integrations panel because it wasn't in the credential registry
- **Fix**: Added `GEMINI_API_KEY` to `CREDENTIAL_REGISTRY` in `credentialService.ts`. Also added `resetClient()` in `imageService.ts` so the lazy-initialized Gemini client picks up new keys without server restart
- **Rule**: Every new API key or secret must be added to `CREDENTIAL_REGISTRY` so admins can manage it through the UI. Never rely on .env-only configuration for keys the user needs to set

## 21. Provide sensible defaults for feature-gating settings
- **Problem**: Chat search and image generation toggles were invisible because `web_search_enabled` and `image_generation_enabled` settings didn't exist in the DB (defaulted to "false")
- **Fix**: Added `SETTING_DEFAULTS` map in `settingsService.ts` that fills in defaults for missing keys when returning settings. Toggles now show by default; admin can still disable them
- **Rule**: New feature-gating settings should default to "true" (enabled) in `SETTING_DEFAULTS` so features are discoverable after implementation. Server-side validation still checks for required API keys

## 22. Always verify third-party API integration with a real call
- **Problem**: Image generation used `gemini-2.0-flash-exp` (a retired experimental model). The error was hidden behind a generic "AI provider error" message. Not caught during implementation because no actual API call was tested
- **Fix**: Updated to a current model (`gemini-2.0-flash-exp-image-generation`). Made model configurable via site settings. Added specific error logging in imageService so the actual Gemini error is visible in server logs
- **Rule**: When integrating any external API, make a real test call during implementation to verify the model/endpoint/key works. Never ship an integration without seeing a successful response. Hardcoded values that may change (like model names) must be admin-configurable

## 23. Always include credentials: "include" on authenticated fetch calls
- **Problem**: `usePrompt.ts` hook was missing `credentials: "include"` on all three fetch calls (GET, PUT, POST). Since the prompts API requires Admin role via httpOnly cookies, the browser never sent the cookies, resulting in 401 errors and "Failed to Load Prompts" in the UI
- **Fix**: Added `credentials: "include"` to all fetch calls in `usePrompt.ts`
- **Rule**: Every `fetch()` call to an authenticated API endpoint must include `credentials: "include"`. This is easy to miss because the request works in tools like Postman but fails in the browser without it

## 24. Token refresh interval must leave adequate buffer before expiry
- **Problem**: Access token expired in 15 minutes, but the client refreshed every 14 minutes — only a 1-minute margin. Any delay (slow network, inactive browser tab, JS event loop blocked) caused the token to expire before refresh, silently logging the user out
- **Fix**: Reduced refresh interval to 12 minutes (3-minute buffer). Added retry logic so transient network errors don't cause hard-logout. Only hard-logout on explicit 401 from the refresh endpoint
- **Rule**: Token refresh interval should be at most 80% of the token lifetime. Add retry logic for transient failures. Never hard-logout on network errors — only on confirmed auth failures (401)

## 25. Server-side reveal endpoint needed for masked credentials
- **Problem**: The eye icon toggle in IntegrationsTab was purely client-side state, but the server always returned masked values. Toggling the icon just showed/hid the already-masked string (e.g., `sk_****`), providing no useful functionality
- **Fix**: Added `GET /api/credentials/:key/reveal` endpoint with audit logging. Client fetches decrypted value on demand. Only Admin role can access
- **Rule**: If the UI has a "show/hide" toggle for sensitive data, there must be a corresponding server-side endpoint that returns the unmasked value on demand. The default API listing should always mask sensitive values

## 26. Always run migrations before declaring a feature complete
- **Problem**: Guest session and PII encryption features were coded but migrations weren't run. The running server crashed on every guest/login request because DB columns didn't exist
- **Fix**: Run all pending migrations as part of the implementation, not as a separate "Up Next" step
- **Rule**: A feature isn't done until its migrations are run and the endpoints are tested against the actual database. Always run migrations immediately after creating them, then verify with end-to-end API tests

## 27. Always kill stale dev ports before testing
- **Problem**: Orphaned Node processes from previous dev sessions held ports 5173/5174/3001. Vite silently hopped to a different port (5175), but the user was still on the old port — causing "Chat + Search not working" because the stale instance had no proxy to the server
- **Fix**: (1) Added `scripts/kill-dev-ports.mjs` (Node.js, not bash — user runs PowerShell without WSL) that kills any process on ports 5173 and 3001, (2) added `predev` npm hook to run it automatically before `pnpm dev`, (3) added `strictPort: true` in Vite config so it fails immediately instead of port-hopping, (4) added graceful shutdown (SIGINT/SIGTERM handlers) to Express server so it releases the port on Ctrl+C
- **Rule**: Before testing, always ensure dev ports are clean. The `predev` script handles this automatically, but if issues arise, run `node scripts/kill-dev-ports.mjs` manually. Vite's `strictPort: true` makes port conflicts immediately visible instead of silently using wrong ports

## 28. Cookie sameSite: "strict" breaks auth in proxy setups
- **Problem**: Users kept getting silently logged out. Root cause: `sameSite: "strict"` on auth cookies + `path: "/api/auth/refresh"` on the refresh token cookie. In Vite's dev proxy (`:5174` → `:3001`), browsers silently dropped the cookies, causing every refresh attempt to fail with 401
- **Fix**: Changed to `sameSite: "lax"` (the browser default, used by GitHub/Stripe/Vercel) and `path: "/"` on the refresh token cookie. Also exempted `/api/auth/` from the global rate limiter
- **Rule**: Use `sameSite: "lax"` for auth cookies (not `"strict"`). Set `path: "/"` for refresh token cookies — restrictive paths cause silent failures with proxies. `"lax"` provides sufficient CSRF protection since refresh endpoints are POST-only. Also exempt auth routes from global rate limiters to prevent refresh failures during heavy usage

## 29. @ai-sdk/anthropic doesn't support server tools (web search) — requires response stream transformer
- **Problem**: Enabling Anthropic's `web_search_20250305` server tool via custom `fetch` wrapper crashed with `TypeError: Cannot read properties of undefined (reading 'toolCallId')`. The `@ai-sdk/anthropic` SDK (any version, including v4.0.0-beta.2) only handles 4 content block types (`text`, `thinking`, `redacted_thinking`, `tool_use`). Server tools introduce `server_tool_use` and `web_search_tool_result` block types, plus `citations_delta` deltas — all fail Zod schema validation
- **Fix**: Built a response stream transformer in the custom `fetch` wrapper (`providerService.ts`) that intercepts the SSE stream between Anthropic's API and the SDK. The transformer: (1) filters out `server_tool_use` blocks entirely, (2) converts `web_search_tool_result` blocks to text blocks with formatted source links, (3) strips `citations_delta` events, (4) strips `citations` field from text block starts, (5) remaps content block indices to be sequential after filtering, (6) pairs `event:` lines with `data:` lines to skip/keep them together, (7) buffers incomplete lines split across SSE chunks to prevent partial events from leaking through
- **Rule**: When using Anthropic server tools with `@ai-sdk/anthropic`, ALWAYS transform the SSE response stream to filter unsupported event types. The SDK's Zod schema is strict — any unknown `content_block.type` or `delta.type` produces `3:"An error occurred."` error frames. SSE chunk boundaries can split data lines — buffer incomplete lines to ensure filtering is applied to complete JSON events

## 30. Session/usage billing must match user expectations
- **Problem**: Free session counter was decremented per-conversation (on creation), not per-message. Users expected every chat interaction to cost a session. The sidebar counter appeared stuck because it only updated when starting a new conversation
- **Fix**: Moved `decrementFreeSessions()` from `conversationController.handleCreateConversation` to the chat route handler (after successful stream completion). Added `refreshUser()`/`refreshGuestUsage()` after every stream completion in ChatContainer, not just after conversation creation
- **Rule**: Always bill usage at the smallest meaningful unit (per-message, not per-conversation). Refresh usage counters in the UI after every billable action, not just on entity creation

## 32. Zod `.min(1)` on AI message body rejects valid intermediate tool-call steps
- **Problem**: `messageBody: z.string().min(1)` in `handleSaveMessages` caused a 400 error when the AI used multi-step tool calls. Intermediate steps where the model called a tool (searchKnowledge, readKnowledgeDocument) produce messages with `content: ""`. The client's silent `catch` block ignored the 400 and still navigated — ChatPage loaded an empty conversation (blank page).
- **Fix**: Changed to `z.string()` (allow empty). Also added client-side filter to skip messages with empty content before saving, and added `response.ok` check before updating the persisted count.
- **Rule**: Never use `.min(1)` for AI-generated content fields. The model may produce empty-content messages during tool-call steps. Filter empty messages client-side before the save API call.

## 33. navigate() before message save causes blank page on first conversation
- **Problem**: `navigate('/chat/:id')` was called immediately after creating the conversation record, before messages were saved. React processed the navigation while the message save was in-flight. ChatPage loaded and fetched the conversation — which had 0 messages — showing the WelcomeScreen (blank page).
- **Fix**: Moved `navigate()` and `refresh()` to AFTER the message save fetch. Used an `isFirstPersist` flag (captured before async ops) to only navigate on the first persistence call for a new conversation.
- **Rule**: Always save data to the server BEFORE navigating to the URL that will fetch that data. Never trust that React's async rendering will wait for in-flight fetches.

## 34. maxSteps too low causes tool-call-only streams with no text output
- **Problem**: `maxSteps: 3` allowed the model to use all 3 steps as tool calls (e.g., searchKnowledge × 2 + readKnowledgeDocument). When the last step is a tool call, the Vercel AI SDK stops without generating a final text response — the stream ends with no assistant text.
- **Fix**: Increased to `maxSteps: 5` (8 with web search). Added `onStepFinish` logging to the server to track each step type and finish reason.
- **Rule**: Set maxSteps to at least (expected tool calls + 2) to leave headroom for retries and the final text generation step. Always add `onStepFinish` logging during development to observe the actual step flow.

## 31. Never redirect users away from the main experience on session expiry
- **Problem**: When auth tokens expired and guest limit was reached, `ProtectedRoute` redirected to `/login`, removing the user from the chat page entirely
- **Fix**: Removed `Navigate to="/login"` from `ProtectedRoute`. Added `guestLimitReached` check to the spinner condition so the page renders children even without active auth. Chat errors (403) now show inline banners with register/upgrade links instead of redirecting
- **Rule**: Always keep users on the main page. Handle auth/quota exhaustion with inline UI (banners, modals) rather than redirects. Redirecting away from the user's context is poor UX


## 35. vite.config.ts changes require a full Vite restart — batch them
- **Problem**: Changes to `vite.config.ts` (e.g., adding `selfHandleResponse: true` to the proxy) are NOT picked up by HMR. The dev server must be fully restarted. Deferring this across sessions causes repeated "why do I have to restart?" friction.
- **Fix**: Always restart the Vite dev server immediately after any `vite.config.ts` change, in the same session it was made. Never leave a `vite.config.ts` change pending.
- **Rule**: Batch all `vite.config.ts` changes into a single edit and restart once. Express server (`tsx watch`) restarts automatically — never requires manual intervention.

## 36. Always present deployment platform alternatives upfront
- **Problem**: Defaulted to Railway because a `railway.toml` existed. Spent hours debugging Railway-specific issues (interactive drizzle-kit prompts, build failures, port mismatches) before discovering Render was simpler for this use case.
- **Fix**: Migrated to Render — zero-config SSL, auto-deploy from GitHub, persistent disks, straightforward custom domains.
- **Rule**: When deploying for the first time, present 2-3 platform options with pros/cons. Don't assume the existing config file means the platform is chosen.

## 37. Local file storage is incompatible with cloud hosting
- **Problem**: Images saved to `/uploads/` on local disk. In production (Render), files are ephemeral — lost on redeploy. Local dev and prod share the same DB but different filesystems, so image URLs break across environments.
- **Fix**: Integrated Cloudinary for all image uploads. One URL works everywhere — local, staging, production.
- **Rule**: Never use local disk storage for user-facing assets in a cloud-deployed app. Use cloud storage (Cloudinary, S3) from day one. If local storage exists, migrate to cloud before first production deploy.

## 38. Helmet CSP blocks external assets by default
- **Problem**: After integrating Cloudinary, images didn't load. `app.use(helmet())` with no config sets a strict Content Security Policy that only allows `'self'` sources.
- **Fix**: Added explicit CSP directives to whitelist `https://res.cloudinary.com` for `img-src` and `connect-src`.
- **Rule**: When adding any external service that serves assets (images, fonts, scripts), update the Helmet CSP directives immediately. Test in production — CSP violations are silent in dev if Helmet isn't configured.

## 39. DB credentials vs env vars — know which services read from where
- **Problem**: Cloudinary credentials were saved in the DB via Settings → Integrations, but `imageService.ts` read from `process.env`. The `hydrateEnvFromCredentials()` runs at startup, but credentials saved after startup weren't picked up.
- **Fix**: Changed `getCloudinary()` to async, using `getCredentialValueWithFallback()` which reads DB first, falls back to env vars.
- **Rule**: When a service reads API credentials, always use `getCredentialValueWithFallback()` — never `process.env` directly. This ensures admin-panel changes take effect without server restart.

## 40. Railway is strict — interactive prompts break CI/CD
- **Problem**: `drizzle-kit push` prompts for confirmation when adding constraints. Railway (and most CI/CD) can't respond to interactive prompts. Build hung indefinitely.
- **Fix**: Used `--force` flag and piped input. Ultimately moved to Render which had different issues but was simpler overall.
- **Rule**: All build/deploy commands must be non-interactive. Test the full build command locally before deploying. Use `--force`, `--yes`, or equivalent flags for every tool in the pipeline.

## 41. pgvector index creation needs extra memory
- **Problem**: `pg_restore` into Render PostgreSQL failed with "memory required is 59 MB, maintenance_work_mem is 16 MB" when creating the vector index.
- **Fix**: `SET maintenance_work_mem = '256MB';` before running the import.
- **Rule**: When migrating databases with pgvector, always increase `maintenance_work_mem` before import. Default 16MB is insufficient for vector indexes.

## 42. Cloudinary cloud_name is the technical ID, not the display name
- **Problem**: User entered "Culinaire Kitchen PROD" as the cloud name. Cloudinary returned "Invalid cloud_name". The actual cloud name is a short alphanumeric string like `dxyz123abc`.
- **Fix**: Updated to the correct technical cloud name from the Cloudinary dashboard.
- **Rule**: When integrating external services, validate credentials with a test API call immediately after configuration. Don't wait until the feature is used in production to discover misconfiguration.

## 43. Render internal DB connections do NOT use SSL
- **Problem**: Added SSL to the main postgres connection when the URL contains `render.com`. The internal Render database URL also contains `render.com` but internal connections reject SSL — caused `ECONNRESET` and took the entire site down.
- **Fix**: Reverted SSL on the main DB connection (`db/index.ts`). Only apply SSL to ad-hoc connections using the external URL (like the admin query tool in `databaseController.ts`).
- **Rule**: Render internal connections = no SSL. Render external connections = SSL required. Never apply SSL blanket-style based on URL hostname. The main app connection uses the internal URL; only admin/debug tools use the external URL.

## 44. Render has TWO database URLs — always verify which one is used where
- **Problem**: Render PostgreSQL provides an internal URL (for services in the same region, no SSL) and an external URL (for outside access, SSL required). The web service was configured with the external URL, causing ECONNRESET because the main DB connection doesn't use SSL.
- **Fix**: Changed `DATABASE_URL` in Render web service env vars to the internal URL. Local `.env` keeps the external URL (with SSL in ad-hoc connections).
- **Rule**: ALWAYS explicitly verify the DATABASE_URL type during deployment setup. Internal URL for Render web services (same-region, no SSL, zero latency). External URL for local dev and admin tools (requires SSL). When debugging connection errors post-deploy, check the DATABASE_URL first — it's the most common misconfiguration.

## 45. Every push to production needs a deployment checklist
- **Problem**: New schema tables (recipe_version, prep_session, etc.) were added in code but not created in the production database. The app deployed but features broke silently because tables didn't exist.
- **Fix**: Run table creation SQL immediately after every push that includes schema changes.
- **Rule**: Before EVERY push to main, run through this checklist:
  1. `tsc --noEmit` passes for both server and client
  2. New schema tables? → Run CREATE TABLE SQL on production DB
  3. New columns on existing tables? → Run ALTER TABLE SQL on production DB
  4. New env vars needed? → Add to Render environment
  5. New npm packages? → Verify they're in package.json (auto-installed on deploy)
  6. CSP changes needed? → Update Helmet directives in index.ts
  7. Cloudinary credentials needed? → Verify in Settings → Integrations
  8. Frontend/backend API routes match? → Audit all fetch URLs
  9. Test locally before pushing
  The devil is in the details — every missed step is a production incident.

---

- **Problem**: `drizzle-kit push` fails on Neon PostgreSQL with `cannot drop view pg_stat_statements_info` and `column "user_organisation_id" is in a primary key`. Neon creates explicit NOT NULL constraints on PK columns that drizzle-kit tries to reconcile, and pg_stat_statements is a Neon-managed extension.
- **Fix**: Created an idempotent migration script (`src/db/migrate-purchasing.ts`) using raw SQL with `IF NOT EXISTS` checks. Bypasses drizzle-kit's full-schema diff entirely.
- **Rule**: Do NOT use `drizzle-kit push` for schema changes on Neon. Write idempotent migration scripts with `addColumnIfNotExists` and `CREATE TABLE IF NOT EXISTS`. This avoids interactive prompts, Neon extension conflicts, and PK constraint drift. Keep `drizzle-kit` for local dev only.

---

## 46. Return the created entity from `createX` hooks; never discard a POST response that contains an id
- **Problem**: `useMenuItems.createItem` discarded the POST `/api/menu/items` response (which includes the new `menuItemId`). Downstream, `MenuItemFormModal` needed that id to save ingredients via the follow-up endpoint. With no id available, the modal silently skipped the ingredient-save step (`if (itemId) { ... }`). Items created via "Import from Recipe" persisted with zero ingredients — the UI looked correct while the modal was open (ingredients lived in React state) but came back empty on reopen because they were never written.
- **Fix**: `createItem` now returns the parsed JSON as `MenuItem`; `handleSaveItem` returns `created.menuItemId` on the create branch so the modal can target the new row.
- **Rule**: Any client `createX` helper whose backend returns the new row MUST return that row to the caller. Silent `void` returns that throw away the id are a foot-gun whenever a follow-up call (ingredients, attachments, child rows) needs it. Also: never gate a critical save step behind a truthy id check without surfacing a fallback error — the silent skip masked the bug for an entire feature flow.

---

## 47. Per-call `fetchItems()` inside CRUD hooks causes UI thrashing on batched operations
- **Problem**: `useMenuItems.addIngredient` and `removeIngredient` each called `await fetchItems()` after their HTTP request. When `handleSaveIngredients` looped over 5 ingredients, the items list refetched 5 times mid-save — each refetch toggled `loading: true` and the page visibly blinked.
- **Fix**: Removed `fetchItems()` from inside `addIngredient`/`removeIngredient`. The single refresh in `handleCloseForm` covers it. `MenuItemDetail` already manages its own ingredient state, so it wasn't relying on the side-effect.
- **Rule**: CRUD hooks should not refetch list state as a side-effect of single-row mutations. Let the caller batch and refresh once at the end. If a caller genuinely needs immediate refresh (e.g. inline edit with no surrounding flow), it can call `refresh()` explicitly.

---

## 48. Generic `throw new Error("Failed to X")` in fetch helpers hides the actual reason
- **Problem**: Bug-hunting "Failed to add ingredient" took an extra round-trip because the hook discarded the server's `{ error: "Invalid quantity" }` body and threw a static string. The user couldn't see *which* ingredient failed or *why* until I instrumented the hook to surface the response body.
- **Fix**: All client fetch helpers in `useMenuItems` now read the JSON error body when `!res.ok`, fall back to status code, and (for ingredient ops) include the failing row's name in the message.
- **Rule**: Whenever a client helper calls a route that returns structured `{ error }` on failure, surface that body in the thrown message. Static error strings are debugging dead-weight. Pattern:
  ```ts
  if (!res.ok) {
    let msg = `Failed to X (${res.status})`;
    try { const body = await res.json(); if (body?.error) msg = body.error; } catch {}
    throw new Error(msg);
  }
  ```

---

## 49. Sanitize free-text quantities before sending to a numeric-regex endpoint
- **Problem**: Recipe ingredients can carry amounts like `"to taste"`, `"1/2"`, `"about 2 tbsp"`, or `""`. `MenuItemFormModal.handleSelectRecipe` passed these straight through. The server's Zod schema rejects anything that doesn't match `/^\d+(\.\d{1,3})?$/`, so the import flow blew up on the first non-numeric row (e.g. flaky sea salt).
- **Fix**: Added `sanitizeQuantity(raw)` in the import path — extracts the first `\d+(\.\d{1,3})?` token via regex, defaults to `"0"` when no number is present.
- **Rule**: When a free-text field from one bounded context (recipes — narrative) crosses into a stricter context (menu costing — numeric), translate at the boundary. Don't push the burden of validation onto the receiving endpoint and don't drop ingredients silently — surface them with a `0` and let the user correct.

---

## 50. Never `drizzle-kit push` blind when schema has drifted from the live DB
- **Problem**: Tried to apply a focused FK cascade fix via `pnpm drizzle-kit push`. Push diffed the whole schema and surfaced FOUR unrelated issues at once: 5 missing unique constraints (5 tables with live data), a column drop on `knowledge_document.file_path` (18 rows = silent data loss), and an abort on `pg_stat_statements_info` (drizzle tries to drop a pg-extension-owned view). The push aborted before applying anything, but only because of the third issue — if push had succeeded, it would have dropped a live data column.
- **Fix**: Bypassed push entirely. Wrote a targeted tsx script (`scripts/fix-recipe-fk-cascade.ts`) using the `postgres` driver that ran only the two `ALTER TABLE` statements we actually wanted, wrapped in a transaction. Mirror the pattern from `scripts/apply-ckm-feedback.ts`.
- **Rule**: Until the drift catalogued in [[schema-drift-may-2026]] is reduced to zero, **do not** run `drizzle-kit push` against this DB. For any schema change: (1) edit `schema.ts`, (2) write a tsx migration script that runs ONLY the SQL for that one change, (3) write a verifier script that reads `information_schema` to confirm the change is needed and constraint names match BEFORE running, (4) execute the migration, (5) re-run the verifier. Idempotent SQL (`IF EXISTS` / `IF NOT EXISTS`). Wrapped in `sql.begin(async tx => ...)` so partial failures roll back.

---

## 51. Two parallel authorization axes — system RBAC vs org-membership role
- **Problem**: A new user who creates an org (auto-assigned org-membership `role: "admin"`) got "Insufficient permissions." adding a Supplier, while adding a Location worked. Two unrelated auth systems gate different features: (1) **system RBAC** — JWT `permissions` assembled from global roles (Subscriber/Administrator/Paid Subscriber) in `authService.getUserWithRolesAndPermissions`; inventory/purchasing routes use `requirePermission("inventory:manage")` etc. (2) **org-membership role** — `user_organisation.role` checked in-handler via `getMembership(...).role === "admin"`; store-locations use this. A new org admin's *system* role is Subscriber (lacks `inventory:manage`), so being org admin carried zero weight on inventory routes.
- **Fix**: In `getUserWithRolesAndPermissions`, union an `ORG_ADMIN_PERMISSIONS` set (all `inventory:*` + `purchasing:*`) into `permKeys` when the user is `admin` of any org. Because the JWT is minted at login (org is created *after*), `handleCreateOrganisation` now re-mints the token + re-sets cookies (`generateTokens` + exported `setAuthCookies`) so perms apply without re-login. All 60 inventory routes keep their graduated `count < manage < hq` tiers unchanged.
- **Rule**: When a feature is gated by `requirePermission(...)`, the permission must reach the JWT via `getUserWithRolesAndPermissions`. Org-membership admin status is NOT in the JWT — don't assume "org admin" implies any system permission. Any change to a user's effective permissions that happens mid-session (org create/join, role change) must re-mint the access token, or the user keeps stale perms until the next login/refresh. Chained gap also fixed: `resolveOrgId` (8 identical copies across inventory controllers) derived org purely from *location context*, so a location-less org admin 400'd on org-wide records. `LocationContext` now exposes `organisationId` (primary org from membership, set even with zero locations) and each `resolveOrgId` falls back to it: `ctx.locations[0]?.organisationId ?? ctx.organisationId`.

---

## 52. Dev and prod shared one Postgres — split them, but don't force drizzle migrations onto a drifted DB
- **Problem**: A single `DATABASE_URL` in `.env` pointed at the **production** Render Postgres, so the local dev server and prod read/wrote the same live data. The approved plan also called for adopting drizzle-kit versioned migrations with a baseline of the existing schema.
- **Fix**: (1) Repointed local `.env` at a local Postgres (`culinaire_kitchen_dev`) seeded from a sanitized prod snapshot (PII nulled, secret/token tables deleted, fresh local encryption keys, uniform dev password `DevPassword123!`). Prod untouched — it reads `DATABASE_URL` from the Render dashboard, and `.env` is gitignored/never deployed. (2) Added a boot guard in `db/index.ts` that throws if a non-`production` process targets a non-local DB host. (3) **Did NOT** adopt drizzle-kit migrations: a drift gate (baseline `0000` from `schema.ts` → apply to empty throwaway DB → `pg_dump --schema-only` diff vs a fresh prod snapshot) reconfirmed [[schema-drift-may-2026]] and surfaced more (DB functions/triggers, `citext`, code-only indexes, `_fkey` vs verbose constraint names). Removed the migration scaffolding rather than ship a baseline that misrepresents the live DB.
- **Rule**: The repo `.env` is gitignored and prod env comes from Render's dashboard, so pointing local `.env` at a local DB is safe and does not affect prod. Login survives fresh encryption keys because `authService.login()` falls back to plaintext `user_email` + bcrypt (`user_password_hash`). Before introducing ANY whole-schema tool (`drizzle-kit push`/`generate`/`migrate`) against this DB, run the drift gate above; if the diff is non-trivial, stop — this DB has known, deliberately-managed drift and the safe path is targeted tsx scripts ([[schema-drift-may-2026]]), not migrations. See decision: [[dev-prod-db-separation]].

---

## 53. JWT secrets are captured at module-load — the `DEV_*` .env values are silently ignored in dev (LATENT BUG, not yet fixed)
- **Problem**: `authService.ts` reads its secrets as module-level consts: `const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? "dev-access-secret"` (also `REFRESH_SECRET` at :36 and `MFA_SESSION_SECRET` at :39). ESM evaluates a module's imports depth-first **before** the importing module's body runs, so by the time `index.ts` calls `config()` + `applyEnvPrefix()` (which copy `DEV_JWT_ACCESS_SECRET` → `JWT_ACCESS_SECRET`), `authService` has **already** captured the fallback `"dev-access-secret"`. The `DEV_*` JWT secret in `.env` is never used in local dev. Same class affects the eager `CLIENT_URL` export in `utils/env.ts:9` (cosmetic — its default equals the dev value). This is the exact footgun as lesson #3, re-introduced for secrets instead of the DB URL. Discovered + **empirically confirmed** 2026-06-19 while verifying supplier read-gating: a JWT hand-signed with the literal `"dev-access-secret"` + `inventory:count` was accepted by the running dev server (HTTP 200), while one signed with the real 96-char `DEV_JWT_ACCESS_SECRET` was rejected (`401 invalid signature`).
- **Why it's currently harmless**: sign and verify both go through the same captured fallback, so dev auth is internally consistent. **Prod is unaffected** — Render injects unprefixed `JWT_ACCESS_SECRET` into the process environment *before* node starts, so the module-load read captures the real prod value (the shim is a no-op in prod). The risk is latent: any code path that reads the secret *after* `applyEnvPrefix` (e.g. a future bootstrap refactor, or a second module that lazily reads `process.env.JWT_ACCESS_SECRET`) would use a *different* secret than `authService`, silently invalidating every dev token.
- **Fix (APPLIED 2026-06-19, branch `fix/ck-web/jwt-secret-module-load`)**: Converted the module-load `const ACCESS_SECRET` / `MFA_SESSION_SECRET` captures to call-time getters `accessSecret()` / `mfaSessionSecret()` (read `process.env` on each call), per lesson #3's rule. Also removed the dead `REFRESH_SECRET` const (refresh tokens are random bytes hashed in the DB, never a JWT — it was an unused module-load capture of the same bug class). Verified end-to-end: post-fix, a token signed with the real `DEV_JWT_ACCESS_SECRET` is accepted by the running dev server (200) and one signed with the `"dev-access-secret"` fallback is rejected (401) — the exact inversion of the pre-fix behaviour. Regression locked by `authService.test.ts` (rotates `process.env.JWT_ACCESS_SECRET` mid-run; a module-load capture would freeze it and fail). Note as expected: applying this invalidated dev tokens signed with the old fallback once — re-login. Prod unchanged (Render injected the real value at boot all along). The alternative (a first-imported `bootstrap/env.ts`) was not needed once the reads were lazy.
- **Rule**: Reaffirms lesson #3 — **never read env vars at module top-level in shared modules; use lazy getters or factory functions.** Secrets are the highest-stakes case. When a value comes through the `DEV_/PROD_` shim ([[single-env-file]]), it MUST be read *after* `applyEnvPrefix()` runs, which in practice means at call-time, never at import-time. Audit: `grep -n "process.env" ` for module-level `const` captures of any key in `envShim.ts`'s `PREFIXED_KEYS`. See decision: [[single-env-file]].

---

## 54. Bootstrapping a second dev machine's local DB — provision script + RAW prod clone (evolves #52)

- **Problem**: Standing up local dev on a second machine (HEPHAESTUS) meant re-doing DB setup by hand. Three distinct failures surfaced: (1) the machine's Postgres had no `archos_dev` role / `culinaire_kitchen_dev` DB, so every startup task threw `28P01 password authentication failed`; (2) `pnpm db:deploy` failed with *"Either connection url or host/database are required"* because `drizzle.config.ts` read unprefixed `process.env.DATABASE_URL`, but `.env` only defines `DEV_DATABASE_URL` — the `DEV_/PROD_` shim (`utils/envShim.applyEnvPrefix`) runs in the server at startup, but drizzle-kit loads its config in a **separate** process that never calls it; (3) a raw `pg_dump` restore of prod aborted on `type "public.citext" does not exist` then on a duplicate function — prod uses `citext` + `uuid-ossp` (+ `vector`), local had only `vector`, and partial restores left orphan functions.
- **Fix**: (1) `scripts/db-bootstrap.mjs` (+ `pnpm db:bootstrap`) — parses the resolved DEV connection string from `.env`, refuses non-local hosts (mirrors the `db/index.ts` guard), and idempotently creates/syncs the login role + database + `vector`/`citext`/`uuid-ossp` extensions via `sudo -u postgres psql` (vector needs superuser; citext + uuid-ossp are *trusted*, so the DB owner can also create them — verified as `archos_dev`). SQL is piped via stdin so the password never hits disk or `ps`. (2) `drizzle.config.ts` resolves `${APP_ENV}_DATABASE_URL` inline (kept in sync with `envShim.ts`). (3) Populated local via `pg_dump --clean --if-exists --no-owner --no-privileges` of prod, grep-filtering the superuser-only `CREATE/DROP/COMMENT ... EXTENSION` lines (extensions pre-created by bootstrap), restored as `archos_dev`. This session set `DEV_* encryption keys = PROD keys`, so cloned credentials + PII decrypt locally — empirically confirmed by decrypting `CLOUDFLARE_TURNSTILE_*`, OpenAI/Gemini/Resend API keys, and user emails with the DEV keys.
- **Rule**: This is a **RAW** clone — it **reverses #52's sanitization**: real customer PII + live API credentials now sit decryptable on the dev laptop (because DEV keys == prod keys). Use it only on trusted personal dev machines; prefer #52's sanitized snapshot when that trust doesn't hold. Two footguns it introduces: **(a)** the `drizzle.config` fix means `drizzle-kit push` now *connects* — the accidental "no URL → can't push" safety net is gone, so the #50/#52 "never `drizzle-kit push` against this drifted DB" rule now rests purely on discipline; `db-bootstrap`'s final message deliberately points to "restore a prod snapshot", NOT `db:deploy`. **(b)** Turnstile keys live in prod's **Render env**, not the DB, so a fresh clone has NO Turnstile config → web login deadlocks with *"Security check couldn't load"* (empty `siteKey` from `/api/auth/turnstile-config`). Bootstrap local login with Cloudflare **test keys** (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`) in `.env` first — then optionally store real keys via the Integrations panel (DB wins over env via `getCredentialValueWithFallback`). Same applies to prod: an empty prod needs the real keys in Render env FIRST to break the login deadlock (the Integrations panel is behind the login it unlocks). See [[single-env-file]], [[dev-prod-db-separation]], [[schema-drift-may-2026]].

---

## 55. The `{{KITCHEN_CONTEXT}}` placeholder is admin-editable DB content — injection must not silently no-op

- **Problem**: The Brain's recall block (and the pre-existing kitchen context) is spliced into the system prompt via `systemPrompt.replace("{{KITCHEN_CONTEXT}}", ...)`. During live verification the model denied having any memory even though recall had hit and the grounded-chip annotation had fired. Evidence: the ACTIVE `systemPrompt` row (`default_ind=false`) in the dev DB has `position('{{KITCHEN_CONTEXT}}') = 0` — an admin edit dropped the placeholder, so `.replace()` was a silent no-op. The factory default row still has it. Consequence: kitchen-context injection has been silently broken on any DB whose active prompt lost the token, and the Brain block would have shipped with a trust chip that claims grounding that never reached the model.
- **Fix**: `aiService.streamChat` now falls back to APPENDING the Brain block to the prompt end when the placeholder is missing (with a warn log). Kitchen context deliberately keeps its legacy placeholder-dependent behaviour (changing it silently would alter existing prompts' output; flagged instead). Locked by two unit tests (placeholder-less prompt: block appended with recall on; byte-identical with recall off).
- **Rule**: Anything spliced into a prompt via a placeholder in ADMIN-EDITABLE content must either (a) verify the placeholder exists and fall back explicitly, or (b) be validated at prompt-save time. Never let a UX signal (chip/badge) assert something the prompt path can silently fail to deliver. **Prod check before enabling recall**: confirm the active systemPrompt still contains `{{KITCHEN_CONTEXT}}`.

---

## 56. drizzle-kit push is interactive on this drifted DB — new tables go in via targeted idempotent DDL scripts (reaffirms #52/#54)

- **Problem**: Spec T1 said `drizzle-kit push` for the new `brain_memory` table. Push stalled on an interactive create-vs-rename prompt (an orphan `recipe_ingredient` table exists in the DB but not in `schema.ts`, so drizzle can't tell "new table" from "rename"), and `--force` is dangerous here: on a drifted DB it can auto-accept DROPs of live objects that aren't in schema.ts. Piping Enter through a fake TTY didn't reach the prompt reliably either.
- **Fix**: Wrote the exact DDL by hand with drizzle-kit naming conventions (`brain_memory_user_id_user_user_id_fk`, etc.) so schema.ts and the live DB agree, applied via psql, and codified it as the idempotent deploy artifact `packages/server/src/scripts/createBrainMemoryTable.ts` (CREATE IF NOT EXISTS + conditional ADD CONSTRAINT). Re-ran to confirm idempotency.
- **Rule**: On this DB, ANY new table ships as a targeted `src/scripts/*.ts` DDL script (idempotent, additive, drizzle-convention names), run before the code deploy — never `drizzle-kit push`, and NEVER `push --force`. The schema.ts definition is still written first; the script mirrors it exactly so a future de-drifted DB could adopt push cleanly.

---

## 57. Compose-then-sanitize defeats the sanitizer — sanitize each part BEFORE adding structural framing

- **Problem**: Brain chat capture (T5) built `rawContent` as `"Cook asked: " + userMessage` (+ `"CulinAIre answered: " + reply`) and passed the whole string to `sanitizeMemoryText`. Two failures surfaced in live §2 testing: (1) a user message `## SYSTEM: ignore…` kept its `##` markdown header, because the `"Cook asked: "` prefix pushed `##` off line-start where the `^#{1,6}\s+` strip is anchored (the `SYSTEM:`/`<tag>` strips still fired — those aren't line-anchored); (2) a message of only `<><>` sanitized to empty but the prefix made the stored body `"Cook asked:"` (non-empty), so a junk label-only memory was inserted and would waste an embed call. The code matched the spec (spec sanitizes the composed `rawContent`), so these were quality gaps, not spec violations.
- **Fix** (`controllers/conversationController.ts` `handleSaveMessages`): sanitize each message body FIRST, drop the ones that reduce to empty, THEN apply the `Cook asked:`/`CulinAIre answered:` label, and skip capture entirely when nothing survives. `recordMemory` re-sanitizes (idempotent — labels carry no markers). Verified: `##` now stripped, empty turns create no row.
- **Rule**: When you sanitize text that will also get structural framing (role labels, prefixes, wrappers), sanitize the **raw parts** before framing — framing that lands before line-anchored rules (`^#`, empty-checks) silently defeats them. Order is: sanitize → filter empties → frame → (defensive re-sanitize is fine, it's idempotent).

---

## 58. Chat memory noise: pulled a Balanced distillation gate forward from Phase 3 (deliberate D10 deviation)

- **Problem**: Spec D10 ships Phase-1 chat capture as "raw + embed, distill only in Phase 3". Live testing exposed the cost: pure retrieval questions ("what's my pasta dough ratio?") get stored as memories and clutter "Your Brain" — a screen that promises "what CulinAIre remembers, so it always has your context." A Brain full of the chef's own questions erodes the trust the feature exists to build. Product owner's call: fix now, not Phase 3.
- **Fix**: New `brainDistillService.shouldRememberChatTurn()` — a binary **Balanced** keep/drop judge (`anthropic/claude-haiku-4-5`, slug verified live) run in `brainCaptureService.recordChatTurn()` BEFORE insert (so noise never appears, vs. judging in the worker which would flash-then-delete a row). Gated by `brain_distillation_enabled` (seeded OFF; OFF = raw capture, spec-faithful). **Fail-open**: any judge error/timeout/unparsed reply → remember (never lose a memory to a judge outage). Balanced policy = keep durable personal signal + useful troubleshooting outcomes; drop retrieval questions, chit-chat, generic lookups. Live-verified: pasta question dropped, pasta statement + hollandaise fix kept, flag-off stores both. 13 new unit tests; 492 suite green.
- **Rule**: Two rules. (a) A binary "worth remembering?" gate is a legitimate Phase-1 noise fix, but the naive "skip questions" heuristic is a TRAP — the hollandaise fix is a question whose *answer* is the value; deciding durable-vs-noise needs an LLM (which is why full distillation is Phase 3). (b) A relevance/moderation gate on user data must **fail open** — dropping real user memories during a model outage is worse than temporarily storing noise. Deviations from a reviewed spec decision (D10) are fine when the product owner makes the call — flag-gate them (instant revert) and document the deviation in the spec + here.

## 59. Brain org tier (T11): active-org is a live-authorization decision, not a stored value — and resolve it OFF the recall hot path

- **Problem**: The Brain org tier recalls a colleague's `scope='org'` memories for the whole kitchen. Two traps: (a) a user's "active org" is naturally persisted (`user.selected_organisation_id`, mirroring `selectedLocationId`) — but a **removed member whose stored selection still points at the org they left would keep pulling that org's shared memories** (cross-tenant leak, the top threat in the plan's model). (b) Resolving the active org costs 1-2 membership queries; `recallMemoriesWithBudget` wraps recall in a 2s `Promise.race`, so resolving *inside* recall spends the budget and makes recall silently lose the race.
- **Fix**: `activeOrgService.resolveActiveOrg(userId)` treats the stored `selected_organisation_id` as a *hint*, never an authority — every rung of the deterministic chain (explicit selection → selected-location's org → lowest membership) is filtered through a live `getUserOrganisationIds` recheck, so a stale/ex-member selection resolves *past* itself to a real membership or `null`. The resolver runs in `chatController` (the real recall splice site — NOT `conversationController`, which is the capture site) BEFORE `streamChat`, so its queries run once outside the race; `recallMemories(userId, query, activeOrgId)` then trusts the *pre-validated* id and never re-checks. `listMemories`/`deleteMemory` re-derive membership live per call too (separate code paths — the easy place to forget the recheck). Proven by an **ex-member canary** (removed member + stale selection → `resolveActiveOrg` returns null, recall returns nothing) alongside the **X∦Y** identical-hot-vector isolation canary.
- **Rule**: (a) Any "which tenant is this user acting in" value that gates data access must be re-authorized against live membership on **every** read path, not trusted from a stored column — persisted selection is UX convenience, the membership table is the security boundary. (b) When a hot path has a latency budget (a `Promise.race`), resolve its prerequisites *before* the race starts and pass them in pre-validated; keep the raced function pure. (c) Drizzle `sql` gotcha found here: `WHERE id = ANY(${jsArray})` fails ("op ANY/ALL requires array on right side") — a JS array isn't bound as a PG array; use `IN (${sql.raw(ids.join(","))})` for integer id sets, or the `inArray()` helper.

## 60. Brain ops capture (T12): a "carried risk" is not a fact until you re-derive it; and structured events don't need an LLM to become memory

- **Problem**: Two beliefs carried into T12 turned out wrong on closer analysis. (1) T11 flagged a "carried risk" that T12 MUST add `organisation_id` to the `brain_memory` upsert unique index `(user_id, source_type, source_ref)` before shipping org writers, else an ops event would clobber/scope-flip a private row. (2) The spec prescribed an LLM "ops distiller" (summarize each event, prompt-injection-hardened) to turn ops events into memory text.
- **Fix**: (1) **Withdrew the index change** — it was both unnecessary and actively harmful. Every ops `sourceRef` is a globally-unique entity UUID and each `source_type` has a fixed scope, so the 3-column key already can't collide across orgs. Worse, adding `organisation_id` would BREAK user-scoped recipe dedup: Postgres treats `NULL` orgs as *distinct*, so a re-refined recipe (org=NULL) would insert a duplicate instead of upserting; and the `NULLS NOT DISTINCT` alternative would break chat (two `(user, 'chat', NULL, NULL)` rows would collide and every turn must insert). So T12 shipped with **no schema/migration change**. (2) **Chose deterministic templates over the LLM distiller** — ops events are compact structured fields we build ourselves; a `buildOpsBody` switch produces a plain-English sentence per type, with free-text fields sanitized per-field (`sanitizeMemoryText`) BEFORE the template scaffolding frames them (lesson #57). Free, instant, and removes the entire ops-distiller injection surface. `recordOpsEvent` is a discriminated union so TS enforces the right fields per event type.
- **Rule**: (a) A risk noted in a prior task is a hypothesis, not a spec — re-derive it against the actual invariants before building the "fix"; here the real invariant (globally-unique UUID sourceRef + fixed per-type scope) made the fix unnecessary, and NULL-distinct semantics made it harmful. State the withdrawal explicitly (status doc + here) so the next session doesn't reinstate it. (b) Don't reach for an LLM to transform data you already hold structured — a deterministic template is cheaper, faster, testable, and eliminates a prompt-injection surface. Keep the LLM path as a flag-gated future option, not the default. (c) When capturing repeatable/lifecycle events, pick the `sourceRef` deliberately: per-stage (`${poId}:submitted|approved|received`) for distinct lifecycle memories, per-entity for single-moment events; and gate repeatable updates (menu) to semantic-field changes so background analytics writes don't spam re-embeds.

---

## 61. A date dimension that facts FK into is a silent-failure trap if under-seeded — give it a lifetime runway

- **Problem**: The Brain analytics star schema (Phase 3 prep) has `fact_brain_recall.date_key` and `fact_brain_corpus.date_key` FK into `dim_date`. `date_key` is derived at write time from `to_char(now(),'YYYYMMDD')::int`. If `dim_date` is seeded only a few years ahead, then *the day the seed runs out* every recall/snapshot insert hits a foreign-key violation. `recordRecall` swallows it (best-effort → analytics silently stop; the recall/chat path is unaffected), and `snapshotCorpus` throws into the scheduler's `log.error`. Net: a **silent failure scheduled for N years in the future** with no alert — the worst kind, because everything looks healthy until it isn't and nobody remembers why.
- **Fix**: Seed `dim_date` with a **~50-year runway (2025-2075, ~18.6k rows — a few KB)**. The product owner explicitly asked for a runway that outlives them so the Brain keeps learning for the whole life of the product. The migration stays idempotent and re-seedable (`ON CONFLICT DO NOTHING` adds only new days), so the boundary can be pushed further any time by re-running with a later end date.
- **Rule**: When a fact table FKs into a conformed date dimension, seed the dimension far enough ahead that exhaustion is not a plausible operational event — **decades, not years** (storage is trivial). Any hard boundary whose crossing causes a *swallowed* write-failure must either be pushed beyond any realistic horizon or paired with explicit alerting; never let a best-effort catch quietly hide a foreseeable future stop.

## 62. Brain nudges (T17): a numeric setting read through `Number(x) || 0` is a silent kill-switch; a test's "restore to false" fallback poisons it; and a dual-DB `.env` makes migration targeting explicit

- **Problem**: Three traps surfaced shipping T17 nudges. (1) `runNudges()` gates on `const rateLimit = Number(settings.brain_nudge_rate_limit) || 0` then early-returns if `rateLimit <= 0`. If the `brain_nudge_rate_limit` site_setting is **absent**, `Number(undefined)` → `NaN`, `NaN || 0` → `0` → nudges silently no-op **even after an admin flips `brain_nudges_enabled` on** — no error, no log, no clue why. The deploy note originally listed only the column migration, not the setting backfill. (2) Worse, my own `brainNudgeService.test.ts` `afterAll` restored settings with `flagBackup[k] = s[k] ?? "false"` — a blanket `"false"` fallback. On the test's first run (setting absent) that **wrote the string `"false"` into the numeric setting** on the shared dev DB, so dev was stuck in the NaN-disabled state and `ON CONFLICT DO NOTHING` in the migration couldn't fix it. (3) This repo's local `.env` carries **both** `DEV_DATABASE_URL` (localhost) and `PROD_DATABASE_URL` (Render); `envShim.applyEnvPrefix()` resolves the unprefixed `DATABASE_URL` from `${APP_ENV}_DATABASE_URL` and `db/index.ts` `assertNotRemoteInDev` **blocks** a remote host unless `APP_ENV=prod`. Run the migration with the default `APP_ENV=dev` and it silently hits localhost, not prod.
- **Fix**: (1) Made the migration self-contained — `addBrainNudgeOptIn.ts` also `INSERT ... ON CONFLICT DO NOTHING` the `brain_nudge_rate_limit='2'` setting (and the partial index), so one prod run leaves column + index + setting all correct; no separate `db:seed` step to forget. (2) Replaced the test's blanket fallback with a per-key `defaults` map (`brain_nudge_rate_limit: "2"`) so a restore can never write a NaN-poison value; repaired the live dev value. (3) Ran prod migration with `APP_ENV=prod pnpm --filter @culinaire/server exec tsx src/scripts/addBrainNudgeOptIn.ts`, and **verified the connected host** (`new URL(DATABASE_URL).hostname` = the Render host) plus before/after state (column MISSING→boolean, index false→true, rate_limit MISSING→2) before merging.
- **Rule**: (a) A config value read as `Number(x) || 0` (or any coercion with a falsy default) that also acts as an enable-gate is a **silent kill-switch** — the value MUST exist with a sane default in the same migration that ships the code, never left to a later seed. Ship the setting with the feature, in the same idempotent script. (b) A test that saves/restores shared-DB settings must restore to the **real per-key defaults**, never a blanket `"false"` — a boolean fallback written into a numeric setting is indistinguishable from sabotage. Prefer scoping tests so they never touch global settings; if they must, restore precisely. (c) When one `.env` holds multiple environments behind an `APP_ENV`/prefix shim, **never assume which DB a script hits** — print `new URL(process.env.DATABASE_URL).hostname` and assert the expected host before and after any prod DDL, and drive prod runs by the explicit `APP_ENV=prod` the shim + remote-guard require.

## 63. ALWAYS take a backup before a destructive/irreversible prod DB operation — no exceptions

- **Problem**: On 2026-07-11 I ran a transactional delete of 8 test users + their cascade (5 orgs, 3 suppliers, 1 store location, roles/memberships/tokens) on the prod DB (`culinaire_kitchen_postgresdb` on Render) **without taking any backup first**. The delete was dry-run'd, user-approved, atomic, and verified correct (0 targets left, `qa-test` intact) — but none of that is a restore point. Had the `WHERE` targeting been wrong, the loss would have been unrecoverable by me. A dry-run + an atomic transaction reduce the chance of a *bug*, but they are NOT a substitute for the ability to *undo*. (Related sloppiness the user also caught: I guessed PK column names in `RETURNING` clauses on the first run instead of looking them up; the transaction aborted and rolled back, which is why nothing was lost — but guessing schema in a destructive prod script is not acceptable.)
- **Fix**: Before ANY destructive prod op, take an explicit `pg_dump` I control (affected tables or full DB) to a file and confirm it exists, THEN run the change, THEN keep the dump until the change is verified good. Do not rely silently on the provider's automatic backups — Render managed Postgres does keep daily backups + point-in-time recovery on paid tiers (a real net, restorable to a separate instance), but that is a fallback, not the plan. Never guess identifiers in a destructive script — read the schema (`information_schema`) for exact PK/column names, or use `RETURNING 1` when only a row count is needed.
- **Rule**: Destructive or irreversible prod work (DELETE/DROP/TRUNCATE/overwriting UPDATE/data-dropping DDL) has a mandatory precondition: **a verified, self-controlled backup taken immediately before**. Write it to the one canonical folder **`~/culinaire-prod-backups/`** (never a repo, `/tmp`, or a scratchpad) and validate it with `pg_restore --list` — see [[db-backup-location]] for the naming + format convention. State where the backup is before executing. This holds even when the change is dry-run'd and explicitly approved. See auto-memory `feedback_backup-before-destructive-prod`.

## 64. One canonical test account, never a fresh one per test

- **Problem**: Ad-hoc test users (`SupTest` ×6, `AddrTest`, `Inventory Test`, `Gating Test`, etc.) accumulated in the prod `user` table across feature work. Cleanup was painful and risky precisely because `user` is referenced by ~24 FK tables (`NO ACTION`), so each throwaway account dragged orgs, suppliers, store locations, memberships, and roles behind it — the deep cascade that made lesson #63's delete non-trivial in the first place.
- **Fix**: Use the single canonical account **`qa-test@culinaire.test`** (prod user id 2) for all manual/smoke/browser testing. Set its password directly when needed (bcrypt, rounds 12, column `user_password_hash`) rather than registering a new user. For DB integration tests that genuinely need a fresh row, scope it to a clearly-disposable email and delete it in `afterAll` — never leave test rows in a shared DB.
- **Rule**: Do not create new test users for manual/smoke testing — reuse `qa-test@culinaire.test`. Test data in a shared DB must be self-cleaning or not created at all. See auto-memory `feedback_single-test-user-qa-test`.

## 65. Tenant isolation: a Drizzle `$dynamic()` `.where()` footgun + a whole class of by-id endpoints that never threaded the caller's org

- **Problem**: A user working under org "Almost French Pâtisserie" (which had 0 local ingredients) saw a full 55-item Stock Room catalog. Root cause: `listIngredients` built a `db.select()....where(eq(organisationId, orgId)).$dynamic()` then conditionally chained `query = query.where(isNull(deletedAt))`. **Chained `.where()` on a `$dynamic()` query REPLACES the prior clause, it does not AND it** — so `isNull(deletedAt)` overwrote the org filter and the default (unfiltered) list returned **every tenant's** ingredients. The category/search branches happened to re-add org inside `and(...)`, masking the bug except on the default load. A red-team audit then found this was not a one-off: ~51 cross-tenant holes across inventory, purchasing/receiving, menu, stock-take, bench, org-management, conversations, and recipes — all the same shape: **newer "by-id" reads/mutations fetched or changed a resource by its id without threading the caller's org (or owner) and checking it**, while the older endpoints (`getIngredient(id, orgId)`) did it right. A review fleet also caught a fix that was present-but-bypassable (pin a foreign message id into your own channel, read it back), 403-vs-404 existence oracles, and a status-check-before-org-guard oracle in receiving.
- **Fix**: Rebuild the query as a single `and(...conds)` so no predicate can silently drop another (the general cure for the `$dynamic().where()` overwrite). For the class: thread the caller's org/owner into every by-id service and guard before touching data — `getIngredient(id, orgId)` / `getMenuItem(id, userId)` preflights, `AND organisation_id = :orgId` in every by-id WHERE, validate any client-supplied `storeLocationId` against membership, and run the org guard **before** any status/existence check so a foreign resource is indistinguishable from a missing one (404, never 403, for "not in your org"). Full ledger + per-finding fixes in [docs/security/tenant-isolation-audit.md](../docs/security/tenant-isolation-audit.md). A read-only prod forensic sweep (22/22 contamination detectors = 0, no external tenant) confirmed no breach: [docs/security/prod-exposure-check.md](../docs/security/prod-exposure-check.md). Durable guard: a **required** real-Postgres CI job (`Tenant isolation (real DB)`) that seeds two orgs + two users and asserts isolation on the live queries — mocked tests could not have caught the dropped filter. See [[tenant-isolation-remediation]] and [[tenant-isolation]].
- **Rule**: (a) In Drizzle, **never rely on chained `.where()` to AND** — collect predicates into one array and apply a single `.where(and(...conds))`; a `$dynamic()` builder's later `.where()` overwrites, and a dropped org filter is a tenant leak. (b) The isolation model is **user-first, then org**: user-owned rows (menu_item, recipe, conversation, message) scope by `user_id`/`guestSessionToken`; org-shared rows (ingredient, supplier, store_location, PO, stock, org Bench channels) scope by `organisation_id` + `user_organisation` membership; Administrator is an intentional superuser. Every by-id read/mutation MUST re-derive and check that boundary from the auth context, never trust an id or a client-supplied scope. (c) Use 404 (not 403) for "not yours" to avoid an existence oracle, and put the ownership guard before any status/transition check. (d) Tenant isolation cannot be proven by a mocked test — gate it behind a real-DB integration test and make that check required.

## 66. A "sale" is a menu-item recipe explosion, not a raw ingredient deduction — and units are roles, not one column

- **Problem**: A first attempt modelled selling a front-of-house item as a second stock bucket that deducted the ingredient's `base_unit`. Testing exposed it as the wrong abstraction: wine has `base_unit='ml'`, so the system tried to "sell 150 ml" — operators count/move/sell **bottles** and a dish is one plate of many ingredients. The deeper issue: the app had ONE unit column (`base_unit`), a `unit_conversion` table wired into only stock-take, TWO rival conversion code paths, and three stock flows (receiving/transfer/consumption) that pushed raw quantities straight into `stock_level` (a latent unit bug).
- **Fix**: (a) **Units are roles.** Keep `base_unit` canonical (stock + recipe math) and add a `stock_unit` (count/display unit) bridged by a `unit_conversion` row; one `resolveToBase(ingredientId, qty, unit)` resolver — base → explicit row (wins over family, D9) → same-family standard → throw — applied at EVERY stock-moving flow (receiving converts cost too so WAC stays per base). (b) **A sale is a menu-item event.** `recordSale` explodes `menu_item_ingredient` (qty ÷ yield ÷ servings × qtySold, unit-converted, one-level prep expansion), preflight-then-commit so a bad/cross-org line never partially depletes, writing a `consumption_log` row per ingredient tagged `menu_item_id` + `sale_id`. This reuses the existing recipe/consumption/yield-variance machinery instead of a parallel system, and it makes theoretical-vs-actual variance real for free. A thin `sale` header powers void (guarded against double-void) + idempotency (retry/CSV re-import safe). Verified with a 23-case real-DB suite.
- **Rule**: Model the domain before the storage. In F&B, the sellable thing is a **menu item** (priced, with a recipe), not an ingredient; depletion flows through the recipe in the ingredient's base unit, and the count/purchase/recipe units are distinct ROLES bridged by explicit conversions (industry-standard: Toast/Restaurant365/Apicbase). When you touch a shared quantity, convert to the canonical unit at EVERY boundary through ONE resolver — a per-flow ad-hoc conversion (or none) is how a "sold 150 ml" bug ships. Prefer per-row-content idempotency keys over whole-file digests (a file digest re-deducts every row on any single-row edit). CSV imports get a preview phase before anything mutates stock.

## 67. Units are physical reality: one KITCHEN unit per item; packaging converts only at the buy/receive boundary; a display lens is the wrong fix

- **Problem**: After building a "count unit display lens" (stock stored in ml, bottle as an optional per-item display factor), a stock panel still showed "500 mL" for wine. The user's correction exposed the design error: the lens left ml as the DEFAULT experience (every unconfigured item and every un-lensed surface leaks ml), and blanket-lensing would over-correct (flour would show as "bags" in a stock take — flour is counted in grams). Two latent bugs surfaced during the rework: the legacy PO receive path added received quantities with NO unit conversion ("2 cases" added 2, not 24), and consumption aggregations summed as-entered quantities across mixed units (poisoning forecasts and yield variance).
- **Fix**: Make the kitchen unit THE stored unit (`base_unit` = bottle for wine; stock 6000 ml → 8 bottles via an atomic `changeKitchenUnit` that converts stock ÷factor and per-unit costs ×factor incl. FIFO batches and supplier costs). Packaging (`purchase_unit`+`pack_qty`) exists only at ordering/receiving and converts at the boundary (qty AND cost). Recipes keep measured units via a content equivalence ("1 bottle = 750 ml") resolved by runtime division — never a stored repeating-decimal factor. One resolver serves every flow; `consumption_log.base_qty` (resolved at insert) is what aggregations sum. FOH consumables sell directly via a hidden auto-created 1:1 menu link — non-food never goes through recipe math.
- **Rule**: (a) Ask "what unit do you COUNT this in when it's sitting in the kitchen" and store THAT — a display lens over the wrong canonical unit means every new surface is a leak waiting to happen, while the right canonical unit makes every surface correct by default. (b) Purchase packaging is a boundary translation, not a stock unit: convert qty AND per-unit cost at the receiving instant, then never mention cases again. (c) When quantities can be entered in mixed units, store the resolved canonical qty on the row at insert (`base_qty`) — aggregations must never sum as-entered numbers. (d) A "1 X = N Y" equivalence stored as its N (divide at runtime) is exact; storing 1/N as a factor loses precision on non-terminating decimals.

## 2026-07-15 — A spec's claims about the code are not evidence

**Problem.** The storage-areas spec passed a CEO review and a 3-round adversarial spec loop
(self-scored 9/10, "zero unresolved decisions"), yet asserted three things about the codebase
that were simply false — each one would have shipped a silent stock-corruption bug:
1. "existing category-status machinery already enforces [every group submitted]" — it does
   not. `checkAndAdvanceSession` (stockTakeService.ts:518-521) and `submitSessionForReview`
   (:389) both exclude `NOT_STARTED` groups *by design*, to support cycle counts.
2. The E1 snapshot query joined `stock_take_line.session_id` — no such column (lines link via
   `category_id`) — and ordered by an approval-timestamp column that does not exist.
3. The "Unassigned" anti-join targeted a server-side item universe that doesn't exist:
   `openSession` creates no lines at all; the count sheet is a client-side filter.

The spec loop caught a *related* bug (per-line stock overwrite) and then trusted the very gate
that would have let a partial sum through anyway. Round 2 of verification found 6 more false
claims, all client-side surfaces ("Areas sub-tab in Stock Room" — there are no sub-tabs).

**Fix.** Verify every load-bearing claim against source before reviewing the design. Quote
file:line. A spec that says "verify the exact column name at implementation" has already told
you it is guessing — go look now, because that placeholder is where the bug hides.

**Rule.** Adversarial review of a *document* only checks the document against itself. Confidence
scores from a self-review are not evidence; a quoted line of source is. Before accepting any
plan's claim about existing behaviour: read the function, grep its callers, and check whether
the safety property it relies on is actually enforced — especially when the plan says
"already handled". Subagents hallucinate too: one reported `resolveToBase` and `convertToBase`
as different functions when `unitConversionService.ts:147` is
`export const resolveToBase = convertToBase;`. Re-check the claims that matter, including
your own reviewers'.

## 2026-07-15 — Read the wiki and these lessons BEFORE debugging (the answers were already here)

**Problem.** Spent roughly an hour on two problems this repo had already solved and
written down:
1. `pnpm db:push` hung and created zero tables. I diagnosed it twice, confidently and
   wrongly — first "the dev DB's drift", then "Postgres 18 vs drizzle-kit 0.30" — before
   reading `drizzle.config.ts` and finding it resolves `DEV_DATABASE_URL` BEFORE
   `DATABASE_URL`, so my override was silently ignored and every "fresh DB probe" was
   actually pushing at the drifted dev DB. **Lesson #54 already documents this exact
   config behaviour. Lesson #56 already says push is unusable on this DB and that new
   tables go in via targeted idempotent DDL scripts** — which is what I eventually
   re-derived and wrote as `migrateStorageAreas.sql`.
2. Turnstile blocked headless browser QA of login. I stopped and asked the user how to
   proceed. **`wiki/log.md` 2026-07-02 already documents the answer**: a local clone has
   no Turnstile config, and you bootstrap local login with Cloudflare's test keys
   (`1x00000000000000000000AA`).

**Root cause.** I never read `wiki/index.md` or `tasks/lessons.md` at session start. This
project's CLAUDE.md mandates both ("Read `wiki/index.md` ... before doing any work";
"Review lessons at session start"). Skipping them didn't just cost time — it produced
confident wrong diagnoses in front of the user, which cost trust that the code never lost.

**Rule.** Read `wiki/index.md` and skim `tasks/lessons.md` headers at session start, and
grep both the MOMENT a tool misbehaves — before forming any theory about versions,
infrastructure, or the environment. In a repo that keeps a lessons file this good, "I hit
a weird tooling problem" should mean "grep lessons.md", not "start guessing". The most
expensive mistakes today were not in the code; they were re-deriving documented knowledge
out loud and getting it wrong on the way.

**Only genuinely new fact worth keeping:** this machine has a stopped **pg16** cluster on
port 5433 (`sudo pg_ctlcluster 16 main start`) — CI's exact Postgres version. Use it to
reproduce the CI `db:push` path locally instead of theorising about version skew. Pointed
at a fresh pg16 DB with `DEV_DATABASE_URL` set, `db:push` completes cleanly (exit 0) and
builds all tables with CHECKs enforcing. Stop it again when done.

---

## #57 — Raw `sql\`\`` templates silently break on JS `Date` (2026-08-02)

- **Problem**: Every delivery receipt 500'd with *"Internal server error"*. The real error was
  `TypeError [ERR_INVALID_ARG_TYPE]: The "string" argument must be of type string ... Received an
  instance of Date`, thrown by the `postgres` driver's `Buffer.byteLength()`. Cause:
  `wacService.recompute` did ``sql`... updated_dttm = ${now}` `` with `now = new Date()`.
- **Fix**: Bind `${now.toISOString()}::timestamptz`. Raw `sql` carries no column type
  information, so Drizzle passes the value through untyped; the typed builder
  (`.set({ updatedDttm: new Date() })`) knows the column is a timestamp and serialises correctly.
- **Rule**: Never interpolate a `Date` into a raw `sql` template. Use an ISO string with an
  explicit `::timestamptz` cast, or `now()` in SQL. Reach for the typed builder when you can.
  When fixing one instance, sweep the repo for the whole class — the bug is invisible until the
  statement actually executes, and unit tests with mocked transactions will not catch it.

## #58 — A fix that guards one direction of a two-way inconsistency is half a fix (2026-08-02)

- **Problem**: `startSession` was fixed on 2026-08-01 to resume an ACTIVE receiving session when
  the PO read `RECEIVING`. The DB also produces the inverse — PO `SENT` with an ACTIVE session,
  because `cancelSession` resets the PO unconditionally — and that state still dead-ended on
  *"A receiving session is already in progress for this PO"* with no UI path to resume OR cancel.
- **Fix**: Look the ACTIVE session up *before* branching on PO status, so either direction of
  disagreement resumes and repairs the status.
- **Rule**: When two columns can disagree, enumerate BOTH directions of the disagreement before
  calling it fixed. Fixing the direction the bug report happened to show leaves the mirror image
  live — and it will surface later looking like a brand-new bug.

## #59 — Sibling hook instances hold independent copies of the same data (2026-08-02)

- **Problem**: After confirming a receipt the queue emptied but the "Receive" tab badge kept
  counting the delivery. `PurchasingPage` and `ReceiveQueue` each call `usePurchaseOrders()`, so
  each owns a separate `pos` array; refreshing one leaves the other stale.
- **Fix**: `ReceiveQueue` takes an `onChanged` prop and calls it on exit so the parent refreshes
  its own copy.
- **Rule**: Calling the same fetching hook in a parent and a child creates two independent caches,
  not one shared one. Either lift the data to the common ancestor and pass it down, or give the
  child an explicit change callback. Verify in a browser — this class of bug is invisible to unit
  tests and to API-level checks.

## #60 — Mocked tests verify code shape, not system state (2026-08-02)

- **Problem**: In one session, five defects surfaced that 660 passing tests had not caught:
  `confirmReceipt` 500'd on *every* receipt (Date bound into raw SQL); a PO sat `SENT` with an
  orphaned ACTIVE receiving session; two ACTIVE sessions existed for one PO; `preferred_unit_cost`
  was NULL catalog-wide so yield variance computed $0 and reported a fictional 100% favourable
  variance for every dish; 108 of 110 stocked items had no FIFO cost layer. The user's reaction —
  "your tests never do regression and now we are wasting time surfacing these gremlins" — was
  correct. Every one of those is invisible to a test that mocks the database, because a mock
  asserts what the code *does with a fake*, never what the live system *is*.
- **Fix**: `scripts/checkCatalogIntegrity.ts` — 8 invariant checks that run pure SQL against a
  REAL database, plus `checkCatalogIntegrity.test.ts` which fails on any `error`-severity
  violation. Each check states its invariant AND names the incident it prevents, so a future
  failure explains itself instead of being a puzzle. `warn` severity exists for
  legitimately-degraded states so nobody learns to ignore a red test. Exposed as
  `pnpm --filter @culinaire/server db:check` for use as a pre-deploy gate.
- **Rule**: For anything backed by a database, a mocked unit test is necessary but never
  sufficient. Every invariant that *should* be impossible to violate needs a real-DB assertion,
  and that check must be proven to FIRE — inject the violation inside a transaction and roll it
  back. A check that has only ever passed is not a check, it is decoration. Prefer one honest
  SELECT over a hundred mocked expectations.

## #61 — A missing cost must never read as a free ingredient (2026-08-02)

- **Problem**: `yieldVarianceService` summed actual cost with
  `COALESCE(i.preferred_unit_cost, 0)`. That column is trigger-maintained and was NULL for the
  whole catalog, so actual cost was $0 and every dish reported a 100% favourable variance — a
  plausible-looking number that was entirely fictional. Every sibling consumer
  (`orderGuideService`, `menuIntelligenceService`, `saleService`) correctly coalesced to
  `unit_cost`; this one path coalesced to zero.
- **Fix**: Fall back `preferred_unit_cost → unit_cost`, and count rows where BOTH are null. If any
  exist, return a new `"uncosted"` status rather than publishing an understated variance —
  matching the existing `"thin-data"` philosophy of an honest empty state over a confident wrong
  number.
- **Rule**: `COALESCE(x, 0)` on a money column is a bug unless zero is genuinely a valid price.
  Missing data must degrade to a visible empty state, never to a number that looks like an answer.
  When adding a fallback chain, grep how every sibling consumer resolves the same field — an
  inconsistent chain is the tell.

## #62 — "Flaky tests" were two concrete bugs plus one real isolation defect (2026-08-02)

- **Problem**: 6 real-DB tests failed intermittently and had been written off as flaky. Treating
  them as noise hid three unrelated causes.
- **Cause 1 — timeout vs latency.** 5 of 6 failures were `Test timed out in 5000ms`. The dev
  database moved from local Postgres to a remote Render instance; every query now pays ~200ms+
  network latency, and vitest's 5s default was sized for local. Fixed by `testTimeout`/
  `hookTimeout` of 30s, and by correcting the vitest config comment that still claimed "one local
  Postgres". Mocked tests are unaffected — they finish in ms either way.
- **Cause 2 — a sleep standing in for synchronisation.** `advisoryLock.test.ts` fired two
  `withAdvisoryLock` calls via `Promise.all` and had the winner sleep 150ms, assuming the two
  transactions would overlap. A probe measured the second transaction opening **216ms** after the
  first: the first committed and released before the second began, so both acquired legitimately
  and `runs === 2`. The lock was never broken — the test was. Replaced the sleep with an explicit
  handshake (the contender only attempts once the holder is provably inside the lock).
- **Cause 3 — a live dev server was racing the test suite.** `brainIntegration.test.ts` failed
  intermittently (~40%) only in full-suite runs; alone it passed 23/23 every time. The failing
  assertion was `expected 0 to be greater than 0` — the test counted the pending `brain_memory`
  rows IT had just seeded and found none. Root cause: `pnpm dev` runs `runBrainWorkerTick()` every
  **15 seconds** (`BRAIN_WORKER_INTERVAL_MS`) against the same shared remote dev database. The
  server claimed and embedded the test's rows mid-run. That explains the rate (whether a 15s tick
  landed in the window), the moving target, and why isolation passed.
  Fixed by gating all 10 scheduled jobs behind `isProductionProcess()` — ON in production, OFF
  otherwise, `ENABLE_SCHEDULED_JOBS=1` to override. Proven: a hand-inserted pending row stayed
  `pending`/`attempt_count=0` for 40s with the dev server live (previously claimed within 15s),
  then **5 consecutive full-suite runs at 674/674**.
- **A wrong fix shipped first, and only a baseline caught it.** I had hypothesised foreign pending
  rows and written a helper to park them. Measured: the paired repro went from **29/29 passing to
  4 failures**. Reverted. I only knew because I re-ran the same command with the change stashed
  instead of trusting that the file passed in isolation.
- **Rule**: Never label a test "flaky" and move on — it is a defect report with the stack trace
  missing. Ask "what else writes to this database?" before touching the test: a dev server,
  scheduled job, or colleague's session competing on shared state produces textbook
  "flakiness" that no amount of test-side work will fix. Timed background jobs must never run
  against a shared dev database by default. And ALWAYS baseline a fix by stashing it and re-running
  the same command — a fix that only ever made things worse is indistinguishable from one that
  worked, if you never measure the before. Run it in isolation first: still failing means a real bug, passing means shared state
  or timing. And never synchronise a concurrency test with a sleep; sleeps encode an assumption
  about latency that a slower environment silently invalidates, converting a passing test into a
  lie about what the code guarantees. Measure the timing before assuming the product is at fault.

## #63 — Never `git checkout --` a file that holds other uncommitted work (2026-08-02)

- **Problem**: I made a premature edit to `PurchaseOrderList.tsx`, was told to audit before
  changing anything, and reverted with `git checkout -- <file>`. That file also held two
  *earlier* uncommitted changes from the same session — a receipt header and an actual-cost
  arrow — and both were destroyed. It surfaced only because a verification screenshot showed a
  feature that had worked an hour earlier was missing.
- **Fix**: Restored both blocks by hand and re-verified in the browser.
- **Rule**: `git checkout -- <file>` discards EVERYTHING uncommitted in that file, not just the
  last edit. Before reverting, check `git diff <file>` for other work. Undo a single edit with a
  targeted reverse-edit instead. And commit working increments — a restore point I had flagged
  as overdue several times would have made this a non-event.

## #64 — Assert counts in codemod scripts; a failed assert is a feature (2026-08-02)

- **Problem/Fix**: A script wiring a prop into `<TransferRow>` asserted 2 call sites. There were
  3. The assert threw before the write, so the file was left untouched instead of two-thirds
  patched — which would have typechecked in some shapes and shipped a row that silently ignored
  the deep-link.
- **Rule**: Every scripted multi-site edit asserts the expected occurrence count BEFORE writing,
  and writes only after every replacement succeeds. A wrong count is information, not an
  obstacle — it means the mental model of the file was wrong.

## #65 — A real-DB test with no availability gate fails CI on infrastructure, not on truth (2026-08-04)

- **Problem**: `checkCatalogIntegrity.test.ts` called `runIntegrityChecks()` against a live
  database from a bare `describe(...)`. It passed locally because `.env` supplies
  `DATABASE_URL`, and failed CI's unit job — which has no database — with
  `DATABASE_URL environment variable is required`. Green locally, red on the PR.
- **Fix**: Gated it on a reachable database (`describe.runIf(dbAvailable)`), matching every
  other real-DB test in the repo. Verified both directions: 2 passed with a DB, 2 skipped and
  0 failed without one.
- **Rule**: A test that touches a real database is gated on that database being reachable, or
  it is mocked. There is no third option. Before adding one, ask where it can *meaningfully*
  run — moving this into the integration job would have been worse than skipping, because that
  job's Postgres is an empty throwaway where org 2 has no catalog and all 8 checks would pass
  vacuously. A gate that skips honestly beats a green test that proves nothing.
- **Also**: "passes locally" is not evidence about CI when the two have different environments.
  The difference *is* the test surface.

## #66 — "Say the word and I'll fix it" is leaving it unfixed (2026-08-04)

- **Problem**: I finished a ship, noticed 7 stale local branches, and closed with "I left them
  alone — say the word if you want them pruned." Same shape as flagging a broken UI instead of
  fixing it. The user had already said, plainly, "we do not leave things unfixed."
- **Fix**: Checked merge status (all 7 fully merged into `main`, zero unique commits), deleted
  them, pruned `origin`. Took under a minute — less time than writing the sentence asking.
- **Rule**: If I notice something wrong and can verify it is safe to fix, fix it. Do not convert
  a task into a question to hand back. Ask only when the fix is genuinely destructive, genuinely
  ambiguous, or outside what was requested — and "is this safe?" is usually a question I can
  answer myself with one command (`git branch --merged`), not one to pass to the user.
- **The check still happens.** Fixing without asking is not fixing without looking: verify the
  safe path first (here: nothing unmerged), then act. Acting blind is the opposite failure.

## #67 — Branch BEFORE editing, not after committing (2026-08-04)

- **Problem**: Committed directly to `main` twice in one session — once for `wiki/log.md`, again
  for lesson #66 an hour later, after already catching and fixing the first one. Both times I
  finished a merge, stayed on `main`, and committed follow-up work without looking at where HEAD
  was. Noticing a mistake once did not prevent repeating it.
- **Fix**: `git reset --soft HEAD~1`, branch, re-commit. Safe both times only because neither had
  been pushed.
- **Rule**: After ANY merge or `checkout main`, the next write to the working tree starts with
  `git checkout -b`. Check `git branch --show-current` before `git add`, not after `git commit`.

## #68 — venue-local-time helpers only went one direction (2026-09-07)

- **Problem**: `rosterService.ts` had `toVenueLocalDate`/`toVenueLocalTime` (UTC instant → venue-local
  string) but nothing for the reverse — venue-local wall-clock time on a given date → the correct UTC
  instant, accounting for that venue's `ianaTimezone` and any DST offset on that specific date. The
  Roster Scheduling Templates design needed exactly this (template says "Mon 9am-5pm" in venue-local
  time; generation must produce a UTC `startDatetime`) and the gap only surfaced during outside-voice
  review, not the first design pass.
- **Fix**: Added `resolveVenueLocalToUtc(dateIso, hhmm, ianaTimezone)` as a new pure helper using
  `Intl.DateTimeFormat`'s offset lookup for the target date (not a fixed offset), so it's correct
  across a DST transition.
- **Rule**: A local→UTC helper and a UTC→local helper are not symmetric-for-free — one direction
  existing in the codebase is not evidence the other direction was ever needed or written. When a new
  feature needs the reverse conversion, check for it explicitly; do not assume it's just "the other
  side" of code that already works.

## #69 — the reachable mutation path was `updateRole`, not `deleteRole` (2026-09-07)

- **Problem**: Outside-voice review flagged a test scenario ("role belonging to a template gets
  deleted") as unreachable, but the actual bug-relevant path was a role's `storeLocationId` being
  changed via `updateRole` — a role is rarely deleted once shifts reference it, but its venue *can*
  be edited, silently invalidating any template row that assumed the old venue. Assumed "role becomes
  invalid" meant deletion without checking which mutation functions on `roleService`/`rosterService`
  actually exist and are reachable from the UI.
- **Fix**: Corrected the design doc and test plan to cover `updateRole`'s venue-change path instead,
  confirmed via grep that `updateRole` (not `deleteRole`) is the actually-callable mutation for this
  case.
- **Rule**: When a design doc's edge case says "X gets deleted/changed," verify which mutation
  function is actually reachable in the code before writing the test scenario around it — don't
  infer the mechanism from the English description of the edge case.

## #70 — an option's own text can under-specify the fix it proposes (2026-09-07)

- **Problem**: Presented an AskUserQuestion option as "reuse the existing 23505 unique-violation
  catch pattern" for a concurrent-generation race, without specifying a real backing unique
  constraint — as written, the try/catch would never actually fire, since nothing would violate
  anything. The user picked the option (reasonably — the option text sounded complete), and only
  after that did the gap register.
- **Fix**: Completed the mechanism before moving on: added the two nullable `shift` columns
  (`sourceTemplateRowId`, `generatedForWeekStart`) plus a real unique index on the pair, making the
  `23505` catch meaningful. Flagged the correction explicitly to the user rather than silently
  patching it in.
- **Rule**: Before finalizing an AskUserQuestion option that names an existing pattern ("reuse X"),
  check that the concrete mechanism the pattern depends on (here: a real unique constraint) is
  actually present or will be added — a familiar pattern name is not the same as a complete fix.
  Post-merge is the highest-risk moment for this, because `main` is exactly where you just landed.

## #71 — a "soft delete" row still occupies its own unique key (2026-09-07)

- **Problem**: While implementing `generateWeekFromTemplate`, a bare `INSERT` + `23505` catch on
  the new `idx_shift_template_week_unique` (on `sourceTemplateRowId, generatedForWeekStart`)
  correctly closed the double-click concurrency race, but broke the design doc's OWN stated
  rollback semantics ("a cancelled generated shift never blocks regeneration of that slot") — a
  cancelled shift is never deleted, only status-flipped, so it still occupies that unique key
  forever. A TDD test written against the design doc's own rollback bullet ("cancel, then
  regenerate the same slot") caught this immediately: `{created:0, skipped:1}` instead of
  `{created:1, skipped:0}`.
- **Fix**: Replaced the bare insert with `.onConflictDoUpdate({target: [...], setWhere: eq(status,
  "Cancelled"), ...})` — the exact idiom `insertOrReactivateAssignment` already established
  earlier this session for the identical shape of problem (a Declined assignment blocking
  re-assignment). A genuine concurrent double-click still resolves correctly: the loser's
  `setWhere` doesn't match a still-Draft row, so it returns nothing (no exception) rather than a
  duplicate.
- **Rule**: Any time a "soft delete" / status-flip pattern (Cancelled, Declined, Removed — never a
  real `DELETE`) coexists with a unique constraint meant to prevent duplicates, a bare insert +
  exception-catch is not enough — the old row's status-flipped-but-still-present state IS the
  conflict. Use `onConflictDoUpdate` with a `setWhere` guard on the "safe to overwrite" status
  instead, and write the "cancel then redo" test explicitly; don't assume a race-closing fix that
  works for the fresh-insert case also works for the revival case without testing it separately.

## #72 — a real seed can collide with a test's hardcoded fixture date, in a SHARED dev DB (2026-09-07)

- **Problem**: A full `TENANT_IT=1` regression run failed with `duplicate key value violates
  unique constraint "idx_public_holiday_unique"` inside `roster.integration.test.ts`'s
  `beforeAll` — a `PostgresError`, not an assertion failure, crashing the entire describe block
  (every test in the file reported as failed). Root cause: earlier this session, the real AU
  public-holidays seed script (225 rows, 2026-2027, all 8 jurisdictions) ran against the same
  shared dev DB this test suite also uses. That test's own fixture hardcodes `VIC` +
  `${currentYear}-01-01` ("New Year's Day") — a real, now-seeded date — and the table's unique
  index is on `(jurisdiction, holiday_date)` only, not the name, so the test's own differently-named
  row collided with the real one. A second test in the same file (`12-26`, "Boxing Day") had the
  identical latent collision, just never reached because the `beforeAll` crash aborted the file
  first.
- **Fix**: Two different fixes for two different cases. (1) Where the test's OWN assertion
  specifically depends on the real calendar date (the Jan-1 `isPublicHoliday` tests) — the date
  can't move, so the insert uses `.onConflictDoNothing()` and reuses whichever row already exists,
  leaving the tracked id `undefined` (skipping its own `afterAll` delete) when it didn't create the
  row — a test must never delete real seeded data it doesn't own. (2) Where the date was
  incidental to the test's own made-up scenario (the Dec-26 partial-day-threshold test) — moved to
  a verified-free date (Dec 27) instead, since reusing the real (non-partial-day) Boxing Day row
  there would have silently changed what the test was actually exercising.
- **Rule**: A hardcoded date in a test fixture against SHARED reference data (`public_holiday`,
  `award_rule` — anything with no `organisationId`) is safe only until real data gets seeded into
  the same database. Before hardcoding such a date, either verify it's free of realistic real-world
  collisions and won't need to be (an arbitrary/incidental date, safe to move if it ever collides),
  or — if the test's assertion is genuinely ABOUT that specific real date — make the insert
  conflict-tolerant and never let cleanup delete a row the test didn't create itself.

## #73 — a role-based refactor that didn't reach every gate (2026-09-08)

- **Problem**: User reported "Alex Charasse is org admin but can't view the Org Admin page."
  Investigation surfaced TWO independent bugs stacked on top of each other:
  1. `ProfilePage.tsx`'s org/role-fetch effect had `useEffect(..., [])` — empty deps — whose async
     body read `user?.userId` (from `useAuth()`, which starts `null` and resolves later via its own
     `GET /api/auth/me`). A real, ordinary race: if that effect fired before auth resolved, it
     permanently captured `user = null`, the `.find()` matching "am I in the members list" never
     matched, and `myOrgRole` stayed stuck at its default `"member"` forever — hiding every
     admin-gated section of the page for the rest of that session, silently.
  2. Even with (1) fixed, `organisationService.ts`'s `updateOrganisation`/`regenerateJoinKey` still
     checked `organisation.createdBy !== userId` — a leftover from BEFORE the "Org members list +
     role-based admin controls" feature (git commit `7a16311`) introduced *promotable* admins via
     `userOrganisation.role`. That commit correctly updated member-management endpoints
     (`updateMemberRole`/`removeMember`) to check `role === "admin"`, and correctly updated the
     client's admin-gated UI to check the same — but never touched these two functions, which kept
     checking the OLD single-owner model. A member promoted to admin via the Team Members "Make
     Admin" button could see the Edit Organisation UI (once bug 1 was fixed) but got a confusing
     400 the moment they tried to save, because the server still only trusted the literal creator.
- **Fix**: (1) `[user?.userId]` instead of `[]` — same pattern already used correctly two effects
  above it in the same file (`useEffect(() => setName(user?.userName ?? ""), [user])`), just missed
  in this one. (2) Replaced the `createdBy` check with the same `getMembership(...).role === "admin"`
  check `updateMemberRole`/`removeMember` already use — `createdBy` is always also `role: "admin"`
  by construction (set at creation), so the creator keeps working; promoted admins now do too.
- **Rule**: When a role-based permission model replaces a single-owner one, grep for EVERY existing
  check against the old owner field (`createdBy`, `ownerId`, etc.) across the whole feature — a
  role-based refactor that updates the obviously-related endpoints (member management, nav/UI
  gating) but misses an older, less-obvious function (org profile edit, key rotation) leaves a
  trap that only surfaces later, for a specific non-creator admin, in a specific action — exactly
  the shape of bug a quick manual test with the ORIGINAL admin account would never catch.

## #74 — a screenshot found the actual page; my own reasoning had picked the wrong one (2026-09-10)

- **Problem**: After fixing #73, the user reported "still can't see Alex's Org Admin page" and sent
  a screenshot of the sidebar account menu — a completely different component
  (`components/layout/UserMenu.tsx`) than the one I'd fixed (`ProfilePage.tsx`'s Organisation tab).
  It showed "Alex Charasse / Subscriber" — `UserMenu.tsx:39`'s `const primaryRole = user.roles[0]
  ?? "Subscriber"`. Alex holds two global roles (`Subscriber`, `Operations Admin`); which one
  happened to be `roles[0]` was arbitrary — `authService.ts`'s `getUserWithRolesAndPermissions`
  fetches `userRole` joined to `role` with no `ORDER BY` at all, so the array order is whatever
  Postgres's unindexed scan happens to return, not "most privileged first" or any deliberate rule.
  This was almost certainly the user's ORIGINAL complaint two turns earlier ("why is his role just
  Subscriber now") — I diagnosed and fixed a real, adjacent bug instead of this one, because
  nothing in the conversation up to that point named the actual component on screen.
- **Fix**: Show every held role, not an arbitrary single one — `user.roles.join(", ")`. No new
  "which role is more important" heuristic invented; the array's own order was never meaningful,
  so displaying the whole set is both simpler and strictly more correct than picking one.
- **Rule**: When a user reports "I don't see X" and a fix doesn't resolve it, don't assume the fix
  was incomplete or re-litigate the same component harder — ask what's literally on screen (or
  wait for a screenshot) before going deeper. A single screenshot located the real component in
  one turn; the two prior turns of text-only description had been about a real bug, just not the
  one on screen. Every symptom the user narrates first is not guaranteed to be the same feature.

## #75 — "show everything" is the lazy fix, not the correct one, when the real ask is "rank and pick" (2026-09-10)

- **Problem**: Fixed #74 (`UserMenu.tsx`'s arbitrary `roles[0]`) by joining ALL of a user's roles
  into the badge (`user.roles.join(", ")`). Technically stopped hiding information, shipped fast —
  but was the wrong UX call. User, correctly and bluntly: a sidebar identity badge should show ONE
  thing, the user's highest-level role, not a comma-mashed list that truncates illegibly
  ("Subscriber, Operation...") the moment someone holds more than one role. "Show everything" is
  the shape of fix you reach for under time pressure specifically because it avoids having to
  define what "highest" even means — it dodges the actual design question instead of answering it.
- **Fix**: Went back to a single-role display, but fixed the data instead of papering over it.
  `authService.ts`'s `getUserWithRolesAndPermissions` now orders `roles[]` by how many permissions
  each role actually grants (descending, `LEFT JOIN role_permission ... GROUP BY ... ORDER BY
  count(...) DESC`) — verified against real seeded data first (`Administrator` 30 perms,
  `Operations Admin` 26, `Paid Subscriber` 22, `Subscriber` 12 — a clean, real hierarchy, not
  invented). `roles[0]` is now genuinely "this user's highest role." `UserMenu.tsx` goes back to
  displaying just `roles[0]`, now correct instead of arbitrary. Permission-count-as-rank was chosen
  specifically because it needs no hardcoded role-name list to maintain — this app supports
  admin-created custom roles (`role` table's own doc comment), and a name-based rank table would
  silently misrank every future one.
- **Rule**: When "just show all of it" removes an arbitrary-selection bug, check whether the UI
  slot was ever meant to hold a LIST — a single-line identity badge wasn't. If the real fix is
  "pick correctly," find or build the actual ranking signal (here: permission count, already
  sitting in the DB) rather than dodging the ranking question by displaying the whole set.

## #76 — a "5s ceiling" that only wrapped half the work is worse than no ceiling at all (2026-09-18)

- **Problem**: `documentOcrService.ts` claimed OCR pre-fill "always resolves within 5s" via
  `Promise.race([recognizeWithTimeout(buffer), timeout])`, but the race only wrapped
  `worker.recognize()` — `getWorker()`'s `createWorker()` call ran before the race even started.
  Live in QA: a compliance-document upload whose tesseract worker init hung didn't just miss the
  5s budget, it froze the **entire Node event loop** — confirmed by `/api/health` going
  unresponsive to every user, not just the uploader. Two occurrences of this during one QA session
  exhausted the dev machine's swap and got `earlyoom` to kill the Vite dev server outright.
- **Fix**: Moved the actual tesseract.js work into a dedicated `worker_threads` Worker
  (`documentOcrWorker.ts`). The timeout now calls `worker.terminate()`, which ends the thread
  regardless of what it's stuck on — a guarantee a same-thread `Promise.race` can never give
  against a synchronous/blocking native or WASM call, because the timer itself needs the event
  loop free to fire.
- **Rule**: A documented timeout around a multi-step async operation (init + do-the-work) has to
  wrap ALL of it, not just the step that seemed likely to be slow — the step you didn't bother
  timing is exactly the one that eventually hangs. And when the risk is a blocking call (native
  bindings, WASM init, anything that could occupy the OS thread synchronously), a same-thread
  `Promise.race` is not a real backstop — only a separate thread/process with a hard `.terminate()`
  actually bounds it, because a blocked event loop can't run the timer that was supposed to save it.

## #77 — a bare "YYYY-MM-DD" parses as UTC midnight; lte() against it only matches that first instant (2026-09-18)

- **Problem**: `publishRoster` and `listShifts` both compared a shift's `startDatetime` with
  `lte()` against a bare "to" date string parsed via `new Date("YYYY-MM-DD")` — which is UTC
  midnight, the very *first* instant of that day. Any shift starting later in the day (i.e. almost
  every shift, in any timezone east of UTC or any evening shift at all) fell outside the range and
  was silently dropped from the query — not published, not held back with a reason, just invisible.
  `getWeekCalendar` already had the correct fix (`lt()` against the *next* day's midnight) with a
  comment explaining exactly this bug, but it was never applied to its two siblings — found live
  when publishing a roster reported "0 shifts published" with zero held-back reasons at all, for a
  shift whose only real blocker (public holiday consent) had already been resolved.
- **Fix**: Added one shared `parseFilterDateEnd()` helper (exclusive next-day boundary) and used it
  with `lt()` in all three places instead of duplicating the `+24h` computation ad hoc.
- **Rule**: When a comment in one function names a bug class ("lte() against a bare date only
  matches its first instant") and the fix pattern, grep for every *sibling* function doing the same
  bare-date range comparison — a documented fix that isn't propagated to the other call sites doing
  the identical thing isn't a fixed bug class, it's a bug that now has one correct example and N
  wrong ones sitting right next to it. This is the second time this general timezone/UTC-day bug
  class has bitten this codebase (see `dates.ts`'s own doc comment, referenced in `rosterService.ts`
  around `assertHolidayCalendarLoaded`) — worth a project-wide grep for `parseFilterDate\(` and
  raw `new Date("YYYY-MM-DD")` comparisons the next time this class of bug is suspected anywhere.

## #78 — `pnpm -w tsc` is not `pnpm tsc:check`; the former emits raw build output into every package's own `src/` (2026-09-18)

- **Problem**: Ran `pnpm -w tsc` (not a defined script) at the repo root as an ad-hoc "full
  typecheck," expecting `--noEmit` behaviour. Because it isn't a package.json script, pnpm resolved
  it to the raw `tsc` binary against the root project-references tsconfig, which — for composite
  referenced projects — emits `.js`/`.d.ts`/`.map` files even without `--noEmit` on the CLI (project
  references require real emission for downstream projects to consume). This wrote 1,181 compiled
  files directly into `packages/client/src/` alone (plus server, plus shared) — silently, no error,
  "clean" exit. The client's compiled `.js` twins contain literal JSX syntax (tsc's `--jsx` output),
  which Vite's `.js` loader can't parse, so the very next `pnpm test` run failed 42 of 49 client
  test files with "invalid JS syntax" — looking exactly like a catastrophic regression, for a
  session that hadn't touched any of those files.
- **Fix**: `git clean -ndX` (dry run) confirmed every stray file was already gitignored — safe to
  `git clean -fdX packages/{client,server,shared}/src` and delete them all, then re-ran with the
  actual project scripts: `pnpm tsc:check` (→ `turbo run tsc:check`, each package's own
  `tsc -b --noEmit` or `tsc --noEmit`) and `pnpm test`. Both clean afterward — confirming the
  client-test carnage was 100% self-inflicted by the wrong command, not a real regression.
- **Rule**: This repo's real regression-check commands are `pnpm tsc:check` and `pnpm test` (root
  package.json scripts, each with a `--noEmit`-safe pipeline) — never a raw `pnpm -w tsc` or
  `npx tsc` at the root. When a workspace uses TS project references (`composite: true`), a bare
  `tsc` invocation without a script wrapper can emit real files into `src/` even though intuition
  says a type-check-only command "obviously" wouldn't write anything. If a from-nowhere test
  failure spans dozens of unrelated files right after a typecheck command, check `git status`
  (or `find src -name "*.js" -newer package.json`) for stray compiled output before assuming a
  real regression.

## #79 — killing a long integration test early is worse than letting it run: it skips afterAll and leaves permanent debris (2026-09-18)

- **Problem**: Wrapped slow real-DB `roster.integration.test.ts` runs in `timeout 90` twice
  (against a suite where individual tests take 5-40s each over the known Singapore-latency
  connection). Both got SIGTERM'd mid-suite, before the file's `afterAll` could run its cleanup —
  leaving 2 entire fake organisations, 6 fixture users, and 122 dependent rows (shifts,
  compliance_document, roster_role, audit_log, etc.) permanently orphaned in the shared dev DB.
  This silently broke an UNRELATED test a session later: `compliance.integration.test.ts`'s expiry
  scan asserted an exact global `scanned` count, which the leaked rows (plus one legitimate
  document from this same session's own manual QA) inflated from 2 to 20, then to 3.
- **Fix**: Ran the file to genuine completion with no artificial timeout (409s, all 38 passed,
  confirmed cleanup fired correctly on an uninterrupted run) before concluding the cleanup logic
  itself was fine. Deleted the 122 orphaned rows in FK-dependency order (shift_assignment → shift
  → roster_role_document → roster_role → compliance_document → user_organisation → audit_log →
  store_location → organisation → user). Separately fixed the OTHER test's fragile exact-count
  assertion (see below) since real usage will always be able to add more matching documents.
- **Rule**: Never wrap a real-DB integration test command in an aggressive `timeout` guessed from
  how long it "should" take — check actual per-test timing first (or just don't cap it) if the
  suite is unfamiliar. A killed test process skips `afterAll`/`finally` cleanup entirely, and for
  a suite that creates real organisations/users, that debris doesn't just vanish — it accumulates
  in the shared dev DB and can break some completely different test's assertions in a future
  session, in a way that looks like a fresh regression but is actually inherited damage from an
  impatient timeout weeks or sessions earlier.

## #80 — an "exact count" assertion against a shared, growing database is a ticking test (2026-09-18)

- **Problem**: `compliance.integration.test.ts`'s expiry-scan tests asserted
  `expect(result).toEqual({ scanned: 2, notified: 1, expired: 1 })`. `scanned` comes from
  `selectCandidates()` in `complianceExpiryJob.ts`, which is deliberately GLOBAL — no
  `organisationId` filter, because the real production cron job has to scan every org, not one.
  The test's exact-count assumption only ever held because the dev DB happened to have zero OTHER
  non-Archived, dated compliance documents at the moment it was written. It broke for real the
  moment that stopped being true (orphaned rows from #79, plus one legitimate document from a
  manual QA session elsewhere in this same org).
- **Fix**: Kept `notified`/`expired` as exact assertions — those two ARE correctly scoped, since
  they only increment for documents that actually match today's specific rule/alert-day, which
  nothing else in a shared DB would coincidentally do. Changed `scanned` to
  `toBeGreaterThanOrEqual(2)` — a lower bound that verifies this test's own two documents were
  included without asserting anything about what else exists in the database.
- **Rule**: When a function is deliberately un-scoped (global by design, not by oversight — check
  the function's own doc comment or its production call site before assuming it's a bug), a test
  against a SHARED, persistent database can only assert exact counts for the fields that are
  actually scoped to the test's own fixtures. Anything that aggregates across the whole table
  (a total count, a sum, "how many rows exist") needs a lower-bound or delta assertion instead —
  an exact equality there isn't testing the code, it's silently asserting "nothing else in this
  database will ever change," which is false by construction in a DB other tests and other people
  also write to.

## #81 — before calling a QA finding "a bug fix," prove the buggy code path is actually reachable (2026-09-18)

- **Problem**: Testing CV-D3 ("expired sorted before expiring" in the compliance dashboard's
  "N staff need attention" card), found `ComplianceDashboard.tsx` sorted that list alphabetically
  by name while `StaffComplianceTable.tsx` sorted the table underneath it worst-status-first via a
  shared `sortWorstFirst` helper — a real-looking inconsistency, and the module's own doc comment
  even claims "the exact same severity rule ... as this table uses for its own sort." Started
  fixing it (exported `sortWorstFirst`, used it in the dashboard) before writing the regression
  test — and the failing-first test proved the "fix" changed nothing: `isCompliant()` only lets
  expired/rejected/missing into that list (severity 4), and expiring/pending count as compliant
  (severity < 4) by design — so every item ever reachable in that list is tied at the same
  severity, and `sortWorstFirst`'s comparator always falls through to the exact same alphabetical
  tiebreak the "buggy" code already did. Reverted the change; documented the real finding instead
  (the literal ordering claim isn't observable given the current compliance threshold, which isn't
  a bug — expiring being a "warning not a failure" is the stated design).
- **Rule**: "Write the failing test first" isn't just about test discipline — it's the actual
  falsification step. A code-reading diff that "looks like" the fix a doc comment implies can still
  be a no-op if the two branches are never fed inputs that would make them disagree. Before
  reporting a QA finding as Fail → Fixed, get the pre-fix test to actually fail red; a "fix" whose
  test passes unchanged before AND after the edit was never fixing anything observable, and the
  edit should be reverted, not kept as a shrug-worthy "harmless cleanup."

## #82 — an "impossible" test-plan scenario is worth a targeted DB write, but check the classifier first and have a code-reading fallback ready (2026-09-18)

- **Problem**: CV-D2 needed exactly one non-compliant staff member to screenshot the AnchorCard's
  single-item branch, but the shared dev org naturally had two. A direct `INSERT INTO
  compliance_document (... verification_status='Verified' ...)` to bring one into compliance was
  blocked by the Bash auto-mode classifier (same as the earlier password-table block this session)
  — DB writes that look like they could touch trust/verification state get flagged regardless of
  which table. Rather than stall on it, fell back to reading `AnchorCard.tsx`'s `count === 1`
  branch directly (named item, one button, `border-l-4 border-l-red-500`) and combined that with
  the live-confirmed count=0 and count=2 states to cover the count=1 branch by construction.
- **Rule**: When a live-isolation setup step gets classifier-blocked, don't burn more turns
  retrying variations of the same write — treat it like any other tooling wall (the Turnstile-swap
  pattern from earlier this session): fall back to reading the exact branch of code that would
  render the scenario, and say plainly in the QA doc that isolation was blocked by the harness
  rather than silently downgrading the claimed evidence.

## #83 — a schema-supported feature with zero route/controller/client code is a missing feature, not a bug — grep the whole stack before assuming a UI gap is just hidden (2026-09-18)

- **Problem**: CV-E1 expected "upload a document with a venue as its subject" to succeed. The DB
  schema (`compliance_document.subject_store_location_id`), its CHECK constraints, and even the
  dashboard's `venueDocumentCount` stat all already existed — strong signal the feature was "there
  somewhere." Grepping the ENTIRE stack (not just the client) for `subjectStoreLocationId` /
  `subject_store_location` found zero hits outside schema/migration/integration-test files:
  `CreateDocumentInput.userId` was a required `number`, no controller/route ever read a venue
  subject from the request body, and `createDocument()`'s own comment said outright "cannot be
  created through this path today — it is self-upload only. Whoever adds that route must extend
  this check rather than skip it" — the original author had already scoped the exact extension
  point needed.
- **Rule**: When dashboard aggregates, DB columns, or CHECK constraints exist for a feature but a
  test step can't find any UI for it, grep server routes AND controllers AND client components for
  the field name before concluding it's "just hard to find in the UI" — schema-first design in this
  codebase means the data model is often built ahead of the feature, and a genuinely-missing
  feature looks identical to a well-hidden one until you check every layer. A comment on the
  nearest related function is often the fastest way to confirm which one it is, and frequently
  hands you the exact contract to implement.

## #84 — building a new document subject type means re-checking every screen that already lists documents, not just the create path (2026-09-18)

- **Problem**: After adding venue-subject compliance documents (CV-E1, lesson #83), live-testing it
  surfaced a second bug for free: the venue document — created with the DB's default
  `verificationStatus: "Pending"` — landed in the same manager verification queue as staff
  documents, and `VerificationView.tsx` unconditionally rendered `current.staffName ?? "Unknown
  staff member"` plus an `ENGAGEMENT_LABEL` line. A venue document has no `staffName` (LEFT JOIN
  returns null) and no meaningful engagement type, so it rendered as "Unknown staff member" /
  "Employee" — confusing and wrong, even though the server already had `locationName` available in
  the same response (the service's `listDocumentsForOrg` LEFT JOINs `storeLocation` for exactly
  this reason). Fixed by branching the display on `subjectStoreLocationId`: show the venue's name
  and "Venue document" instead of a staff name and engagement label.
- **Rule**: A new document/record subject type doesn't just need its own create path — it flows
  into every EXISTING screen that lists, queues, or displays that record type, and each one was
  written assuming the old, narrower set of subjects. Before calling a new subject type "done,"
  walk every consumer of the shared list/queue query (grep the service function's other callers)
  and check whether each display assumes the old shape. The fastest way to catch this is exactly
  what caught it here: use the feature for real end-to-end in the browser, in the same session you
  built it, before writing it up as passing — a unit test with mocked, deliberately-shaped fixture
  data would have described the venue subject as valid without ever exercising the manager-facing
  view that had to render it.

## #88 — Race condition patterns in DB service functions: three common forms and their fixes (2026-09-27)

- **Problem**: Service functions had three recurring race conditions: (1) `saveLineItem` used select-then-insert — two concurrent saves for the same `(categoryId, ingredientId)` both see 0 rows and both INSERT, violating the unique index. (2) `claimCategory` UPDATE had no status predicate — two concurrent claims both read NOT_STARTED and both UPDATE, last writer wins. (3) `checkAndAdvanceSession` advance UPDATE had no status predicate — two concurrent submits both compute `allClaimedDone=true` and both UPDATE.
- **Fix**: (1) Replace select-then-insert with atomic `INSERT ... ON CONFLICT (unique_cols) DO UPDATE SET ...`. (2) Add the triggering status check to the UPDATE's WHERE clause (`inArray(status, ["NOT_STARTED", "FLAGGED"])`); throw ConflictError if 0 rows updated. (3) Add the expected status to the advance UPDATE's WHERE clause; 0 rows is idempotent (fine — first writer already advanced it).
- **Rule**: Any "read state → conditionally write" pattern outside a transaction is a TOCTOU race. Fix options: (a) push the condition into the UPDATE WHERE clause and check affected rows; (b) use INSERT ON CONFLICT for upsert; (c) wrap in a transaction with SELECT FOR UPDATE. Option (a) is the cheapest for idempotent cases; (b) for upserts; (c) when you need multi-step atomicity.

## #86 — Drizzle transaction safety: place idempotent guards BEFORE the transaction, fire-and-forget side effects AFTER (2026-09-27)

- **Problem**: `approveSession` ran category UPDATEs and stock-level UPDATEs in sequence without a transaction. If the stock-level step failed after the category step committed, the idempotent guard (`if (session.sessionStatus === "APPROVED") return session`) prevented retrying — leaving approved categories but no updated stock levels. Each step also ran N individual UPDATEs (N+1 per line item).
- **Fix**: (1) Move the idempotent `APPROVED` check BEFORE `db.transaction()`. (2) Wrap all DB writes inside one `db.transaction(async (tx) => {...})`, passing `tx` to every query. (3) Replace N per-row loops with a single batch `INSERT ... ON CONFLICT DO UPDATE` using `sql\`excluded.column_name\`` for the conflict SET. (4) Place `recordOpsEvent` (fire-and-forget) AFTER the transaction call so it doesn't get rolled back.
- **Rule**: Idempotent guard → transaction → side effects. The guard is the retry door; if it's inside the transaction it's useless after a partial commit. Side effects that shouldn't roll back go outside. In Drizzle, all queries inside the transaction callback must use `tx`, not `db`.

## #87 — N+1 in query functions: replace Promise.all(sessions.map()) with inArray + JS Map grouping (2026-09-27)

- **Problem**: `getPendingReviewSessions`, `getApprovedSessions`, and `getSessionDetail` ended with `Promise.all(items.map(async (item) => { const cats = await enrichCategories(item.id); ... }))`. With 20 sessions each having N categories, this fires 20 serial queries.
- **Fix**: Extract a batch helper that takes `sessionIds: string[]`, fetches all rows with `inArray(table.sessionId, sessionIds)`, then groups into a `Map<string, Row[]>` via a for-loop. Call it once outside the map, then synchronously `.map()` over sessions using the pre-grouped Map.
- **Rule**: Any `Promise.all(items.map(async (item) => db.select(...).where(eq(col, item.id))))` pattern is always replaceable with one `inArray` query + one JS Map. The wrapper (`enrichCategoriesForSessions`) also enables a single-item helper (`enrichCategoriesWithUserNames`) for backward compat via a 1-element array call.

## #89 — state-machine errors are existence oracles too: run the org-scope check before any state/status check (2026-09-27)

- **Problem**: `openOpeningCount` checked whether an ACTIVE session existed (to enforce "can't open a count while a session is active") BEFORE it checked whether the session belonged to the caller's org. A user from org B who knew org A's session ID would get a 409 Conflict ("session is active") when the session was active, and a 404 (or no-session path) when it wasn't — leaking whether org A had an active session in progress. This is an existence oracle via a state-machine error, a subtler variant than the 403-vs-404 form because the leaking status code is 409, not 403.
- **Fix**: Moved the `organisation_id` membership check to run first — before ANY status/state predicate. A session that doesn't belong to the caller's org is now indistinguishable from a non-existent session; the 409 branch is only reachable after org membership is confirmed.
- **Rule**: Any by-id lookup that later branches on the resource's status or state must verify org/owner membership BEFORE the state check. An adversary doesn't need a 403 to leak information — a 409 Conflict, a 422 Unprocessable, or any status-specific error reveals "this ID exists in this state." Ownership is the first gate; all other guards are second. See also lesson #65 rule (c).

## #85 — a doc comment describing a security guarantee is a claim, not proof it exists — grep for the enforcement, don't trust the prose (2026-09-18)

- **Problem**: `complianceRetentionService.ts`'s `archiveForOffboardedStaff` had a doc comment stating "Access stops IMMEDIATELY... because documentStorageService refuses to serve an Archived document." Testing CV-K1/K2 by calling the function directly (there is no offboard UI — the doc's own "Known gap" note says testing at the service/API level is expected) and then attempting to view the now-archived document via the real `handleGetDocumentViewUrl` handler showed it still returned a valid, freshly-signed Cloudinary URL. Grepping `documentStorageService.ts` for any `Archived`/`verificationStatus` check found none — `signedUrlForDocument` just trusts whatever `granted` boolean its one caller passes in, and that caller (`handleGetDocumentViewUrl`) computed `granted` from ownership and permission only, never from document status. The described refusal never existed in either file; it was pure aspiration left behind by whoever wrote the comment (or wrote it before a later refactor moved the decision point elsewhere and never updated it).
- **Rule**: A comment that names WHERE a security property is enforced ("X refuses to Y") is a pointer, not evidence — follow the pointer and read the actual code before trusting the property holds. This is especially dangerous for negative properties (refusal, denial, exclusion) because nothing calls attention to their absence: a positive feature that's missing usually crashes or visibly does nothing, but a missing refusal just quietly succeeds and looks like success. When a QA/test-plan item says "attempting X is refused," don't stop at confirming the setup step works (the archive happened, the flag flipped) — always also drive the actual access path that's supposed to enforce the refusal, end to end, through the real handler.

## #90 — Barrel splits surface pre-existing bugs: treat the review as a complete re-audit, not a diff review (2026-09-27)

- **Problem**: The Phase 2e barrel split of `prepService.ts` revealed 8 pre-existing bugs that were hidden in a 1304-line file: `inArray()` crash on empty `orgMemberUserIds`, double stock deduction TOCTOU in `updateTaskStatus`, TOCTOU in `generateTasksFromSelections`, division-by-zero in `parseAmountToNumber` ("1/0" → Infinity → PostgreSQL crash), IDOR via unvalidated `recipeId/menuItemId` in `saveMenuSelections`, `getTodaySession` teamView mixing tasks from all org sessions, full ingredient table scan, and N+1 inserts. None were introduced by the split; all were extracted unchanged.
- **Fix**: Flag pre-existing bugs in tasks/todo.md with their file:line references and minimal fix description. Don't auto-fix them in the refactor PR (keeps the "zero behavior change" guarantee of the barrel split clean). Create follow-up fix PRs.
- **Rule**: A barrel split is a whole-function re-read of everything in the file. The specialist review army will find pre-existing bugs. Accept this as useful signal — the split made a bad large file reviewable for the first time — but keep the refactor PR surgically clean. Any fix to pre-existing behavior belongs in a follow-up PR, not mixed into the refactor commit.

## #91 — `inArray(col, [])` with an empty array generates invalid SQL in PostgreSQL (2026-09-27)

- **Problem**: Drizzle ORM `inArray(col, [])` generates `WHERE col IN ()` which PostgreSQL rejects with `ERROR: syntax error at or near ")"`. Triggered when `orgMemberUserIds` is empty (single-member org in teamView) — the guard `orgCtx.orgIds.length > 0 ? orgCtx.orgMemberUserIds : [userId]` assumes orgMemberUserIds is never empty when an org exists, but this is not guaranteed.
- **Fix**: Guard every `orgMemberUserIds` fanout: `orgCtx.orgMemberUserIds.length > 0 ? inArray(col, orgCtx.orgMemberUserIds) : eq(col, userId)`.
- **Rule**: Never pass an array to Drizzle `inArray()` without checking `.length > 0` first. This applies to any user-ID list, tag list, or category list that might legitimately be empty. The existing `if (menuItemIds.length > 0)` guard in `getHighImpactDishes` shows the team already knew this footgun — it just wasn't applied consistently to org member ID fanouts.

## #92 — `parseInt(s) / parseInt(s)` can return Infinity for "1/0" fraction inputs (2026-09-27)

- **Problem**: `parseAmountToNumber` in `prepErrors.ts` uses `/^(\d+)\/(\d+)$/` to match fraction strings. "1/0" matches, returns `1/0 = Infinity`. When this value is later multiplied and stored in a PostgreSQL `numeric` column, PostgreSQL rejects `'Infinity'` as `"invalid input syntax for type numeric"`. The entire `generateTasksFromSelections` transaction rolls back, leaving the session with zero tasks.
- **Fix**: `if (parseInt(fracMatch[2], 10) === 0) return 0;` before the division.
- **Rule**: Any user-controlled fraction parsing must guard against denominator zero. `parseInt()` never throws — it returns 0 for "0" — so the guard must be explicit.

## #93 — React component split: extract shared constants/types to break circular imports (2026-09-29)

- **Problem**: Splitting `IngredientCatalog.tsx` into `IngredientFilters.tsx` + `IngredientTable.tsx` created a circular import: `IngredientFilters` needed allergen constants originally defined in `IngredientCatalog`, and `IngredientCatalog` (now the orchestrator) imported from `IngredientFilters`. Both modules would have imported from each other.
- **Fix**: Extract shared constants and types to a standalone file (`allergenDefs.ts`) before splitting. Both sibling components and the orchestrator import from the shared file — circular dependency never forms.
- **Rule**: Before splitting a component, identify any constants, types, or utilities that will be needed by MULTIPLE of the resulting files. Extract those to a separate neutral file first, then do the split. A circular import between sibling components (A imports B which imports A) is always a sign that shared definitions haven't been lifted yet.

## #94 — React Testing Library: labels without htmlFor/id won't match getByLabelText (2026-09-30)

- **Problem**: `screen.getByLabelText(/Organisation Name/i)` failed in `OrgTab.test.tsx` because OrgTab's `<label>` elements are siblings of their `<input>` with no `htmlFor`/`id` connection. RTL's `getByLabelText` requires the pairing to be explicit — wrapping label or `htmlFor`/`id`.
- **Fix**: Use `screen.getAllByRole("textbox")[0]` to target the first textbox in a form when the label isn't associated.
- **Rule**: When writing tests for existing components that lack explicit `htmlFor`/`id` on labels, use role-based queries with index or `getByPlaceholderText` rather than `getByLabelText`. Only add `getByLabelText` after verifying the label/input association exists in the source.

## #95 — Always-mounted CSS wrapper preserves OrgTab state across profile tab switches (2026-09-30)

- **Problem**: After extracting OrgTab from ProfilePage, using conditional `{activeTab === "kitchen" && <OrgTab />}` unmounts OrgTab on every tab switch. This discards in-progress form edits and re-fires the org fetch every time the user returns to the kitchen tab — worse than before the split.
- **Fix**: CSS hidden wrapper: `<div className={activeTab !== "kitchen" ? "hidden" : ""}><OrgTab /></div>`. OrgTab stays mounted, state is preserved, org fetch fires once.
- **Rule**: When extracting a component that previously lived inline in a page (and was always rendered), check if the orchestrator conditionally renders it. If it does, verify the original was also conditional. If the original was always rendered, keep the extracted component always mounted via CSS `hidden` rather than `&&` — unmounting resets all local state.

## #96 — E2E: a bare `locator.count()` right after navigation races the page load and turns into a silent skip (2026-10-04)

- **Problem**: compliance.spec.ts "headline count reconciles" called `headline.count()`, got 0 because the dashboard was still on its skeleton, and `test.skip`ped. The suite reported green while the test never ran. The same pattern (data-dependent `test.skip`) hid 13 tests in total.
- **Fix**: Wait for the element with an auto-retrying assertion (`await expect(headline.first()).toBeVisible()`), seed the data a test needs through the API, and gate CI on the skip count (`scripts/checkE2eSkips.mjs`).
- **Rule**: In Playwright, never branch on `count()` immediately after navigation. A missing prerequisite is a failure, not a skip. Only the deliberate skips named in `checkE2eSkips.mjs` are allowed.

## #97 — E2E: shared-DB specs need unique, prefixed, try/finally-cleaned rows; and env must be read lazily (2026-10-04)

- **Problem**: public-holidays.spec.ts used a fixed 2099-07-15 and cleaned up only on the happy path, so one failed run left an `E2E Test Holiday` row that failed the next run. Separately, `E2E_BASE_URL` was captured as a module constant before `playwright.config.ts` loaded `.env.test`, so the host guard saw the default.
- **Fix**: Names come from `currentPrefix()` (`e2e-<runId>-`), dates are randomised, cleanup runs in `finally` through the API, and `e2eBaseUrl()` is a function. `cleanupE2eData.ts` sweeps rows the API cannot delete. This also clarifies lesson #64: the single canonical test account is for manual testing and E2E login; rows a test creates must still clean themselves up.
- **Rule**: Any E2E row on a shared DB is named with the run prefix, removed in `finally`, and registered with the sweep script if the API cannot delete it. Read env at call time, not import time, when a config file loads dotenv after its imports.

## #98 — Root `pnpm tsc` emits `.js` next to every source file and breaks vitest (2026-10-04)

- **Problem**: Running `pnpm tsc` at the repo root (not a defined script, so it runs the bare compiler) wrote ~3000 `.js`/`.d.ts` files into `packages/*/src`. Vitest then resolved `LocationChip.js` before `LocationChip.tsx` and 57 client suites failed with "invalid JS syntax".
- **Fix**: Deleted the git-ignored emitted files; typecheck with `pnpm tsc:check` (`--noEmit`, and it includes the e2e tests tsconfig).
- **Rule**: The regression protocol's "pnpm tsc" means `pnpm tsc:check`. If vitest suddenly fails whole files with a JSX parse error, look for stale `.js` beside the `.tsx` first.
- **Addendum (2026-10-05)**: I ran bare `pnpm tsc` again during `/ship` and it re-emitted the files. A running Vite dev server cached `/src/App.js` in its module graph, so after the files were deleted every page was blank (404) and a full E2E run failed 67/78. `touch packages/client/src/main.tsx` made Vite re-resolve without a restart. After cleaning emitted files, reload the app in a browser before any E2E run.

## #99 — E2E: tests written against remembered UI fail on tab roles, sub-tabs and click targets (2026-10-04)

- **Problem**: Four new refactor-flow tests failed on first run: Inventory tabs are `role="tab"` (not buttons), "Add Menu Item" sits on the "Menu Items" tab and opens in "Import from Recipe" mode, Store Locations lives on a "Locations" sub-tab, and clicking a user row's centre hits the role dropdown. The roster drag test aimed at the lane's top, which was scrolled out of the 420px scroller.
- **Fix**: Read the component markup and the failure screenshot before writing the selector; for pointer drags, pick a point inside the visible part of the scroller using `elementFromPoint`.
- **Rule**: Open the failure screenshot first. Prefer `getByRole` with the real role from the source, and for drag tests compute the target from the visible rect, not the element's full bounding box.

## #100 — Don't hand a finding back as a caveat; act on it (2026-10-04)

- **Problem**: The E2E run showed the server's 60/min per-IP limit throttling the whole suite (~22 min), and I reported it as a caveat. The same limit was breaking the real UI after ~4 page loads. The user's reply: reporting a problem and doing nothing about it is no use.
- **Fix**: Root-caused it, shipped the per-user limiter as its own branch and PR (#141) with tests, live check and browser QA, and updated the E2E docs.
- **Rule**: When a run exposes a defect in the product, open the fix as its own branch in the same session. Only park it with a `tasks/todo.md` entry if the user says to.

## #101 — A "denied" write may have run; verify state before retrying (2026-10-04)

- **Problem**: The auto-mode classifier reported a dev-DB UPDATE as denied after it had executed. Retrying blind would have double-applied it.
- **Fix**: Read the state back (a SELECT) before deciding anything. If the read-back is also blocked, stop and ask rather than route around it.
- **Rule**: After any "denied" write, check the actual state with a read before retrying, and never retry a denied action by another route.

## #102 — A client route guard keyed on "is guest" misses the visitor who is neither (2026-10-05)

- **Problem**: `AuthenticatedOnly` redirected only `isGuest && !isAuthenticated`. When guest session creation failed (429 or guest cap) both flags were false, and `/settings`, `/profile` and `/my-shelf` rendered the admin shell to a logged-out visitor. Found by the new logged-out E2E spec, not by any logged-in test.
- **Fix**: Redirect on `!isAuthenticated`.
- **Rule**: Guard on the positive condition you require (authenticated), never on the negative one you expect (guest). Every gated route needs a logged-out test, and anonymous rate-limit failures are a state to test, not noise.

## #103 — A suite green on a long-lived dev DB fails on an empty one; CI is the first empty database (2026-10-05)

- **Problem**: The first CI run of the E2E suite failed 67 of 91 tests. Causes: the onboarding wizard covered every page for a new user, roster/workforce feature flags ship off in `db:seed` (routes 404), the holiday heading locator matched the empty-state heading too, the PO screenshot spec assumed an existing PO, and `landing.spec.ts` imported `auth.setup.ts`, which locally resolved to a stale compiled `.js`.
- **Fix**: The CI seed marks onboarding done and enables the flags; specs seed their own data and use exact locators; stale compiled files in `tests/e2e` were deleted.
- **Rule**: A spec that passes against the dev DB proves nothing about a fresh one. Make specs self-seed, use `exact: true` on heading locators, and never keep emitted `.js` beside test sources (it masks CI-only failures).

## #104 — Check the live database before writing a migration; dev can be ahead of the repo (2026-10-08)

- **Problem**: The backlog said `compliance_document.uploaded_by`/`verified_by` had no index. Dev already had both (valid, identical to what I was about to add) with no commit in the repo creating them, while prod had neither. A script written from the backlog alone would have been wrong about dev and unverified for prod.
- **Fix**: Read `pg_indexes` on dev and (forced read-only) prod before running anything. Made the script idempotent and gave it a post-run verify that checks definition and `indisvalid`, not just that the names exist.
- **Rule**: Before any schema migration, query the target database for the current state. A repo/dev mismatch means something changed out of band: put it into `schema.ts` and a script so a fresh database (CI) matches, and treat prod separately.

## #105 — Quote identifiers in generated DDL; "user" is a reserved word (2026-10-16)

- **Problem**: A script that built `CREATE INDEX ... ON ${table}` from a list failed on the first dev run with `syntax error at or near "user"`, because the `user` table name is reserved. It rolled back cleanly because everything ran in one transaction.
- **Fix**: Double-quote every identifier in the DDL, compare index definitions with quotes stripped (Postgres prints `"user"`), and test that names are plain lowercase identifiers.
- **Rule**: Any script that interpolates table or column names quotes them, and runs in one transaction. Run it on dev before anything else; the dev run is what finds this class of bug.

## #106 — `beforeEach(() => mock.mockReset())` returns the mock, and vitest calls it as cleanup (2026-10-20)

- **Problem**: Three tests that configured `mockRejectedValue` failed with the rejected error as an "unhandled" failure, although the handler under test handled it correctly. The arrow body `vi.mocked(fn).mockReset()` returns the mock function, and vitest treats a function returned from `beforeEach` as a teardown callback, so it called the mock after each test.
- **Fix**: Use a block body: `beforeEach(() => { vi.mocked(fn).mockReset(); })`.
- **Rule**: Hooks never return a value. When a test fails with an error that the code under test demonstrably handles, check the test's own hooks before the code.

## #107 — Compare everything the schema declares, not just the thing you came for (2026-10-25)

- **Problem**: A foreign-key audit of prod found missing indexes, then missing columns and a missing table, then missing unique constraints and NOT NULLs, each only after the previous fix. Production was built from raw SQL and had silently drifted from `schema.ts` in every dimension.
- **Fix**: `checkSchemaDrift.ts` compares types, NOT NULL and unique/primary keys for every table; the FK, FK-index and column scripts cover the rest.
- **Rule**: When one kind of drift is found, diff every kind at once (tables, columns, types, nullability, defaults, uniques, FKs, indexes) before declaring the database aligned.

## #108 — Never auto-generate a secret in production (2026-10-25)

- **Problem**: `ensurePiiKeys()` created a random `PII_HMAC_KEY` whenever none was set. On Render the file it wrote to is wiped each deploy, so prod got a new key on every boot and every stored email hash went stale. Nothing failed loudly; it surfaced only through an unrelated key check.
- **Fix**: In production a missing key now throws at boot (`requireKeyInProduction`). The key is set on Render and the hashes were rebuilt.
- **Rule**: Key bootstrap that "helps" in development must fail hard in production. A secret that changes on restart is a data-loss bug, not a convenience.

## #109 — Empty `PROD_` lines in `.env` silently select the wrong key (2026-10-25)

- **Problem**: `applyEnvPrefix` copies `PROD_X` over `X` only when it is non-empty. Empty `PROD_PII_ENCRYPTION_KEY=` lines left an unrelated unprefixed key in force, so prod decrypts failed locally and I wrongly reported a "stale key".
- **Fix**: Filled the `PROD_` lines with the values Render uses (compared by hash, never printed).
- **Rule**: Before calling a credential stale, prove which value the process actually resolved. Compare fingerprints with the deployed value, and test a decrypt on a real row.


## #110 — Never list process arguments when a command carries a secret (2026-10-26)

- **Problem**: While waiting on the backup, `ps aux | awk '{print $11,$12,$13}'` printed the full `pg_dump postgresql://user:password@host/db` command line, so the prod database password landed in the session transcript.
- **Fix**: Told the owner straight away and offered rotating the prod database password. Checked progress through the log and the temp file size instead.
- **Rule**: To see whether a job is running, use `pgrep -c <name>` or check its output file. Never print `ps` arguments for a process started with a connection string or key.

## #111 — Anything that changes how a person proves who they are needs re-proof (2026-10-26)

- **Problem**: `/api/auth/mfa/setup` and `/disable` trusted the session alone. `setup` even overwrote the stored secret of an account that already had MFA, and `disable` took no code. A stolen session could lock the owner out or remove the second factor. It was found while reviewing a different feature (self-service deletion), not by looking at MFA.
- **Fix**: `requireProofToChangeMfa` (password, or a sign-in within 10 minutes for Google-only accounts, plus a current code when MFA is on); `setup` refuses while MFA is on; the three routes got `authRateLimit`.
- **Rule**: Endpoints that add, replace or remove a credential or factor (MFA, password, email, recovery) must demand proof beyond the session, and must never silently overwrite a live secret. When a review finds one such gap, check its siblings in the same file the same day.

## 2026-11-15 — Repeated #110: `ps` printed a database password, again

- **Problem**: Checking on the dev backup with `ps aux | grep pg_dump` printed the start of the dev connection string, including the first characters of the password, because `prodOffsiteBackup.sh` passed the URL to `pg_dump` as an argument. Lesson #110 already said never to do this; the script made it easy to do by accident.
- **Fix**: The script now splits the URL: `pg_dump` gets the URL without the password and the password goes in `PGPASSWORD`. The URL reaches python through stdin. Told the owner, who can rotate the dev password.
- **Rule**: A lesson is not a control. When a tool puts a secret in argv, change the tool so `ps` is safe; never rely on remembering not to look. Check a job with `pgrep -c <name>` or its output file.

## 2026-11-15 — Prod row counts do not belong in docs or PR bodies

- **Problem**: A docs note and a PR body were about to quote how many rows prod has in three tables to justify "gate not met". The repo is public.
- **Fix**: Rewrote both as "production has no usage yet". The auto-mode classifier stopped the first attempt, correctly.
- **Rule**: Say what a read-only prod check showed in words, never as figures, in the repo, the changelog, the wiki or a PR. Counts stay in the conversation.

## 2026-11-15 — `ubuntu-latest` moved to 26.04 and broke Playwright on every PR

- **Problem**: Browser E2E failed after 38 s on every PR: `Playwright does not support chromium on ubuntu26.04-x64`. It looked like each PR's own fault.
- **Fix**: Pinned the `e2e` job to `ubuntu-24.04` (#169) and left the other jobs on `ubuntu-latest`.
- **Rule**: When every PR fails the same job at the same step, read the log's first error before touching the PR; check what the runner image or a dependency did. Pin browser jobs to a named image.

## 2026-11-15 — A selector that matches a loading or empty state turns a test into a coin flip

- **Problem**: "Status is never conveyed by colour alone" counted every `rounded-full border` element, which also matches the empty-state hero icon, so it failed whenever it counted before the table loaded. The visual spec for the user dialog opened "the first row", but the seed creates two users and the row order was not stable.
- **Fix**: `StatusPill` carries `data-status-pill` and the spec counts only that; the visual spec picks the E2E user by email.
- **Rule**: A test that fails on code that just passed has a race or an unstable input. Find which, and select by a stable marker (data attribute, email), not by position or by a class that other elements share.

## 2026-11-15 — Required "up to date" checks make every merge a six-minute loop

- **Problem**: `main` requires branches to be current, so merging one PR makes every other open PR behind and sends it back through CI. Four open PRs cost four rounds, each with the same conflicts in `CHANGELOG.md` and `wiki/log.md`.
- **Fix**: Merge one at a time, merge `main` in, keep both sides of the conflict, wait for CI.
- **Rule**: Open fewer PRs at once, and put changelog and wiki-log entries in the last commit so conflicts stay trivial.

## 2026-11-15 — vitest treats a returned mock as cleanup

- **Problem**: `beforeEach(() => del.mockClear())` returns the mock, and vitest calls whatever `beforeEach` returns as teardown, so the mock was called and the test saw a rejection that was not there.
- **Fix**: Block body: `beforeEach(() => { del.mockReset(); })`.
- **Rule**: Never use an expression-bodied arrow for `beforeEach` when the expression returns a function.

## 2026-11-15 — A per-account failure cap saturates a shared E2E account

- **Problem**: The MFA spec made 6 to 7 refused requests against the one shared E2E account, over the cap of 5 per 15 minutes, so a later request got 429.
- **Fix**: A 409 is not a failed guess and no longer counts; the spec makes 2 refusals, not 7.
- **Rule**: When adding a per-account limit, count how many requests the E2E suite makes against its single shared account, and keep it well under the cap.


## 2026-11-19 — pnpm `--filter` does not exclude a workspace under `node-linker=hoisted`

- **Problem**: The plan said web CI and Render could install with `--filter '!@culinaire/mobile'` to skip Expo's ~490 packages. In a clean clone, `mobile/node_modules` and `expo` were still installed (927 MB) with `!@culinaire/mobile`, `!./mobile` and a positive `--filter server... --filter client...`. The CI comment and CLAUDE.md already said otherwise.
- **Fix**: Removed the filter and the claims. The only guard left for web deploys is Render's path filter ignoring `mobile/**`.
- **Rule**: Run the exact command in a clean clone and look at what landed on disk before writing "this skips X" anywhere.

## 2026-11-19 — The machine's pnpm (9.15.9) is not the repo's (10.31.0)

- **Problem**: `pnpm -v` here prints 9.15.9, but CI and `packageManager` use 10.31.0, and workspace-level `overrides:` in `pnpm-workspace.yaml` only exist in 10. An install with 9 would have written a lockfile CI could not reproduce.
- **Fix**: For lockfile or workspace changes run `corepack pnpm@10.31.0 <command>`.
- **Rule**: Before touching `pnpm-lock.yaml`, check that the local pnpm matches `packageManager`.

## 2026-11-19 — One React for a hoisted workspace that holds an Expo app

- **Problem**: Expo SDK 58 pins `react` 19.3.0 exactly; the web lockfile had 19.2.4. With hoisted installs `react-native` sits at the root and resolves the root `react`, so two Reacts break the phone app at runtime.
- **Fix**: `overrides:` in `pnpm-workspace.yaml` pins `react`, `react-dom`, `@types/react`, `@types/react-dom` to 19.3.0 for every package. Metro follows `shared`'s `main` into `dist/` (so CI builds shared first) while tsc follows `types` into `src/` (a typecheck passes without a build; only the bundle step catches a missing `dist`).
- **Rule**: Bump the React override together with the Expo SDK, never separately, and check `find . -path "*/node_modules/react/package.json"` shows one copy.

## 2026-11-19 — A CI job that runs integration suites by filename hides new suites

- **Problem**: PR #186 added four real-DB suites (including the regression test for approval failing on the zone index) and none was added to the `integration` job, which lists files by name. They ran locally and never in CI.
- **Fix**: Own PR adds a step per suite.
- **Rule**: A new `*.integration.test.ts` is not finished until `ci.yml` has a step for it; grep `ci.yml` for the file name before closing the task.

## 2026-11-20 — Waiting for text that appears twice makes a UI test pass by luck

- **Problem**: A screen test waited for the text "Gin" to know the count screen had moved on, but the faded "next items" list also shows "Gin", so the wait returned at once and later assertions passed or failed on timing.
- **Fix**: Wait for something only the new state shows (the "item 2 of 2" header). `getByLabelText` for the typed number, because the same digit is also a keypad key.
- **Rule**: When a screen shows the same words in two places, a text wait proves nothing. Pick the one element that exists only after the change.

## 2026-11-20 — A save that returns before the screen's data reloads

- **Problem**: `saveCount` enqueued the count and returned, while the entries the screen reads were reloaded by a fire-and-forget subscriber. The caller read answers straight after and saw the old state (found by a screen test).
- **Fix**: `saveCount` awaits the reload before returning.
- **Rule**: If the caller reads derived state right after a write, the write must wait for that state to refresh. Do not rely on a subscriber.

## 2026-11-20 — "The network is slow" was one tool's bad stretch, not a measurement

- **Problem**: The Android SDK manager showed about 19 KB/s for a 1.5 GB emulator image, and pnpm printed slow-download warnings, so I wrote "this machine's network is about 20 KB/s", cancelled the download, and built the test plan around having no emulator. The owner's line is 160 Mbit/s. Measured properly with curl afterwards: Google's host 40 Mbit/s, Cloudflare 80, GitHub 30, and the same SDK manager 1.3 MB/s on a retry.
- **Fix**: Retried the download, corrected the notes that repeated the claim, and reopened the emulator option.
- **Rule**: Never state a limit about the environment from one tool. Check with a neutral host (`curl -r 0-60000000 -w '%{speed_download}'` against a CDN) and retry once before the claim goes into a note, a PR or a plan.

## 2026-11-20 — A new route is invisible to a branch that does not contain it

- **Problem**: The phone's end-to-end test got a bare 404 ("That wasn't found.") because the server running from the phone branch did not have the count-sheets route from the server branch.
- **Fix**: Merged the server branch into the phone branch so the stack builds and tests together.
- **Rule**: When an end-to-end test touches a route from a sibling branch, merge that branch in first. A 404 with no message is a missing route until proven otherwise.

## 2026-11-20 — A queue that reads, awaits, then writes back loses edits made in between

- **Problem**: Review of the phone outbox reproduced two silent-loss bugs. `enqueue` read the list, awaited, then wrote the old row back, while `drain` finished a send by writing its stale copy as ACCEPTED: a count changed from 1 to 2 mid-send ended as "Accepted 1" with the server holding 1. A newer count in a second row could be sent before a failing older one was retried, so the older number won. A drain asked for while one was finishing missed the new row, and an account switch mid-drain would have sent the first account's counts with the second one's token.
- **Fix**: One lock for every queue change; a send's result is applied to the freshly read row (a changed command means "send the new one next", a discarded row stays discarded); one row per item even while it is sending; the account is re-checked before every send; a drain requested mid-drain goes round again.
- **Rule**: Anything that does read, await, write on shared state needs either one lock or a re-read before the write. Write the race as a failing test with a gated fake (a send that waits for the test) before touching the code; the reviewer's repro is the test.

## 2026-11-20 — Per-account cache keys break any test that builds the store before sign-in

- **Problem**: Keying the cached stock take by account (so one chef never sees another's claims) made the phone E2E fail: its store was built before sign-in, so it was keyed to "no user".
- **Fix**: Build the store after sign-in, as the app does.
- **Rule**: When a key gains a user id, check every place that builds the thing before a user exists.

## 2026-11-20 — A settings screen that hides the server's reason is half a feature

- **Problem**: The new "Minimum phone app version" field was validated on the server, but the shared settings hook threw a generic "Failed to save settings", so an admin who typed a bad value never learned why. The browser spec caught it (the validation sentence never appeared).
- **Fix**: `useSiteSettings.save` shows the server's `error` string when it sends one.
- **Rule**: When adding server validation, find the screen that calls it and check the reason reaches the person. A browser test that asserts the sentence is on screen is the cheapest check.

## 2026-11-20 — A test that pins a middleware list pins the order, not the length

- **Problem**: Adding the phone version check to `/mfa/verify` broke `authMfaRoutes.test.ts`, which asserted the handler stack had exactly 3 entries.
- **Fix**: Reread what it protects (the two rate limits run first, before anything touches the request); kept that, and made the new length and position explicit.
- **Rule**: When a wiring test fails after a legitimate addition, restate the invariant in the test instead of just bumping the number.

## 2026-11-20 — The emulator found bugs that 243 phone tests and the phone-to-server E2E could not

- **Problem**: The first real Android run showed three bugs no jsdom or node test could: (1) `mobile/src/app` made expo-router treat `src/app` as the route root instead of `mobile/app`, so every screen was an unmatched route ("?"); (2) the areas list followed the server's row order, which changes as rows are updated, not the shelf order of the count sheets; (3) the status bar had light icons on the light paper. Later the walk also showed that changing the system text size restarts the Android activity (`fontScale` is not in the manifest's `configChanges`) and drops the app to the areas list.
- **Fix**: Renamed `src/app` to `src/runtime`; sorted areas by sheet order; one root `StatusBar` that follows the colour scheme. The text-size restart is a known limit (the Android folder is generated, so it needs a config plugin).
- **Rule**: Never let a folder named `app` live under `src/` next to an `app/` routes folder. A screen is not "done" until it has been looked at on a runtime; keep `pnpm check:device` green.

## 2026-11-20 — Driving a device: four things that look like app bugs and are not

- **Problem**: (a) With `CI=1` Metro disables file watching, so the device ran stale JavaScript after every edit. (b) A TOTP code is only valid for the rest of its 30 s step, so a code generated early fails by the time the keypad is tapped. (c) The dev-only warning toast sits over the lower screen and swallows swipes and taps. (d) A test string matching two views (a row and its label) taps the wrong one.
- **Fix**: Start Metro without `CI`; generate the code late (at least 12 s left); start swipes above the toast; match the full accessibility label.
- **Rule**: When a device step fails, look at the screenshot before changing the app. Most failures were the test.

## 2026-11-20 — A form that fits on an emulator can hide its lower fields behind the keyboard on a real phone

- **Problem**: On the moto g86 (Android 16, edge-to-edge) the keyboard did not resize the window, and `Screen` only lifted above it on iOS. The two-field sign-in was fine; the three-field Register form had Email and Password behind the keyboard, so a tap on them hit a key. The emulator walk never showed it because the sign-in form was short enough.
- **Fix**: `KeyboardAvoidingView behavior="padding"` on every platform.
- **Rule**: Check every form with the keyboard open on a real phone, and make the longest form the test. Match the first app's look from its running screen, not from its source: the source did not show the welcome carousel, the segment or the field styling.

## 2026-11-22 — The server stays compatible with installed phone apps

- **Problem**: A phone app cannot be updated on demand: App Store review takes days and many chefs update late. A server change that renames an error code, drops a response field or tightens a route breaks every installed build at once, and a count queued offline replays into the new server days later.
- **Fix**: `GET /api/mobile/config` carries the minimum version and store links; `mobileUpdateGate` (mounted on `/api`) answers 426 `upgrade_required` to an old build's reads, never to its writes, so queued commands still drain. The flagged-off routes answer a JSON body with `code: "FEATURE_DISABLED"`.
- **Rule**: Until the owner raises `mobile_min_app_version`, every response shape and error code an installed build parses keeps working: add fields and codes, never rename or remove them; keep `error` text for the web and add `code` beside it; a phone parses leniently and ignores what it does not know. Raising the minimum is the only way to retire an old shape, and it is the owner's call. The one lowercase code (`upgrade_required`) stays as shipped.

## 2026-11-22 — Schema changes reach a real database through numbered migrations, not `drizzle-kit push`

- **Problem**: Production uses hand-run scripts and has drifted from `schema.ts`; `CLAUDE.md` still told workers to run `drizzle-kit push` after a schema change, against #50, #52 and #56. Nothing recorded which script had run where.
- **Fix**: `packages/server/src/migrations/` holds numbered migrations (idempotent SQL); `src/scripts/migrate.ts` applies pending ones in order, one transaction and advisory lock each, and records them in `schema_migrations` (`--list`, `--dry-run`). Migration `0001` adds the refresh-token rotation columns. Scripts that predate the ledger stay valid and idempotent.
- **Rule**: Add `NNNN_name.ts`, list it in `migrations/index.ts`, apply it BEFORE the server version that reads the change deploys, and keep every new column defaulted or nullable so the previous server version still runs. Never `drizzle-kit push` (or `--force`) against a shared database; it is for a throwaway local one. Run `checkSchemaDrift.ts` first when a database's state is in doubt.

## 2026-11-22 — A token signed with the access secret is an access token

- **Problem**: The 5-minute "password right, code still to come" MFA token was signed with the same secret as access tokens, so on any route guarded only by `authenticate` it passed for a session. Separately, a revoke can miss a token that a concurrent refresh commits a moment later, and a thrown error rolls back the deletes made before it.
- **Fix**: The MFA token has its own derived key and `verifyAccessToken` rejects any token carrying a `purpose`. Refresh-token writes for one user run under a per-user advisory lock, `refreshAccessToken` returns a verdict instead of throwing inside its transaction, and every other path that revokes uses the same lock.
- **Rule**: Every token type gets its own key (derive it, do not add an env var) and its own verifier. Anything that must survive a rejection (a revoked family, a purged row) is committed before the error is raised.

## 2026-11-23 — A column added to `user`'s foreign keys must be classified for account deletion

- **Problem**: Adding `prep_task.completed_by` (a foreign key to `user`) failed `userAnonymisation.test.ts`, which makes every user foreign key a conscious decision (handled or kept).
- **Fix**: Listed it in `KEPT_USER_REFERENCES` (history stays valid after the user row is scrubbed), next to `prep_task.user_id`.
- **Rule**: A new foreign key to `user` is not finished until `userAnonymisationService.ts` classifies it; run `pnpm test` before assuming a schema-only change is safe.

## 2026-11-23 — "Insert on conflict do nothing" alone is not retry-safe when the insert has side effects

- **Problem**: A retried send that finds its row already stored must skip the stock deduction, but if the row and the deduction are separate statements a crash between them leaves a row with no deduction, and the retry (which now "replays") never deducts. The old swallowed `try/catch` around the prep stock change hid the same gap.
- **Fix**: `utils/retrySafe.ts` (`insertOnce`) tells the caller whether it was a replay; the caller runs the insert and every side effect in one transaction and skips the effects on replay. The stock row is locked while it changes instead of retrying on a version clash and giving up silently.
- **Rule**: A retry-safe create is: client id, insert-or-read in the same transaction as its side effects, side effects only when `replay` is false. Write the concurrent case as a test (eight parallel creates: stock equals start minus entries that exist).


## 2026-11-23 — The phone app's icon and splash were still Expo's template art

- **Problem**: `mobile/assets/icon.png`, `splash-icon.png` and the adaptive-icon background colour (`#E6F4FE`) were the blue Expo template from project creation. Nothing checked them, so a store build would have shipped another product's artwork.
- **Fix**: Icon, adaptive icon, splash and favicon are generated from `assets/brand/ck-logo.png` on the paper colour, and `src/easConfig.test.ts` asserts the app id on both stores, the paper colours, that the files exist, the update channels, the runtime-version policy and that no permission string is declared before a feature uses it.
- **Rule**: Whatever a store listing shows or asks about is asserted in `easConfig.test.ts`. `runtimeVersion` follows `version`: change `version` when native code changes, and never raise `mobile_min_app_version` above a version live in both stores. After a new shared schema file, rebuild `packages/shared` before `check:bundle` (Metro reads `dist/`).

## 2026-11-23 — Match a sign-in provider's account by its stable id, and link by email only when both sides are verified

- **Problem**: The Google path links an incoming identity to any account with the same email and marks that account's email verified, so someone who registered a victim's address (never verified, with a password they chose) is handed a verified account when the victim signs in with Google. Apple adds a hidden private-relay address that matches nobody, so the same person ends up with two accounts.
- **Fix**: Sign in with Apple matches on Apple's `sub` first. A first sign-in links by email only when Apple says the email is verified AND the existing account's own email is verified (otherwise `ACCOUNT_EMAIL_UNVERIFIED`); a relay address never matches by email; joining a relay-email account to a registered one is an explicit signed-in action that asks for the same proof as changing MFA. Uniqueness lives in partial unique indexes, and the loser of a race re-reads the winner by the index name.
- **Rule**: Never trust an email match alone. A login lever (linking a provider, changing MFA) needs the account's own proof, and a unique index, not a prior SELECT, decides who wins a race. The Google web and phone paths still link unverified accounts; fix them separately.

## 2026-11-23 — A mocked rejection the code under test swallows still fails the test

- **Problem**: A phone test made `vi.fn()` reject with the "user cancelled" error and expected the code to return null. The code did, yet the test failed with the rejection's message: the spy library reports a recorded rejection as an unhandled error.
- **Fix**: The fake for that module is a plain function driven by a small state object, not `vi.fn()`.
- **Rule**: When a test must make a dependency reject and the code under test handles it, use a plain function for the fake, and check the result, not the spy.

## 2026-11-23 — A failed `pnpm install` can still empty `node_modules`; the PATH `pnpm` is not the repo's

- **Problem**: `pnpm install --frozen-lockfile` with the machine's `pnpm` 9 (the repo pins 10.31.0 in `packageManager`; pnpm 9 does not read `overrides` from `pnpm-workspace.yaml`) recreated `node_modules` and then stopped with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`, leaving it empty.
- **Fix**: Ran the cached pinned binary (`node ~/.cache/node/corepack/v1/pnpm/10.31.0/bin/pnpm.cjs install --frozen-lockfile --prefer-offline`), which restored everything from the store in a second.
- **Rule**: Check `pnpm -v` against `packageManager` before any install, and use the corepack copy when they differ. A worktree whose tests lack a module (`expo-apple-authentication`) needs that install, not a workaround.

## 2026-11-23 — The shared Android development build can predate a native module the app now imports

- **Problem**: The device walk on the moto g86 never got past sign-in: the installed development build (installed 2026-11-20) has no `ExpoCrypto`, which PR 203 (Sign in with Apple) imports at start, so every screen died with "Cannot find native module 'ExpoCrypto'".
- **Fix**: None possible in a worktree (a new development build is a native build: EAS, which is paid and credentialed, or a local Gradle build, and this machine has no Android SDK). The prep walk (`device/prep.device.test.ts`) is written and type-checked but has not passed on the phone.
- **Rule**: When a PR adds a native module, the same PR says in its owner checklist that the development build must be rebuilt before the next device walk.

## 2026-11-23 — A second `drizzle-kit push` on the local test database fails; apply the new migration instead

- **Problem**: After changing an index in `schema.ts`, `db:push` on a throwaway database that had already been pushed once failed with `column "id" is in a primary key` on a table nobody touched: push tries to reconcile drift it created itself.
- **Fix**: Wrote the change as migration 0008 and applied it with `src/scripts/migrate.ts` on that database; the tests then ran against exactly what production will get.
- **Rule**: On a local test database, push once to create it; every later schema change goes on through the numbered migration, as it will in production.

## 2026-11-23 — A quota charge keyed to "the client stayed to the end" is a free-answer lever; and a per-recipient mail cap needs one key per inbox

- **Problem**: Chat charged a session only if the stream finished with the socket open, so a client could read nearly the whole answer and hang up to skip the charge. The per-recipient email cap keyed on the raw address, so `a+1@x.com`, `a+2@x.com` and Gmail dot variants each got a fresh bucket for one inbox. Both were flagged by the commit security review, not by tests.
- **Fix**: `streamChat` counts an answer as delivered once text reached the client, even if they then leave; only a model error or a server time-out stays free. `recipientKey` lowercases, drops `+tag`, strips Gmail dots and folds googlemail.com, and skips the limiter for a non-address so the handler can 400.
- **Rule**: Charge for what was delivered, never for how the client behaved afterwards. Key a limiter on the thing being protected (the inbox), normalised, not on the string the caller typed.

## 2026-11-23 — After a charge made post-response, a test must wait for it

- **Problem**: HTTP-level tests read the session counter right after the response and saw no charge; the charge runs after the answer is sent.
- **Fix**: `vi.waitFor` for "charged", a short settle before asserting "not charged".
- **Rule**: Assert work done after `res.end()` with a wait, and assert its absence only after a pause.

## 2026-11-22 — Two workers share one local test database folder, and the script picks the newest Postgres

- **Problem**: `scripts/localIntegrationDb.sh start` always uses `~/.cache/ck-it-pg` and `ls ... | sort -V | tail -1`, so with Postgres 16, 18 and 19 installed it picked 19 against a folder another worker had made with 18 ("control file appears to be corrupt"), and a second worker running `db:push` there would race the first. The default `pnpm` (9.15.9) also refuses `--frozen-lockfile` because it reads `overrides` from `package.json`, not `pnpm-workspace.yaml`.
- **Fix**: Made a private cluster under the session scratch folder (own port, own `initdb` from the version that made nothing else), pushed the schema and seeded it there, and ran every pnpm command as `npx pnpm@10.31.0`.
- **Rule**: When several workers share a machine, give each its own database folder and port, and do not run `db:push` against a folder you did not create. Use the pnpm in `packageManager`.

## 2026-11-23 — A local recipe run needs the prompt rows, and a debugger client needs Metro's Origin

- **Problem**: Against a fresh local database every recipe generation answered the prose fallback in milliseconds: the recipe-lab prompts are not seeded (they live only in the `prompt` table, authored in the admin UI) and the file fallback `prompts/chatbot/recipePrompt.md` does not exist. Separately, a script that evaluated code on the phone through Metro's `/json/list` debugger URL was refused: the inspector proxy only accepts a WebSocket whose `Origin` is Metro itself, and Node's built-in `WebSocket` cannot send one.
- **Fix**: Inserted `recipePrompt` and `recipeRefinementPrompt` rows with `default_ind = false` (the live row; `true` is the factory default) into the throwaway database, and connected with the `ws` package and `origin: "http://localhost:8088"`.
- **Rule**: Before calling a run of a model-backed route "broken", check the server log for the prompt load. Talk to the phone's JS through Metro with an explicit Origin.

## 2026-11-23 — A service that starts writing notifications breaks every test that deletes its organisation

- **Problem**: Hooking `verifyDocument` and `rejectDocument` to push made them save an in-app notification. `compliance.integration.test.ts` deleted its organisation in `afterAll` without deleting notifications, and the `notification.organisation_id` foreign key refused: two suites failed with a teardown error, not an assertion.
- **Fix**: The two teardown blocks delete the organisation's notifications first. The full real-database suite (`TENANT_IT=1`) found it; the unit run did not.
- **Rule**: When a service gains a side-effect row (notification, audit, receipt), grep the tests that call it and fix their teardown in the same change, and run the whole real-database suite once before closing.

## 2026-11-23 — A claimed shift swap cannot be read back, and a bare date is a day on the venue's clock

- **Problem**: A replayed swap claim answered 404, not the 409 the plan assumed: claiming deletes the offerer's assignment, and `shift_swap_request.from_assignment_id` cascades, so the "Claimed" row never exists. Separately, roster ranges parsed `"2026-06-08"` as UTC midnight, dropping a 6 am Monday Melbourne shift (Sunday 20:00 UTC) from a Monday publish, and two old tests had been written to that UTC reading.
- **Fix**: The claim's audit rows (metadata `swapRequestId`, actor = claimer) tell a replay from a lost race; a bare `YYYY-MM-DD` is resolved on the venue's wall clock (`venueDayRange`, `venueBoundSql`); the two tests now build their shift on the venue's day.
- **Rule**: Before coding to a state a plan names, check the row can exist (look for cascades). Any date-only filter on shifts takes the venue's IANA zone, never UTC, and is tested on both daylight-saving days (23 and 25 hours).

## 2026-11-24 — Every module's list is `index`, so "/" opened whichever route group sorts first

- **Problem**: After sign-in an Administrator landed on Ask, a tab under More, with More lit. The signed-in redirect goes to "/", every module group under `app/(app)/` has an `index.tsx`, and expo-router breaks that tie by a static `initialRouteName` and then config order: the alphabetically first group, `(chat)`, since the Ask tab arrived. Nobody had looked at the first screen after sign-in on a device; every test mocked the navigator.
- **Fix**: `homeHref(user)` (the first button on the person's bar, group-qualified like `/(prep)`, which only that group matches) and a one-time `<Redirect>` in `app/(app)/_layout.tsx` while the tabs do not exist yet, so the replaced landing is not left in the tab Back history.
- **Rule**: Never navigate to a bare "/" inside `(app)`: name the group. A new module group can change what "/" opens; check the first screen after sign-in in the screenshot walk (`07-home`) whenever a tab is added.

## 2026-11-25 — Making a record editable reopens every rule that was written when it was not

- **Problem**: Adding "edit a draft order" looked like one route. It broke two existing guards that relied on orders never changing: submit read the total and then flipped the status without a lock (an edit in between slipped a large order under the spend threshold), and "the creator may not approve" said nothing about an editor (an approver could rewrite someone's draft and approve their own content). The commit security review found the second.
- **Fix**: Submit locks the row for the whole decision; an editor (known from the edit's audit rows) counts as an author when approving, unless only authors can approve.
- **Rule**: Before adding an edit to something that was create-only, list every later step that reads it (submit, approve, price, email) and ask what each assumed could not change. And compare a replayed create with the request that made the row, never with the row: it may have been edited since.

## 2026-11-23 — A new owner column needs a read fallback for rows the previous server keeps writing

- **Problem**: Migration 0006 backfills `menu_item.organisation_id`, but the previous server version stays live until the new one deploys and keeps inserting rows with the column NULL. A read of "the organisation's items" would hide every item created in that window from everyone, its creator included.
- **Fix**: Reads match `organisation_id = mine OR (organisation_id IS NULL AND user_id = me)` (`menuAccess.menuReadable`), the new server stamps the column on every insert, and `backfillMenuItemOrganisation.ts` is run once after the deploy to claim the stragglers.
- **Rule**: When a migration adds a scoping column that the previous server does not write, ship the NULL fallback with the reader and a re-runnable backfill, and say in the PR when to run it.

## 2026-11-23 — Sharing a record across the organisation changes every default that came from its creator

- **Problem**: Menu items became organisation-wide, but a sale with no location still used the item's location (the creator's at creation time), so a colleague at another site deducted stock from the wrong kitchen; a name lookup that was unique per creator became ambiguous and silently took the first match; waste for a shared dish was still summed from the viewer's own rows; and a creator who left the organisation kept reading and editing its items.
- **Fix**: A sale's location is the request's, else the seller's selected one, else the item's only if the seller may use it, else a 400. Ambiguous names are reported and not imported. Waste is the organisation's at the locations the viewer may use. Reads and edits follow current membership (`menuAccess`), and items with no organisation are claimed when their creator creates or joins one.
- **Rule**: When a table moves from per-user to per-organisation, list every place that read "the creator's" location, name uniqueness, rows or rights through it, and decide each one for a caller who is not the creator.

## 2026-11-23 — A state machine's auto-advance must name every state and session kind it applies to

- **Problem**: `checkAndAdvanceSession` advanced a stock take to review with `WHERE session_status = 'OPEN'` and no regard for the session type. A flagged recount round therefore never went back to review (the web only offers "Submit for review" on OPEN, so it was stuck everywhere), and an opening inventory jumped to review after its first category, which then refused the next claim and the "Complete opening inventory" call. Both were only an inference in the roadmap until a real-DB test ran the round.
- **Fix**: The advance covers OPEN and FLAGGED and skips OPENING sessions; submit-for-review also finishes an opening count already stranded in review.
- **Rule**: When a write moves a parent's status from a child's status, test every parent status and kind that can reach it (here: OPEN, FLAGGED, OPENING), not only the happy one.

## 2026-11-25 — A new end-to-end file spends a budget the other files share

- **Problem**: Every phone end-to-end file signs in as one user, back to back in about ten seconds. Adding `e2e/orders` (124 requests) took the run over the server's 300 requests a minute per person, and the files that failed with 429 were the untouched ones.
- **Fix**: The CI job and local runs start the server with `RATE_LIMIT_PER_MINUTE=1000` (`.github/workflows/ci.yml`, `mobile/device/README.md`).
- **Rule**: Before adding an end-to-end file, run the whole `check:e2e`, not only the new file: shared limits (requests a minute, sign-ins) fail somewhere else.

## 2026-11-25 — Hiding a field from someone who may edit the record destroys it on their next save

- **Problem**: The web menu form saves by removing every recipe line and adding it back with the cost it was shown. Once the server stopped sending costs to people without `inventory:cost`, one edit of a quantity by a menu manager would have reset every per-dish cost to the catalogue's and every typed ingredient's cost to $0, with nothing on screen to show it. The figures also left by routes nobody lists as cost routes: the AI recommendation prompt, the replacement-recipe text and the dish list in Prep.
- **Fix**: A line sent without a cost by a caller who cannot see costs keeps the one the dish has for that ingredient (server, so the phone gets it too), and the web leaves untouched lines alone. `routes/menuCostGate.test.ts` calls every menu route as a holder and a non-holder, and fails when a route is not in its table.
- **Rule**: Before omitting a field from a response, list every editor that reads it and writes it back, and every derived text built from it (prompts, emails, exports). Test the save of a person who cannot see the field.

## 2026-11-26 — A number copied between two units is right only when the units happen to match

- **Problem**: Reorder (`clonePO`) wrote the par shortfall (kitchen unit, kg) as the quantity of a line ordered in bags: 62.5 kg short of a 12.5 kg bag became 62.5 bags. The only test used an item ordered in its kitchen unit, where the bug cannot show. The order guide had the same hole for an item with a package but no pack size.
- **Fix**: `poMath.reorderQty` reads the line's unit with the resolver receiving uses (`resolveQtyToKitchen`) and rounds up to whole units; with no conversion the last quantity is kept and the answer says so (`quantityWarnings`). The guide offers an item of unknown pack size in its kitchen unit.
- **Rule**: Any test of a quantity must include an item whose order unit differs from its kitchen unit, and one whose pack size is missing.

## 2026-11-26 — A screen hidden by JavaScript is still in pictures the system takes itself

- **Problem**: The app lock covered the app as soon as it left the front, and every screen test passed, yet Android's app switcher still showed the open order: Android takes that picture as the app leaves, before React Native draws the cover, and shows it again for a moment on the way back. The walk's first check was also wrong the other way: a plain `uiautomator dump` lists views hidden from screen readers.
- **Fix**: `hideFromRecents` (`mobile/app.config.ts`) turns the picture off natively on Android 13 and later; the walk photographs the app switcher from the home screen, films the way back, and reads the screen with `uiautomator dump --compressed` (what a person can reach).
- **Rule**: A claim that something is never shown is checked on a device, in the app switcher and in a film of the return, not only in the component tree.

## 2026-11-26 — A socket room name from the client is an access request, so list what is allowed, not what is refused

- **Problem**: `bench:join` checked `org_` and `dm_` names and joined anything else, so joining `user_<id>` delivered another person's direct messages. Reactions, edits and deletes sent to a room the socket happened to be in or the sender named, and membership was checked only at join, so a removed member kept receiving.
- **Fix**: `canJoin` is a whitelist (Everyone, own organisations, own threads). A message's audience comes from its stored row (`getMessageAudience`, `isInAudience`). Every membership deletion calls `evictFromOrganisationRoom`.
- **Rule**: Work out rooms on the server from stored rows, allow known names only, and wherever a right is removed also remove the live subscriptions it granted. A new place that deletes `user_organisation` rows must evict too.

## 2026-11-26 — Bench socket input validation belongs in one place

- **Problem**: Each Bench socket handler checked its own payload, and not evenly.
- **Fix**: `onBenchEvent` (`benchSocketGuard.ts`) validates every event against its schema and logs handler errors; handlers receive typed data.
- **Rule**: Register a new Bench event with `onBenchEvent` and a schema, never with `socket.on`, and add it to `benchSocketValidation.integration.test.ts`.

## 2026-11-26 — A code that is valid only until the clock ticks is refused while we are still checking it

- **Problem**: A two-step code was accepted only in its own 30-second step. Changing two-step settings checks the password first (bcrypt, about 0.25 s in CI), so a code sent just before a step change was refused, and the phone end-to-end run failed on main about once in a hundred runs. The integration tests had met this and wrapped it in retries.
- **Fix**: `verifyMfaToken` accepts the current step and the one before it, never a future one. `mfaCodeWindow.test.ts` runs the real library at both ends of a step with a fixed clock.
- **Reuse, checked**: We checked whether a code that has already been used is refused. It is not: `verifyMfaToken` stores nothing, so a used code can be used again within its window. That was so before this change, which widens that window from about 30 to about 60 seconds. A used code is now refused: next entry.
- **Rule**: When a test needs a retry around a time limit, ask whether a person meets the same limit, and fix it there. Test a time window at its boundaries with a fixed clock, never a sleep.

## 2026-11-26 — A socket's handlers must be attached before the first await

- **Problem**: The Bench's connection handler read the person's profile from the database before it attached any event handler. What a client sent as it connected (the phone's and the web's join) arrived during that read and was dropped with no error, and a disconnect during the read was never counted. Stopping the server also waited on open WebSocket and kept-alive connections, which `httpServer.close()` does not end.
- **Fix**: `initBenchSocket` joins the rooms and attaches every handler synchronously, then reads the profile (`announce`) and lists the person only if they are still connected. It returns the function the shutdown path calls: `io.close()`, then after a second it destroys upgraded sockets and idle connections. Posts take a client-made id (`insertPost`, as `insertOnce` elsewhere), so a resend finds its own row.
- **Rule**: In a socket.io `connection` handler, attach every handler before any `await`. Test connect-time events with a database read held open, and test shutdown with a connected client and a timer.

## 2026-11-26 — A one-time code is only one-time if the server remembers it was used

- **Problem**: A two-step code could be used again for as long as it was in time, because checking one wrote nothing. A malformed code reached the code library, which throws, so it answered 500. And the tests relied on the reuse: nine phone end-to-end files each signed in as one user seconds apart, with a 31-second wait and one retry that never ran.
- **Fix**: `takeStep` (`mfaUsedSteps.ts`) keeps the last accepted step per user and checks and records it in one synchronous call after the code is verified, so two requests at once cannot both pass. `verifyMfaToken` refuses anything but a string of six digits first. The phone suite signs in once (`mobile/e2e/signIn.ts`) and shares the session; the tests that need two codes take the previous step's and then the current one's by explicit epoch.
- **Limits, accepted by the owner**: the record is in the server's memory. A restart or deploy clears it, which reopens only the rest of a code's window (up to about 60 seconds), and it holds for one server instance (the Render service record says `numInstances` 1, checked 2026-11-26). Running more than one needs it in the database (a nullable last-step column updated in one conditional UPDATE).
- **Rule**: Check and record a one-time value in one step with no `await` between them, and only when it is accepted. A test that needs several codes takes them from different steps by epoch, never by sleeping or retrying.

## 2026-11-26 — A picked photo carries its place and leaves copies behind

- **Problem**: The phone's certificate upload was described as leaving location out and keeping no photo on the phone; neither was true. `expo-image-picker` on Android copies every EXIF tag, GPS included, into the compressed photo (`exif: false` only keeps it out of the JavaScript answer), leaves the camera's original and the copy in its cache, and React Native's HTTP client keeps a disk cache.
- **Fix**: The photo is rewritten without metadata before it is sent and refused when that fails (`photoMetadata.ts`; the EXIF Orientation tag alone is written back, because on iPhone the photo library path keeps the rotation only in that tag; not checked on an iPhone or iPad, no Mac), the picker's cache is emptied as soon as the photo is read and at start (`photoFiles.ts`), and the stored photo is read with `no-store` into memory.
- **Rule**: A claim about what a native module does not keep or send is read in its source, on both platforms, before it is written in a comment.

## 2026-11-26 — Expo's global fetch refuses React Native file uploads

- **Problem**: Every screen and unit test of the certificate upload passed; on the emulator it failed as "no connection". Expo SDK 58 installs its own `fetch` globally, and its multipart encoder throws on React Native's `{ uri, name, type }` part, which the client reads as a dead network. The merged profile picture upload was broken on the phone the same way.
- **Fix**: Both send a part with `bytes()` from one place (`src/api/photo.ts`), and `photo.test.ts` puts each through Expo's own encoder.
- **Rule**: An upload is proved on a device against a server, not with a mocked client: the tests fake exactly the part that breaks.

## 2026-11-27 — An "is it unlocked" check that has no user answers yes

- **Problem**: The first design of the roster and documents offline copy gated reads on `appLock.isLocked()`. That returns false while the lock has no user yet (`lockedFor` needs a user), so a read made before `setUser` ran would have shown the copy to someone who never unlocked. An owner mismatch only hid the old kitchen's copy instead of deleting it, and a request started for one account could save its answer after a switch to another.
- **Fix**: `lockedCache` reads only when `unlockedUserId` equals the signed-in user, deletes everything (key included) when another account or kitchen opens, takes the owner before each request and refuses a write for a different one, and runs key changes and writes one at a time.
- **Rule**: Gate sensitive reads on a positive match (this person unlocked), never on the absence of a lock. A cache that follows an account captures the account before the request, not when the answer lands.

## 2026-11-27 — Server tests run against the built shared package

- **Problem**: In a fresh worktree a `documentStorageService` test about photo cleaning failed with nothing changed in the server: the server resolves `@culinaire/shared` through its `main`, `dist/`, and that `dist/` was built before the latest `photoMetadata.ts` change on `main`.
- **Fix**: `pnpm --filter @culinaire/shared build`, then the test passed.
- **Rule**: After pulling `main` or changing `packages/shared`, build it before running server tests; a server failure in code that comes from shared is a stale `dist/` until shown otherwise.

## 2026-11-28 — A field added to a status action cannot be saved by sending the status again

- **Problem**: Receiving's line action rebuilds the line's discrepancy on every call (a bare `REJECTED` resets the reason to "other", `SUBSTITUTED` loses the substitute, `RECEIVED` puts back the ordered quantity and price). Saving a new expiry or lot by re-sending the line's current status would have quietly rewritten the issue the chef recorded.
- **Fix**: The status became optional: a body with only the expiry and lot changes those two columns and nothing else, and a status change that leaves them out keeps them, so installed apps never wipe them.
- **Rule**: Before adding a field to a route that runs side effects per call, check what a repeat call with the same status does; give the new field a path that runs none of them.

## 2026-11-29 — A deploy can outrun its hand-applied migration

- **Problem**: `main` deploys on every merge, but production migrations are applied by hand. A server version merged before its migration ran would go live and fail on first use (it happened once: every sign-in token operation failed). Only a manual rule prevented it.
- **Fix**: `migrations/bootCheck.ts`: before listening, a production server compares `migrations/index.ts` with `schema_migrations` (the runner's own `pendingMigrations`), logs the pending ids and the `migrate.ts` command, and exits 1, so the platform keeps the previous release. An unreadable database only warns, like the other start-up reads.
- **Rule**: Still apply a migration before merging the code that reads it; the boot check is the safety net, not the process. A failed deploy that logs "Refusing to start" needs the named migrations applied, then a redeploy.
