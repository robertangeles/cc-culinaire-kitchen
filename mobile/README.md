# CulinAIre Kitchen phone app

Expo (React Native) app for iOS and Android, phone and tablet. How to run the checks and the device walk: `device/README.md`.
Rules that hold for every screen: light paper, copper capitals labels, Fraunces and Inter (`src/theme.ts`); taps at least 56 dp;
screens never call `fetch` (lint rule; only `src/api` does); a tab exists only for a permission the person holds, and the server
checks every call anyway.

## The look: check every screen against this

Run the screenshot walk (`device/README.md`, "The screenshot walk") after changing a screen, open its gallery and go down this list for the phone and both iPad widths:

- Light paper background (`bg`), never white; cards and grouped rows on the sunk paper `Surface` with hairline dividers.
- Section and field labels in copper capitals (`Text variant="label"`: Inter semibold 12, letter-spaced, `accentText`); titles and sentences in Fraunces; a card's or a row's name is `variant="heading"` (Fraunces 20); buttons, chips, numbers and short facts in Inter. Nothing below 16 pt except those labels and the tab bar's. No screen writes these styles out by hand.
- Every tab starts with `ScreenHeader`: the location in copper capitals held close over the title that says what the tab is ("Waste", "Count"); Ask, Brain, Recipes, Menu and Bench, which no location owns, name their part instead ("Kitchen AI" for Ask and Brain, "Recipe book", "Menu & costing", "Where the kitchen talks"). An empty tab (or an empty list on it) shows its state in a card, never a bare line.
- The signed-in app opens on the first button of the person's bar (`homeHref`): Prep for a cook who preps, Waste for one who only logs waste, Ask for someone with no module. Never on a tab under More.
- Nothing clipped or overlapping: lists scroll right up to the tab bar (each tab screen has a safe area of its own, `app/(app)/_layout.tsx`, so no paper strip is left above it), tab labels fully above the system navigation bar, long item names wrap, buttons fit their words.
- At most five tab buttons; more modules go under More (`src/shell/tabs.ts`, `tabBar`), and Account is always reachable. The bar is quiet: fine grey line icons with a short Inter 12 label each, one line, never cut; the open tab (More for a screen under it) is the only one in copper, on a sunk-paper pill.
- On a tablet the content sits in the centred 560 dp column (`Screen` or `Column`), with equal paper on both sides. The Bench is the one two-pane screen: its list (320 dp) beside the open room, whose messages keep the column. The order form is the one wider form: from 768 dp it takes a 960 dp column, the supplier beside the delivery day and each line's fields in one row (`WIDE_FORM_FROM`, `WIDE_FORM_WIDTH` in `src/orders/OrderForm.tsx`).
- A signed-in screen, the location choice and Terms and Privacy start at the top (`Screen` with `align="top"`); the account screens (details, kitchen profile, password, two-step, notifications) too; only sign-in, forgot password, check email, the two-step code, first run, update required and account deleted sit centred down the page.
- The primary action is the copper gradient button; quiet actions are copper text; destructive ones outlined in ember. Offline is the saffron banner, waiting rows say "Waiting to send".
- With the keyboard up, the field being typed in stays visible; a form's button may need a scroll but is never unreachable.
- No pricing, purchase or upgrade link anywhere (subscriptions are sold on the web).

## Layout

| Folder | What lives there |
|---|---|
| `app/` | Screens (expo-router). A module is a route group `app/(app)/(module)/`, plus one entry in `src/shell/tabs.ts` naming the permission that opens it (none when the server asks only for a signed-in person), in the order a line cook uses them (Prep, Waste, Usage, Count, Move, Receive, Orders, Ask, Recipes, Inbox, Transfers, Stock, Menu, Brain, Bench; Roster and Documents are only ever under More). Past five tab buttons, the fifth is More (`app/(app)/more.tsx`), listing the rest and Account. A tab under More keeps its route and loses only its button: never `href: null`, which expo-router turns into a hidden tab that redirects to the first tab when opened. |
| `src/api` | The one network client: auth, refresh, coded errors (`ApiError.code`, `serverCode`). |
| `src/outbox` | The offline queue (below). |
| `src/ingredients` | The shared ingredient picker's data (below); its component is `src/ui/IngredientPicker.tsx`. |
| `src/count`, `src/waste`, `src/prep`, `src/consumption`, `src/movements`, `src/chat`, `src/recipes`, `src/notifications`, `src/transfers`, `src/stock`, `src/orders`, `src/menu`, `src/brain`, `src/bench`, `src/roster`, `src/compliance` | One folder per module: API calls, store (screen state), pure view functions, commands. |
| `src/lock` | The app lock (below): its state (`appLock.ts`, no React), the lock screen, the system prompt, and `useAppLock().confirm(reason)` for guarded actions; the sealed copy of the roster's and documents' last answers (`lockedCache.ts`). |
| `src/profile` | The profile picture's picker and the kitchen profile form's rules. |
| `src/photos` | A picked photo without its metadata, in memory only (profile picture, certificates). Upload one with `photoForm` (`src/api/photo.ts`), never as `{ uri }`. |
| `src/ui` | Components shared by every module, `Column` (the tablet column) among them. |
| `packages/shared/src/schemas` | The zod schemas of what the server sends, parsed leniently at the boundary (`lenient.ts`). |
| `packages/shared/src/utils/menuCosting.ts` | Menu and recipe costing (line cost, food cost %, margin, plate P&L cost, classification, the 35% alert and 30% category target). The phone imports costing from `@culinaire/shared`, never its own copy; the server and the web import the same functions. Where the web editor and the server round or guard differently each keeps its own named function (`previewLineCost`, `editorItemCosts` for a live preview; `storedLineCost`, `storedItemCosts` for what the server saves): a phone editor uses the preview ones, and the differences are listed in `menuCosting.test.ts`. |

## The offline queue (`src/outbox`)

Anything a person does where signal is poor is a **command**: it is written to the phone's SQLite `outbox` table first (the screen
shows it at once as "waiting to send"), then sent in the background. Nothing is dropped without the person seeing it.

A command has a **type** (`waste.log`), a **version** (the shape of the stored JSON) and a **handler** registered for the type:

```ts
export interface CommandHandler<C> {
  type: string;                  // "waste.log"
  version: number;               // bump when the stored shape changes; give `upgrade` for old rows
  key(command: C): string;       // commands with one key are sent in the order saved: "waste:<id>"
  send(command: C, entry): Promise<void>;   // throws ApiError; must be safe to repeat
  isApplied?(err): boolean;      // a refusal that means "the server already has it" (409 ALREADY_CONFIRMED, a 404 on delete)
  classify?(err): Outcome;       // override how a refusal is read; the server's `code` decides, never its English text
  maxServerFailures?: number;    // stop retrying 5xx after this many and ask the person (network failures never count)
  fold?(open, incoming, mayBeOnServer) // what a newer command does to an open one: merge, "cancel", or "append"; only "append" once it may be on the server
  creates?: boolean;             // this command makes what its key names (a waste log): discarding it discards the later commands with the key
  latestOnly?: boolean;          // only the newest command per key matters (counts)
  describe?(command: C): string; // the line shown in the sync list (Account tab); no `describe` = not listed there
}
```

Add a module's commands in four steps: (1) a `<module>Commands.ts` exporting `xxxHandlers(client)` (copy `src/waste/wasteCommands.ts`);
(2) add them to `handlers` in `src/runtime/appOutbox.ts`; (3) enqueue with `outbox.enqueueCommand(type, command)` and call `runner.kick()`;
(4) list the command types in `QueueStatus` where it is used (Account tab: `types={[...]}`). Mint the row's **id on the phone**
(`newUuid()` in `src/outbox/uuid.ts`) and send it as the server's client-made id (`wasteLogId`, `consumptionLogId`, `stockMovementId`,
`prepSessionId`, `transferId`, `requestId`): a repeat after a lost reply then finds the same row (server answers 200 with the stored row, 201 the first time).

What the queue does, which the tests in `src/outbox/*.test.ts` pin down:

- **Ordered replay**: oldest first, one at a time, at most 20 sends a minute; a command waits for every earlier open command with the same key.
- **Retry with backoff** (5 s, 15 s, 1 min, 5 min, then every 5 min) on network failure, timeout, 429 and 5xx. A handler may cap 5xx tries (`maxServerFailures`).
- **A refusal is kept**: 400/403/404/409 (and an unreadable reply) put the command in "needs attention" with the server's message; it is not resent by
  itself. The person taps *Try again* or *Discard* (a discarded command stays on the phone as a record). Never silently dropped.
- **Already applied is success**: `isApplied` per handler (waste delete treats 404 as done).
- **Session ended (401)**: the drain stops, the command parks as "signed out" and goes back in the queue after the next sign-in (`requeueSignedOut`).
- **Survives a restart**: rows are in SQLite; a send caught mid-flight by a crash is requeued at launch (`recover`). Entries belong to the account that made them.
- **Newer app, older app**: an entry whose type or version this build does not know is kept as "needs attention / unsupported", never sent or dropped, and is
  looked at again after an update.
- **Folding**: a change made before the command leaves the phone is merged into it (edit of an unsent waste log = one POST with the final values; delete of an unsent log
  sends nothing). A command that has been tried and not definitively refused (on the wire, or a timeout, a 5xx, a lost reply, a crash) may already be on the server, so it is never
  changed or cancelled: the new one goes after it. One the server definitively refused can still be corrected in place.
- **Counts** are the built-in `count.saveLine` handler (one entry per item; a newer number replaces the older one). The count flow is unchanged.

## The shared ingredient picker

`src/ui/IngredientPicker.tsx` + `src/ingredients`. The component takes an `IngredientSource` (`src/ingredients/source.ts`):

```ts
const source = createIngredientSource({
  catalogue,            // createCatalogue({ client, kv, key, path }): the organisation's ingredients, downloaded in the background, read from the phone
  recents,              // createRecents({ kv, key, max }): what this person picked last, newest first
  moreNames: (q) => ..., // optional: names the server suggests for what was typed (waste: its own history and recipes)
});
<IngredientPicker label="What was thrown away" value={name} onChangeText={setName} onPick={(p) => ...} source={source} />
```

Empty, it offers recent items; typing shows matches from the phone at once (prefix, then word-prefix, then contains; accents and case ignored) and, 300 ms later, the
server's extra names. It works with no signal. A name that is in no list is accepted as typed (waste stores text). `onPick` gives `{ name, ingredientId?, unit? }`
(`unit` is the item's kitchen unit from the catalogue, or the unit last used; `itemType` is the catalogue's KITCHEN_INGREDIENT, FOH_CONSUMABLE or OPERATIONAL_SUPPLY). Usage and Move build their own `IngredientSource` (the catalogue and their own recents, no server name list) and reuse the component; transfers and orders do the same. Those two need the item's id (the server takes an ingredient, not free text), so a name that is not in the list is refused on the form, and so is an item whose unit is not known ("Pick the item from the list again"): the unit is cleared whenever the name is retyped or an item without a kitchen unit is picked, so an earlier item's unit is never carried over.
The catalogue download is `catalogueRoute(user)`: `GET /api/inventory/ingredients` for someone with `inventory:count`, and for a cook who may only log waste `GET /api/waste/ingredients`,
a read-only list of id, name and kitchen unit (no cost, stock or supplier; the server opens it to `waste:log` and `inventory:count`). Both are kept on the phone the same way and read offline.
If a download fails (no signal, or a server that does not have the route yet) the last list stays and the picker still offers recent items and the server's name suggestions.

## Ask Antoine (`src/chat`, `app/(app)/(chat)`)

The Ask tab is shown to everyone signed in: the server asks for no permission on chat, conversations or recipes (a tab entry
without `anyPermission` in `src/shell/tabs.ts`). Guest chat is not on the phone yet.

`POST /api/chat` is a chunked HTTP POST that answers in the Vercel AI SDK v4 data-stream format, one `<code>:<json>` line per part;
it is not SSE. `src/chat/dataStream.ts` joins lines split across network pieces and reads `0` (text), `3` (error) and `8`
(the `brain_grounded` annotation); everything else is skipped. The server keeps no chat state, so every question sends the whole
history (`chatStore.ts`). The body arrives through `client.stream`, which uses `expo/fetch` on the phone (the built-in fetch buffers).
A refusal is read from the server's `code`, never its English: `RATE_LIMITED`, `AI_UNAVAILABLE`, `AI_TIMEOUT` (and the client's own
time-out), `FREE_SESSIONS_EXHAUSTED`, signed out, no signal. A `3:` part partway keeps what arrived next to the message. The
conversation is saved after each finished or stopped answer (`POST /api/conversations` with an id made on the phone, then the messages
with their ids; both are safe to repeat; one save runs at a time). As on the web, a save sends only the messages not saved yet: the server builds a Brain
memory from what each save sends, so sending the whole conversation again would repeat it.

**Streaming on a real phone (the spike), 2026-11-24.** Chat chunks arrive one at a time through `expo/fetch` on the moto g86
(development build, Android, against a local server whose model is `device/fakeModel.mjs`, no paid calls). In the device walk
(`device/chatRecipes.device.test.ts`, all 10 steps passed) the screen was read while an answer streamed one line every 2.5 s: its
lines on screen went 1, 2, 3, 4, 5, 6, 7, 8 with Stop showing until the end; a second answer stopped after 3 lines kept those 3. Not yet run on an iPhone or an iPad (no Mac). How to read the phone's
screen from a test: uiautomator only dumps an idle screen, so text that changes faster than about once a second cannot be sampled
(the walk slows the fake model down; the Recipe Lab's clock steps every 5 s for the same reason and for screen readers).

Differences from the web chat (`ChatContainer.tsx`, `ConversationList.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Guests can chat (`gate: "guest-ok"`) | Signed-in people only | Guest chat is a follow-up. |
| Errors are matched on the English text: one "Something went wrong" for 429, 503, 504 and a stream error | One plain sentence per `code` (too fast, not available, too long, signed out, no signal, free sessions used up) | The phone branches on the code. |
| Free sessions used up: "Upgrade to continue" links to the profile | The sentence only, no link and no Try again | No billing or upgrade links in the app (owner, Q7). |
| No retry | Try again after a failure sends the same history again (a half answer is dropped first) | Asked for in this wave. |
| Leaving mid-answer moves the stream to the background (it is re-POSTed) | Leaving the conversation stops the answer; what arrived is saved | A background answer is a follow-up. |
| Image mode and the web-search toggle (when the site settings turn them on) | Not on the phone | Follow-up. |
| Markdown with GFM (tables, code blocks, images) | Headings, lists, bold, italic and links (`src/ui/Markdown.tsx`, shared with the legal pages); a table or code block shows as plain text | No new dependency. |
| "Grounded in your Brain" chip, dismissible, expands to the note titles | The same label, expands to the titles; not dismissible | |
| Delete (hover trash) without asking | Delete asks first | |
| A failed save is silent | "Not saved yet" with Save again | |
| Empty state subtitle is the site's description | A fixed line | The site settings are not read by the phone. |
| No rename | No rename | Same (the server's PATCH is never used). |

## Recipes (`src/recipes`, `app/(app)/(recipes)`)

The Recipes tab is shown to everyone signed in. It opens on My Recipes; "Create a recipe" is the culinary Recipe Lab; a recipe opens its own page.

Generation (`labStore.ts`) can take up to two and a half minutes (the server stops at 150 s with `AI_TIMEOUT`; the phone waits 170 s).
The screen shows the time so far, how long it usually takes, and Stop. The server saves a recipe only when it is made, and a stop, a
time-out or a model failure saves nothing and costs no session (PR 215). Only a reply lost after the server finished can leave a recipe
the phone never heard about, so before generating the phone notes the newest of My Recipes (without that look the request is not sent),
and after a lost reply or a stop it looks again. A recipe that was not there when the request began is offered as a question ("A new
recipe appeared. Is it this one?", it may have been made on the web meanwhile) instead of being made twice. "Nothing was saved" is said
only when that second look worked and shows no new recipe; when it could not be made the screen says so, asks the person to look in
My Recipes first, and offers Check again beside Try again (a Try again from there looks once more before it sends anything). A dropped
connection is different from a stop or the phone's own time-out: the server does not see a phone change networks and may still be
writing, so until its limit has passed (160 s after the request was sent) the screen says the recipe may still be on its way, looks in
My Recipes every 15 s, and offers Check now but not Try again. The lab opens a finished recipe only while its screen is in view. A recipe that finishes while the person is back on My Recipes appears in the
list. Returning to My Recipes reads every page already loaded again, so the list keeps its length and a recipe added or removed elsewhere shows as the server has it. Refine (`recipeStore.ts`) is a
proposal: nothing is saved until Accept (`accept-refinement`); Discard drops it; once Accept is saved the proposal is gone even if the
recipe cannot be loaded again. The owner's switch is `PATCH /api/recipes/:id`
`{ isPublicInd }`, shown at once and put back if the server refuses. Ownership comes from the server: `userId` is sent only to the owner.
An image the server keeps itself has a site-relative path, which the phone completes with the server's address (`recipeApi.ts`).

Differences from the web (`RecipeLabPage.tsx`, `RecipeForm.tsx`, `MyShelfPage.tsx`, `RecipeRefinePanel.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Recipe, Patisserie and Cocktail labs | The culinary Recipe Lab only | The other labs are out of scope for this wave. My Recipes still lists and opens their recipes. |
| The same culinary fields; servings is a number box | The same fields and lists; servings is a − / + stepper (1 to 100) | |
| "Generating..." on the button; no way to stop | Time so far, the usual duration and Stop | An honest wait. |
| A retry after a lost reply can make the recipe twice | A recipe that appeared is offered first ("is it this one?"); if the shelf cannot be read, Check again | Uses the server's rule that nothing is saved unless made. |
| "Grounded in your Brain" chip on the lab result | The same chip on the page of the recipe just made, expands to the note titles | Matched. Only the generate reply carries it, so it is not shown when the recipe is opened later. |
| The result is shown on the lab page (kept in the browser session) | The saved recipe's own page opens | |
| My Recipe Book: All / Culinary / Patisserie / Spirits, search over what is loaded, Load more, "Showing X of Y" | The same | |
| Archive, ratings and view counts on the cards | Not on the phone | Follow-up. |
| The recipe page: versions, share, email, edit, image regeneration, ratings and reviews, flavour balance, nutrition, wine pairing, baker's percentages | Image, facts, ingredients, method, pro tips, why it works, allergens, the model's note | Read and refine only in this wave; image regeneration is a follow-up. |
| Refine: Cancel, Try Again, Accept Changes | Discard, Accept changes (refine again to try again); Stop while it works | |
| Public/private on the lab result and the shelf | "Only me / Public" on the recipe page, for the owner only | |

## Tablet width

Content sits in a centred column of at most 560 dp, `COLUMN_WIDTH` in `src/ui/Screen.tsx` (`Screen` does it for every screen built on it; the count, waste, prep, usage, move, receiving, transfers, stock, chat and recipe screens lay themselves out and use `src/ui/Column.tsx`, which reuses the same number).
Phones fill the width. Padding goes outside `Column`, never inside it, or the content sits narrower than every other screen. jsdom does no layout, so the screen tests check only the column's constraints (full width, 560 dp cap, centred): `tests/waste.test.tsx`; `tests/prep.test.tsx` at 390, 820 and 1180 wide; `tests/usage.test.tsx`, `tests/moves.test.tsx`, `tests/chat.test.tsx` and `tests/recipes.test.tsx` at window sizes of an iPad in portrait (820 x 1180) and landscape (1180 x 820) and a phone (390 x 844). `tests/receiving.test.tsx` at an iPad's width. The look is for the device walk. Usage and Move use `Column` and have no second column definition. They have no two-column layout: a tablet gets the same column in the middle of the paper. `tests/transfers.test.tsx` and `tests/stock.test.tsx` at both iPad sizes and a phone. `tests/orderNew.test.tsx` checks the order form's wide layout at both iPad sizes and the column on a phone.

## Add Sign in with Apple (`app/link-apple.tsx`)

Account > "Add Sign in with Apple" (iPhone and iPad only: `appleEnabled`, so Android never sees it) calls `authApi.linkApple` -> `POST /api/auth/apple/link`.
It asks for a fresh Apple credential (new nonce each time, `appleCredential`) and the proof the server wants for changing two-factor settings: the password when the account has one,
the authenticator code when MFA is on (also when the server asks for it though the profile did not say). An account with no password sends none; if it signed in more than 10 minutes ago
the server answers `RECENT_SIGN_IN_REQUIRED` and the screen offers Sign out. Closing Apple's sheet changes nothing and says nothing. An account that already has Apple shows that, with no form.

**Hide My Email.** Someone who registered by email and signs in with Apple while hiding their email gets Apple's private relay address, which never matches by email, so the server makes a second account.
Linking from the signed-in account avoids that: the server joins Apple's stable id to this account, and every later Apple sign-in opens it. Screen tests cover that the link carries the account's own proof and
the screen never reads or sends the relay address; that Apple's id then resolves to the same account is the server's (`appleSignInService`). An Apple ID already used by another account answers `APPLE_ALREADY_LINKED`: two accounts that already exist are not merged.
Not on the phone: unlinking (the web has no such page either).

Compared with the web: the web has no Apple link page at all (Sign in with Apple is phone-only), so there is nothing to mirror; the proof rules are the web's MFA-change rules.

## Waste (`src/waste`, `app/(app)/(waste)`)

The Waste tab is shown to `waste:log` holders. The screen shows today's entries at the current location (the server's list, kept on the phone, with the queue laid over it),
per-unit totals, "Log again" buttons for the six latest items, and every entry with whether it is sent. Log, change and delete only write to the queue.
Differences from the web waste page (`packages/client/src/components/waste`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| The page needs `waste:read`; logging has no separate key in the web nav | The tab needs `waste:log` (PR 202's key for log/edit/delete of your own entries) | A cook can log without seeing team reports. A `waste:log`-only user therefore has a phone tab but no web page. |
| Daily total adds every quantity and labels it "kg" | Each unit on its own ("2.5 kg · 3 bunch"), cost of the entries that have one | The web number is wrong for a mix of units. |
| "Today" is the UTC date (`toISOString().split("T")[0]`) | Local midnight to midnight, sent as timestamps | A venue's day is not the UTC day. |
| Recent list and quick buttons read `data.logs`, the server sends `data`: they are always empty | Reads `data` | Web bug, not fixed here. |
| Quick buttons: the top 5 of the last 10 entries, fill the name only | The 6 latest distinct items, fill name, unit and last quantity; work offline | Two taps to repeat a portion. |
| Free-text name with server suggestions (waste history, recipes) | The same suggestions plus the downloaded catalogue and recent items | Offline, and fewer typos. |
| Lists all my entries, whatever the location | The current location only; entry carries `storeLocationId` | A log replayed after a location switch must land where it was made. |
| Edit cannot clear the cost (only sends when set) | Sends `null` to clear it | The server allows it. |
| Delete has no confirmation; a failed delete or edit is silent | Delete asks first; a refusal stays on screen with Try again or Discard | |
| `loggedAt` is the server's clock | The phone's clock when the entry was made | A queued log keeps its time. |
| Team view, Dashboard, Reuse Ideas | Not on the phone yet | `waste:read` features, later wave. |

## Prep (`src/prep`, `app/(app)/(prep)`)

The Prep tab is shown to `prep:read` or `prep:manage` holders (the server lets either tick, for anyone who works at the session's location, so any role can be given prep).
The list is today's open session at the current location, found by the phone's **local date** and the location, whoever made it: every cook at the location works from one list.
It is read now, when the app wakes, on pull-to-refresh and every 30 seconds (nothing pushes to the phone), and kept on the phone for no-signal starts (only if it is today's).
Tick, untick, skip and undo skip write one `prep.tick` command per task (only the newest per task is sent; the cook's tap is the final word, so no `expectedStatus`) and send the phone's time as `completedAt`.
Planning (`prep:manage`, the Plan screen) saves `prep.create` (client-made session id, location, local date, optional covers), `prep.selections` and `prep.generate` (`requestId`) in that order under one key.
A repeat of any of them answers 200 itself, so no 409 means "already applied" here: `PREP_SESSION_ENDED`, `CONFLICT`, 403 and 404 stay on the row (or on the "list is waiting to be made" card) with the server's words, Try again and Discard.
The plan is only offered when no list exists: generating again rebuilds the tasks and would wipe their ticks. It reads the server again first, so a list a colleague just made is not made twice (two phones planning offline at once can still make two sessions: the server has no unique key for a day and location; the newest one is shown).
Not built, and possible later: add, edit or delete a task. **They exist neither on the web nor on the server** (tasks only come from generating a list; `PATCH /api/prep/tasks/:id` changes status and `assignedTo` only), so there is nothing to mirror.
Differences from the web prep page (`KitchenCopilotPage.tsx`, `components/copilot`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Page needs `prep:manage` only | Tab needs `prep:read` or `prep:manage`; planning needs `prep:manage` | PR 202's split: a `prep:read` cook can tick without the web page. |
| "Today" is the caller's newest open session of any date and place (and a new one is made with the UTC date, so a morning in Sydney is yesterday) | The open session for the phone's local date at the current location, whoever made it | One list for the whole line; the server's `date` + `storeLocationId` query. |
| Ticks wait for the server; a failed one shows a message and the box stays | Saved on the phone at once, sent in the background; a refused one stays on its row with the reason | Offline-first. |
| No `completedAt`, so the server stamps the time it arrives | The phone's time of the tick | An offline tick keeps its time. |
| Shows no one's name on a done task | "Done by you" or "Done by a colleague", and the time | `completedBy` is a user id; **a name needs a small read-route** (not added: out of scope). |
| Assign a task to a staff name (free text) | Not on the phone | Free text on a phone is a poor fit; also the web's assign sends `status: "pending"` and can undo a colleague's tick. Later, with a user picker. |
| End session (with actual covers) | Not on the phone | Ending is a manager's act on the web; the phone keys on the date, so tomorrow starts clean. |
| Edit selections (regenerates the list), forecast covers to suggested portions | Plan once per day; portions typed or stepped, or "Use the last plan's portions" | A regenerate wipes ticks. Forecast suggestions: later. |
| "Use previous selections" reads `{selections}`; the server sends a bare array, so it does nothing | Reads the bare array | Web bug, not fixed here. |
| Portions start at 1 when a dish is ticked | Start at 0 (not picked); `+` makes 1 | A list of every dish with steppers has no tick box. |
| `expectedCovers` is never sent when the session is made | Sent when the cook types it | The progress card shows it. |
| Dishes of a task: text after the first `for ` of the description | Text after `Prep <ingredient> for `; nothing for a hand-typed description | An ingredient with "for" in its name broke the web's split. |
| Cross-usage, High impact, History, team/personal toggle, print sheet, waste-alert banner | Not on the phone | Later waves. |
| Task add, edit, delete | Not on the web or the server | See above. |

## Usage (`src/consumption`, `app/(app)/(usage)`)

The Usage tab is the web's "Internal Usage" (inventory, Transfers tab). It is shown to `inventory:count` holders, the key the server asks for on every consumption route
(and on the catalogue download the picker uses, so nobody who sees this tab is left without ingredients). The screen shows today's entries at the current location (the server's
list, kept on the phone, with the queue laid over it), per-unit totals with returns kept apart, "Log again" buttons for the six latest items, and every entry with whether it is sent.
Log, change and delete only write to the queue (`consumption.log`, `consumption.edit`, `consumption.delete`, ids made on the phone as `consumptionLogId`); the server answers a repeat with 200 and takes no second deduction.
Refusals stay on the entry with the server's words and Try again or Discard: another person's id (409 `CONFLICT`), a location the person does not work at (403 `LOCATION_NOT_ALLOWED`),
units that cannot be converted (422 `INCOMPATIBLE_UNITS`), an item the server does not know (404 `NOT_FOUND`), an edit or delete after 24 hours (409 `EDIT_WINDOW_EXPIRED`, a refusal, never "already applied"),
someone else's entry (403 `FORBIDDEN`). A delete of an entry that is already gone is success (200 now, a 404 from an older server).
Differences from the web (`packages/client/src/components/inventory/ConsumptionLogger.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| The Inventory page opens for `inventory:count`, `inventory:manage`, `inventory:transfer` or `inventory:hq`; the form's own routes need `inventory:count` | The tab needs `inventory:count` | A person with only manage, transfer or HQ sees the web page but gets 403 on logging. Web gate is wider than the server's. |
| Items come from the location (`GET /locations/:locId/ingredients`): only items active there, with the stock on hand, greyed out at zero (except for Return to Stockroom) | The shared picker searches the organisation's whole catalogue, works offline, shows no stock and never blocks an item at zero | The server checks neither activation nor stock; offline the phone cannot know them. An item not active at the location can be logged and makes a stock row there. A location-activated list is a small read-route follow-up. |
| Unit is the location's unit override, else the kitchen unit | Always the item's kitchen unit (shown under the quantity) | The server converts any unit to the kitchen unit; the phone does not download overrides yet. Where an override exists, the number the person types is in the kitchen unit. |
| Optional "Dish" for the Kitchen reason (`menuItemId`, for yield variance) | Not on the phone | The dish list needs `menu:read`; comes with the menu wave. |
| Entries are final: "no edits", although the server lets the logger or an Administrator change and delete within 24 hours | Edit quantity, reason, shift and notes, and delete, your own entries (an Administrator any); the item cannot be swapped | Asked for in the wave. A change after 24 hours is refused by the server and shown. |
| Asks "That's a move, not usage" (modal) for FOH usage of kitchen ingredients and FOH consumables, with "Record as movement" carrying item and amount to the movement form | The same question as an alert with the same three answers; "Record as movement" opens Move filled in. An item whose type the phone does not know yet (a catalogue saved before it was sent) counts as a kitchen ingredient. Not asked when editing | Same rule, `FOH_MOVE_ITEM_TYPES` in `packages/shared/src/schemas/consumption.ts`. |
| The form's header and submit button say "Transfer" | "Log usage" | Web wording slip next to the Location Transfer view; not fixed here. |
| Reasons and shifts are lists in `ConsumptionLogger.tsx` | The same keys and labels, copied to `packages/shared/src/schemas/consumption.ts` | Keep the two in step until the web imports the shared list. |
| Lists everyone's entries at the location whose `loggedAt` falls on the browser's calendar day | Local midnight to midnight sent as timestamps; other people's entries are shown read-only with their name | A venue's day is not the UTC day. |
| `loggedAt` is the server's clock | The same: the route takes no time. The phone shows its own clock until the entry is sent, then the server's | An entry made offline and sent after midnight moves to the next day's list. Waste sends its own time; the consumption route could too (needs a server change, not made here). |
| Counts only "N today" | Per-unit totals; "Return to Stockroom" entries are shown apart, never added to usage | Mixed units cannot be added. |
| A quantity of zero or less is refused on the form only | Refused on the form and again before an edit is queued | The edit route stores any number. |
| Quick buttons: none | "Log again" for the latest six items, with unit, quantity and reason | The 15-second entry. |
| Location Transfer view (create, send, receive) | The Transfers tab (below) | |
| No adjustment screen | None | The web has none either: stock is changed by counts, and the only way to put stock back is the Return to Stockroom reason. |

## Move between areas (`src/movements`, `app/(app)/(moves)`)

The Move tab is the web's "Move Between Areas", shown to `inventory:count` holders. A move ("4 bottles, Stock Room to Bar") changes no stock: the item stays on site until it is sold or wasted. One command, `movement.log`, with its id made on the phone (`stockMovementId`);
it is sent to the location the move was made at. The areas and the latest moves are kept on the phone, so the form works with no signal once it has opened once with one.
Refusals stay visible: an area that is not at the location (404 `NOT_FOUND`), an area no longer in use or the same area twice (400 `VALIDATION`), units that cannot be converted (`INCOMPATIBLE_UNITS`).
Differences from the web (`StockMovementForm.tsx`):

| Web | Phone | Why |
|---|---|---|
| Item search over the location's items (six results), stock shown | The shared picker over the organisation's catalogue, no stock | As for Usage. |
| Unit is the location's override, else the kitchen unit | The kitchen unit | As for Usage. |
| From and To are drop-downs; To leaves out the chosen From | Rows of chips; the same rule | |
| Fewer than two areas: "No areas yet" / "You need a second area" | The same words; with no signal and nothing downloaded yet it says the areas have not been downloaded | |
| "Recent moves": the latest ten, from the server | The latest twenty, with moves still waiting to send laid over them, each with its state | Offline-first. |
| `movedAt` is the server's clock | The same; the phone shows its own clock until the move is sent | As for Usage. |
| Moves cannot be changed or deleted | The same | The server has no route for it. |
| No quick buttons | "Move again" for the latest six moves, with item, amount and areas | |
| Notes up to 500 characters | The same, checked before it is queued (as is an amount over 99,999) | The server refuses both. |

## Transfers (`src/transfers`, `app/(app)/(transfers)`)

The Transfers tab is the web's "Location Transfer" view (Inventory, Transfers tab). Transfers and Stock come last in the tab order (weekly store-room work), so for most people they sit under More. It is shown to `inventory:count` holders, the key the server asks for to list and receive;
making, sending and cancelling are `inventory:manage` and are offered only to holders. The list is the transfers to and from the current location (the server's newest 50, plus every
one still on its way here, however old), kept on the phone for no-signal starts, with the queue laid over it: **To receive** (sent here, not received), **Sent from here**, **Received here**.
A transfer's page shows its lines; from the location it leaves, Send now and Cancel transfer (asks first); at the location it is going to, once sent, what arrived, line by line.
Every write goes through the queue (`transfer.create` with a phone-made `transferId`, `transfer.send`, `transfer.cancel`, `transfer.receive`; one key per transfer, sent in order):

- A repeat is safe: create answers 200 with the stored transfer; a second send, cancel or receive is 409 `ALREADY_CONFIRMED`, read as done for send and cancel (the stock moved once).
- For a receive, `ALREADY_CONFIRMED` is done only when the server says this person received it (a lost reply). When someone else received it first, these quantities were never saved: the row keeps
  "Someone else received this transfer first..." with Try again and Discard.
- A refusal stays on its transfer with the server's words: a send after a cancel or a cancel after a send (409 `INVALID_STATE`), an id that is someone else's (409 `CONFLICT`), a location or item
  outside the organisation (404 `NOT_FOUND`), a location the person does not work at (403 `LOCATION_NOT_ALLOWED`), a bad line or quantity (400 `VALIDATION`).
- A transfer made with no signal can be sent or cancelled before it leaves the phone; a cancel then drops it (the server never hears of it).
- Receiving needs the transfer's lines: it works with no signal once the transfer was opened with one (`transfers.detail.<user>.<id>` on the phone).
- A transfer made on the phone shows its lines from the queue for as long as its create has not been accepted, whatever is queued behind it (a send, a cancel); once the server holds it, the page reads the server's copy, so what the destination received shows.
- The form checks what the server would refuse (a destination, at least one item, each picked from the list with a known unit, an amount above 0, no item twice, on receive 0 or more),
  never stock: ten litres can go with five on the books, as on the server (stock goes negative until the next count).

Differences from the web (`TransferList.tsx`, `TransferForm.tsx`, `TransferReceiving.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| The page opens for `inventory:count`, `inventory:manage`, `inventory:transfer` or `inventory:hq`; New Transfer is shown to all of them | The tab needs `inventory:count`; New transfer, Send now and Cancel only for `inventory:manage` | The server's gates; `inventory:transfer` gates no route. |
| An "Incoming Transfers Awaiting Receipt" banner, then Outgoing and Incoming (a transfer on its way is listed twice) | To receive, Sent from here, Received here: each transfer once | |
| Statuses as codes (INITIATED, SENT, DISCREPANCY) | Words: Not sent yet, On its way, Received, Received with differences, Cancelled; an unknown status as sent | |
| Create, then a separate Confirm Send on the expanded row | "Send now" (create and send) or "Save, send later"; send and cancel on the transfer's page | Fewer taps for the usual case. |
| Edit a transfer not yet sent: change quantities, add items (`PUT`, `POST /lines`), change the note | Not on the phone | Not in this slice: cancel it and make a new one. |
| Items from the location's own list (active items; an item at a known zero is greyed out, "Out of stock", and cannot be added) | The shared picker over the organisation's catalogue, offline; "You have" per line (a dash when hidden or unknown); never blocks on stock | The server checks no stock; the phone cannot know it offline. |
| "You have" and "They have" (the destination's stock) per line | "You have" only | "They have" needs the destination's whole item list downloaded; later. |
| Unit is the location's override, else the kitchen unit | The kitchen unit | As for Usage. |
| Receive: every line starts at what was sent; a "Quantity Discrepancy Detected" note | The same, plus "Short by" or "Over by" on each line that differs, and a quantity below 0 is refused on its line | |
| A failed send, cancel or receive is swallowed ("error handled by hook") | Saved on the phone; a refusal stays on the transfer with the server's words | Offline-first, nothing silent. |
| Deep link `?transfer=` from an ingredient's history | Not on the phone | |

## Stock (`src/stock`, `app/(app)/(stock)`)

The Stock tab is shown to `inventory:count` holders (the key on the dashboard, the location's item list and catalogue requests). Its screens read what was last downloaded
(`stock.<user>.<location>`: the dashboard, the item list, the areas and where items are kept, and the time), so a no-signal start shows the last known figures and says from when.

- **Dashboard** (`GET /locations/:locId/dashboard`): the server's critical (at or under a quarter of par) and low (at or under three quarters) lists, each opening to its items and each item to its page;
  the stock value by category for `inventory:cost` holders only; the stock take in progress and the last count.
- **Look up an item**: with nothing typed, the items used here, A to Z (`GET /locations/:locId/ingredients`, which lists only items active at the location); typed, the whole catalogue (the same
  download the picker keeps, `catalogue.<user>`; an item not used here has no quantity here, a dash). An item's page shows its
  store-room stock here against par, the server's low or critical flag, the areas it is kept in (`/storage-areas/assignments`), its supplier and, for `inventory:manage` holders, its stock at every location
  (`GET /ingredients/:id/stock-levels`, online only). Filters offers Low (75% of par or less) and Critical (25% or less) to `inventory:cost` holders: the location's par, else the organisation's.
- **Ask for a new item** (`catalog.request`, phone-made `requestId`, `POST /catalog-requests`): name (required, up to 200), type and category (the web's lists, `CATEGORIES` and `ITEM_TYPES` from
  `@culinaire/shared`), unit, how many are on hand. **My requests** is the server's list of this person's requests (`GET /catalog-requests/mine`, the newest 50, read whenever the screen comes into view)
  with HQ's outcome (Sent for review, Added to the catalogue, Not added with HQ's reason), and laid over it the requests still on this phone (waiting, refused, discarded).

**Blind count rule.** Where the server leaves a quantity or value out (no `inventory:cost`: `currentQty`, `stockValue`, `valueByCategory`), the phone shows a dash, never 0, and decides nothing on it
(`qtyText`, `valueRows` in `src/stock/stockView.ts`; the schemas in `packages/shared/src/schemas/storeRoom.ts` keep the field absent). Low and critical lists still show, because staff need to know what
is running out. `GET /ingredients/:id/stock-levels` leaves the quantity and cost out for a manager without `inventory:cost`; the phone also drops the quantity itself, for a server from before that change.

**Stock by area.** Stock is kept per location and zone (store room, shelf), not per storage area, on the server and the web alike: an item's page shows its store-room stock here and the areas it is kept in,
never a quantity per area (owner decision: nothing per area is invented).

Differences from the web (`LocationDashboard.tsx`, `IngredientCatalog.tsx`, `CatalogRequestQueue.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Organisation summary table and a drill-down into another location (org admins) | Not on the phone | HQ review is the next slice. |
| Set-up checklist while inventory is not active | Not on the phone | Set-up stays on the web (Wave 7). |
| Critical and low lists (collapsed), each row "qty unit / par N" and "$N at risk" | The same lists and figures, a dash where hidden; no "at risk" figure; each row opens the item | |
| Value by category: the top six, with a share in % | The top six as bars with their value | |
| Forecast recommendations card | Not on the phone | Reorder forecasts are a later slice. |
| Category health chips | Not on the phone | The lists say the same per item. |
| "No inventory data yet" | "No stock figures yet" | |
| No offline view | The last download, with its time | |
| The catalogue: a table with costs, filters (type, allergen, status), add, edit, archive | Read-only lookup and item page | Catalogue editing stays on the web (Wave 7). |
| An item's stock at every location (managers) | The same route, for `inventory:manage`; quantities hidden without `inventory:cost` | |
| Staff cannot ask for a new item anywhere (only HQ's review queue exists, `CatalogRequestQueue.tsx`) | Ask for a new item, and My requests with HQ's outcome | Nothing to mirror; HQ still approves on the web. |
| An item's stock per storage area | None on either: stock is per location and zone; the phone shows where an item is kept | See "Stock by area" above. |

## Menu (`src/menu`, `app/(app)/(menu)`)

The Menu tab is the web's Menu & Costing page (`MenuIntelligencePage.tsx`): its Dashboard, Menu Items and Engineering Matrix tabs, the item's page and form, Category Settings and Record sale with its CSV import. It is shown to `menu:read` holders, the key on every
menu route, and comes last in the tab order. Adding, changing and deleting items, saving a target, voiding a sale, Recalculate, the units sold import and the AI recommendations are offered only to `menu:manage` holders, and per item only where the server says `canManage`
(its creator or an organisation admin). The menu belongs to the organisation; a sale is recorded at the current location.

**Costs.** A food cost, percentage or margin is the server's stored figure (`storedItemCosts`), shown only to `inventory:cost` holders and only when the server sent it. The server leaves menu costs
out for anyone else (`forViewer`); the store drops them too (`withoutCosts`, `lineWithoutCosts`, and a sale's on-hand figures), for a server from before that change and for what an earlier session kept on the phone. Nothing is worked out from
what is left. The form's live preview uses the shared web editor functions (`previewLineCost`, `editorItemCosts`) and says it is a preview; a category's actual is `categoryActualFoodCostPct`. The engineering matrix is drawn from margins, so it is
offered only to `inventory:cost` holders; so are an item's waste (`/waste-impact`, which sends no dollars to anyone else and is not asked for), its plate P&L (`/items/:id/pandl-cost`, one serving at the
location's weighted average cost, against one serving's share of the price) and its yield variance (`/items/:id/yield-variance`). Without the permission they are simply not there. A person who may not see
costs can still change a recipe: the new version of a line is sent without a cost and before the old one is removed, so the server carries the unseen cost over (the same unit, for a typed name).

**Offline.** The list, targets, items sold as they are and the lines of items already opened are kept on the phone (`menu.<user>`, `menu.lines.<user>.<item>`) and read with no signal, with their time. Nothing is
queued: every write waits for the server, and says when it needs a connection.

- **A sale is retry-safe.** Each sale carries its own `idempotencyKey`, saved on the phone (`menu.sale.<user>`) before it is sent. When no answer comes back the sale stays "not confirmed", over a restart too, and
  Send it again repeats the same item, quantity, location and key: the server records a key once and answers `alreadyExists`. A refused first try was not recorded, so its key is dropped; a refused repeat says nothing
  about the try before it, so the key stays until an answer or the person settles it. No second sale starts meanwhile.
- **Saving an item is several requests without keys** (the item, then its lines; no route changes a line). `SaveSession` (`menuEditor.ts`) makes Save again safe: it reads the menu before a create and finds the item a
  lost reply left behind (same creator, same fields, not there before), sends only fields that changed, adds only lines that are not on the server yet, adds a changed line's new version before removing the old one,
  and removes only a line it started from or one of its own earlier tries that the form no longer wants (a colleague's new line stays).
- **The dashboard** is worked out on the phone from the menu the server classified, with the server's own `summariseMenuAnalysis` (a cost stored as none counts 0, as there), so it reads offline from the kept menu.
  The waste is kept with the menu; the plate cost and yield variance are read on each visit to the item and never kept.
- **A sales CSV** is picked in the system's document picker (`expo-file-system`'s `File.pickFileAsync`, already in the app), read into memory (`pickCsv.ts`: a `.csv` of at most 5 MB, the server's limit) and sent as the
  web sends it; nothing of it is kept. iOS hands over a copy in the app's temporary folder, deleted once read; on Android it is the person's own file (a `content://` link), never touched. Record a sale's import
  (`/sales/import/preview`, then `/commit`, `menu:read`) records each row as a sale at the server's selected location, the phone's location; each row's key is its content and location, so sending again after a lost answer records
  none twice. The dashboard's (`/import-sales`, `menu:manage`) sets each item's units sold and does not touch stock.
- A void of a sale already voided, and a delete of an item already gone, count as done. A delete refused because the item has sales or prep history (409 `CONFLICT`) shows the server's words.

Differences from the web (`components/menu`, `components/menu-intelligence/RecordSaleModal.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Add Menu Item and Save target shown to everyone with `menu:read` (a 403 without `menu:manage`) | Hidden without `menu:manage` | The server's gate. |
| Nine-column table, sortable by any column | One row per item, A to Z; search, category and class filters | |
| Recalculate and Get Recommendations shown to everyone (a 403 without `menu:manage`) | Hidden without `menu:manage` | The server's gate. |
| The matrix and the dashboard without `inventory:cost` say costs are hidden (`CostsHiddenNote.tsx`) | The matrix is not offered; the dashboard shows its other figures | |
| The dashboard's summary comes from the server | Worked out on the phone with the server's own function | So it reads offline. |
| The matrix's dots show a name on hover | A tap picks a dot and shows its figures; the same items are listed by class under the chart | A dot is too small to aim at on a phone. |
| Generate Replacement Recipe opens the Recipe Lab empty (the request it sends is not read there) | Opens it with the request filled in | |
| Waste shows as a column of the table | A line on the item's row and a figure on its page | |
| Plate P&L and yield variance | On the item's page | The routes have no web page. |
| A sales CSV row that fails says "row 2" counting from 0 | Counts from 1 | |
| The item's panel opens only from the matrix | A row opens the item | |
| A line reads "@ $14/g" when the cost is per kg (the cost is per kitchen unit, the label is the line's unit) | "$14.00 per kg" | The web label is wrong when the line's unit is not the kitchen unit. |
| A typed ingredient with no cost shows $0.00 in the form | "No cost yet" (it still adds nothing to the preview) | |
| Deleting an item asks nothing | Asks first | |
| An edit sends every field, units sold among them, so a sale recorded while the form is open is taken out of the count again | Sends only what changed | |
| An edit by someone who sees costs removes every line and adds them all again; a failure in between loses lines, a prep sub-recipe line becomes a plain one, and the costs of untouched lines are worked out anew | Untouched lines are left alone; a changed line is added before the old one goes | A prep line that is itself changed still becomes a plain one: the route does not send or take its prep link. |
| Units Sold is on the add form but not sent | On the change form only | The create route does not take it. |
| A line with a name and no quantity is dropped without a word | "Enter how much" | |
| Category up to 100 characters on add, 50 on edit (server) | 50 on both | So an item can always be changed. |
| Recipe import: "2 cups" becomes 2 ml, "8 oz" 8 g, "1 lb" 1 kg, "1/2" becomes 1, "to taste" becomes 0 | Cups stay cups, oz and lb become their grams, fractions are read, no number is left for the person to fill | The web changes what the amounts mean. |
| A note says why costs are missing (`CostsHiddenNote.tsx`) | The figures are simply not there | |
| Recipe import is grouped by lab, with each owner's name | One list, searched by name or lab | |
| Refresh cost sits in the edit form | On the item's page, for `inventory:cost` holders | |
| "+ Add to Catalog", keyboard shortcuts, the line's cost breakdown text | Not on the phone | |
| A retried sale gets a new key (`manual-<id>-<time>`), so a lost reply and a second press record it twice | The same key until it is settled | |
| Void asks nothing | Asks first | |
| A sale's time is the server's clock; the list shows the day | The same; the list shows the day and time | A sale sent again later is recorded at the time it arrives. |

The six costing differences between the web editor and the server (`menuCosting.test.ts`) are kept as they are. The phone meets five of them: a half-cent line (1), a zero yield (2, the form asks for 1 to 200, as the web's does),
units with no path between them (3, the preview says so and the server refuses the line), and servings per sale below 1 (6, the form asks for at least 1) in the form; the class shown is the server's, over every item (4).
The plate P&L cost (5) is shown per serving, as the server works it out.

## Your Brain (`src/brain`, `app/(app)/(brain)`)

The Brain tab is the web's Your Brain page (`YourBrainPage.tsx`), shown to `brain:read` holders, as on the web. It lists what CulinAIre remembers, private to
the person or shared with their kitchen, by source, searched on the server once typing pauses, twenty at a time. A memory opens to its text; Remove asks first and
takes it off the web too. It is offered only when the server says this row is the person's to manage (`canManage`) and they hold `brain:manage`, the key the delete route asks for.
A removal needs a signal (it is not queued): a failure keeps the row and says so. The first page of each tier is kept on the phone (`brain.<userId>.<scope>`) for a start with no signal;
a search or a source is never kept, a removed memory leaves the kept copy, and a refusal (the permission was taken away) clears it. The "Grounded in your Brain" chip is Ask's and the Recipe Lab's (above).

Differences from the web, found while comparing:

| Web | Phone | Why |
|---|---|---|
| Pin, correct the text, share with the kitchen and un-share on each row | Not on the phone (pinned rows are marked and come first, shared ones are in their tab) | Follow-up: this slice reads, removes and opts in. Sharing is one tap and un-sharing needs an organisation admin, so it wants its own confirmation. |
| Remove deletes at once, with no question | Asks first; for a shared memory it says the whole kitchen loses it | It cannot be undone. |
| Remove shows on `canManage` alone (a 403 without `brain:manage`) | Needs `brain:manage` too | The server's gate. |
| A failed removal always says "Couldn't remove that" | A memory already removed elsewhere (404) says so and the list is read again | |
| The first 100 memories, no more | Twenty at a time, Load more to the end | Each row carries its whole text. |
| Tabs "Private to you" and "Shared with your kitchen", hidden with no kitchen | "Private to you" and "Shared"; always shown | Both labels do not fit a phone; a signed-in phone always has a location. |
| A "shared" chip on each shared row | No chip: the Shared tab says it, and the row names who shared it | |
| Nudges: when the setting cannot be read the switch shows off; a failed save only slips back | No switch until the choice is known, and it says why; a failed save says so | Off may be wrong. |
| Not gated by the admin's Brain switch (an empty or old list when it is off) | The same | The routes check permissions only. |

## The Bench (`src/bench`, `app/(app)/(bench)`)

The Bench tab is the web's The Bench page (`BenchPage.tsx`), for everyone signed in: Everyone, each kitchen's own channel, and direct messages. Lists, history, pins and search are REST
(`benchApi.ts`); posts, edits, deletes, reactions, typing and presence go over the server's Socket.IO channel with the sign-in's access token (`benchLive.ts`, `nativeLive.ts`; `socket.io-client`, the version the web uses, JavaScript only).

**The tab is hidden in production builds by `EXPO_PUBLIC_BENCH`**: it shows only when that is `on` (`eas.json`: `on` for the development and preview profiles, `off` for production; a build without the variable hides it, as does every list the tab bar and More are built from). People can now report a message or a person and block a person, and moderators have a queue (below); the tab stays off in production until the owner decides, and a store build still needs what is listed under "Still needed for a store build".

Nothing of the Bench is kept on the phone (messages are private: memory only) and nothing is ever queued: a post either goes out now, or says "Not sent" with Try again and Discard, or is refused by the word filter and comes back to the composer.

- **Connected** only while the tab is in view and the app is in front. Background disconnects; coming back connects and reads what was missed. `inactive` (the app switcher, the lock's prompt) is left alone. A token the server refuses is renewed by one ordinary request, then it connects again.
- **The open room is kept right by reading its latest page again** (`benchStore.ts`), since the server acknowledges neither a join nor a post: after every connect, a moment later once more, and ten seconds after a post that has not come back.
  What arrives while a page is on its way is laid over it; what is inside the page's window and not in it was deleted; a gap longer than a page starts again from the latest page.
  A join is sent twice, 1.5 s apart, since neither is acknowledged (a server from before 2026-11-26 dropped a join sent as the connection opened). Order is the server's, never that of arrival.
- **A post** carries an id made on the phone (`messageId`), which the server stores it under. It is "Sending…" until the message with that id is seen. A list read after ten seconds without it makes it "Not sent"; with no connection it stays undecided.
  Try again looks on the server first. Every emit is volatile: the socket library otherwise keeps what it could not send and posts it at the next connect, after the person gave up on it.
  Try again sends the same id, so a post that reached the server after all is not posted twice: the server answers with the one it has.
- **Who sees and reaches whom** (the owner's rules, enforced by the server): who is online in Everyone is only the people who share a kitchen with the viewer (someone in no kitchen sees only themselves); a direct message goes only to someone who shares a kitchen with the sender, or with whom there is already a conversation (a thread with a message in it), which keeps working after they stop sharing one; pinning in Everyone is for administrators, in a kitchen's channel for its members.
  The phone shows presence in a kitchen's own channel only, offers a direct message only to someone met in a kitchen's channel (who is in it, who wrote in it) or in a thread there already is, and shows Pin and Unpin only where the server allows them. A refusal says why in plain words (`DM_NOT_ALLOWED`; a pin refused in Everyone). The server scopes each room; the phone filters nothing.
- **Report and block.** A message of someone else's (tap it), a person in a kitchen's "on the pass" list, and the other person of a direct message (its header) each offer Report and Block.
  Report takes a reason from a fixed list (`BENCH_REPORT_REASONS` in `@culinaire/shared`) and an optional note (500 characters); the server keeps the message's words as they were, takes 20 reports a day from one person (`RATE_LIMITED`) and never shows the reported person who reported them.
  Block asks first; the server then keeps that person's messages, reactions, typing and presence from this person, in history and live, and refuses a direct message between the two either way with `DM_NOT_ALLOWED` (the same refusal whoever blocked). The phone takes the person's messages, thread and presence off the screen at once; the blocked person is not told.
  Blocked people (`bench-blocked`, from the Bench list) lists them with Unblock, which reads the lists and the open room again.
- **A word filter.** The server refuses a post, an edit and a channel banner that contains a term from the owner's list (`bench.blocked_terms`, one term per line; the check is `@culinaire/shared`'s `benchFilter`) with `POST_NOT_ALLOWED`, before it is stored or shown to anyone. The phone puts a refused post back in the composer, ahead of anything written since, and says "This message can't be posted." (`BENCH_POST_REFUSED`); it is never shown as sent. The `bench:error` event carries the post's `messageId`, which is how the phone finds it.
- **Reports to review** (`bench-reports`, from the Bench list, for holders of `bench:moderate`; an Administrator holds every permission): the open reports with the reported words, where and by whom; Hide message (kept on record, gone for everyone, every open report about it closed) after asking, or Dismiss. Resolving with a note and the closed reports are on the web.
- **Pictures**: only the site's own uploads and Cloudinary are loaded (`whole` in `benchApi.ts`), as the web's content policy allows; a person with any other address shows their initial.

Differences from the web, found while comparing:

| Web | Phone | Why |
|---|---|---|
| A guest sees the page (an empty list and a sign-in prompt) | Signed-in people only | The server has no guest access. |
| The first kitchen only | Every kitchen the person belongs to | The server lists them all. |
| Who is online is shown in Everyone too (the people who share a kitchen with the viewer) | A kitchen's own room only | The phone asks for the list again every 30 s while the room is open. |
| Any name offers a direct message, in Everyone too; the server refuses one to someone outside one's kitchens and says why | Offered only for people of one's kitchens or an existing thread | Rules above. |
| @ suggests everyone online | @ suggests who is in the kitchen's room and who wrote what is on screen; one's own @name is in copper | The name is plain text on both: nothing stores a mention, so there is no unread count and no push. |
| Reconnects at most ten times; a post made offline is dropped silently | Reconnects until left; says Not sent | |
| No pins and no search on the web (the server has both) | Pinned and Search in each channel. Pin and Unpin in a kitchen's channel for its members, in Everyone for administrators | Rules above. |
| Search | The newest five, no jump to the message | Follow-up. |
| Reactions can be added in direct messages but never show (the list does not return them) | No reactions in direct messages | |
| Direct messages: no typing sign, a toast when one arrives on another tab | No typing sign; "New" on the thread, kept until it is opened | In memory only: the server keeps no unread state. |
| Edit and delete buttons on hover; Delete does not ask | Tap a message for what can be done with it; Delete asks first | |
| A shared recipe opens its public page | Named, does not open | Follow-up; no screen on either can share one. |
| The banner texts come from the site settings | The channel's own banner, or the web's default words | The site settings are not read by the phone. |
| Attachments | None | Same. |
| Moderators: open and closed reports; hide, dismiss, or resolve with a note | Open reports only; hide or dismiss | A small queue for a moderator away from a desk. |

**Still needed for a store build** (the tab stays off in production until the owner decides):

- The owner adds the words to the filter: App Store 1.2 also asks for "a method for filtering objectionable material from being posted". The filter is built (see "A word filter" above) but the list, `bench.blocked_terms` in `site_setting`, is empty until the owner fills it, and while it is empty nothing is refused.
- The owner adds to the Privacy Policy and Terms of Service (Settings > Pages, the web and the mobile copy of each) that reported Bench messages (the message, its sender and time) are read by platform moderators and administrators, and nothing else from the conversation.
- Review notes for the reviewers: done in `mobile/RELEASE.md` ("The reviewer demo account"): two test accounts in one kitchen, neither holding `bench:moderate` (a moderator account on request), and where Report, Block and Blocked people are.
- Migration 0009 applied to production before the server that reads it (see the CHANGELOG), and the one-time store build with `EXPO_PUBLIC_BENCH=on`.

With the Bench on, it is open to everyone, so a person with one module of their own has more than five tabs: their first four stay where they were, and the Bench and Account are under More. With it off, every tab bar is as it was before the Bench.

## Receive (`src/receiving`, `app/(app)/(receive)`)

The Receive tab is shown to `purchasing:receive` holders. It is the web's receiving (`components/purchasing/ReceiveQueue.tsx`, `ReceivingChecklist.tsx`) and uses the same routes.
**Online-only**: nothing is written to the outbox. Every tap waits for the server and the screen shows what the server saved; a refused change stays on its line with the server's words (the web swallowed a failed line save and confirmed anyway).
"See the order" opens the delivery's order in the Orders tab, for people who have it.
The queue is the SENT and RECEIVING purchase orders at the current location, soonest expected first (the server filters and sorts), read again whenever the screen comes back into view and on pull-to-refresh.
A row says "In progress" for a delivery you have open and names a colleague who has it open. The expected day is the order's UTC calendar day (the server stores the day typed on the web as UTC midnight) compared with the phone's own today.
Opening a delivery starts its session, or resumes the open one (a banner names whoever started it on another phone; both phones change the same delivery). Every line starts as received in full, so a perfect delivery is: open, Confirm.
A line offers All good, Short (less than ordered, typed on the count keypad), Wrong price, Reject (a reason and an optional note) and Expiry and lot (the expiry typed DD/MM/YYYY on the number pad with the day in words under it, and the supplier's lot; sent with no status, so the line's status and issue stay as they are). The docket number is typed above the buttons and goes with Confirm. The rules are the server's own (`@culinaire/shared` `receivingExtras`). The server keeps one status per line, so the row shows the quantity and the price it holds whatever the status. Substituted lines are shown, not made on the phone.
While a keypad or reject panel is open only that line shows and Confirm is hidden. Confirm also waits until no line is saving. A short delivery closes the order as partial; the balance goes on a new purchase order.
"Back to deliveries" leaves the delivery open; "Cancel receiving" asks first, discards it (nothing reaches stock) and puts the order back in the queue.
A delivery another phone already confirmed (`ALREADY_CONFIRMED`) or cancelled (`INVALID_STATE`) says so and offers the queue. A unit with no path to the kitchen unit (`UNIT_NOT_CONVERTIBLE`) names the item and leaves the delivery open: reject that line to go on.

## Orders (`src/orders`, `app/(app)/(orders)`)

The Orders tab is the web's Purchasing page: the orders list, one order, a new order (and changing a draft), the approvals queue, credit notes, reorder suggestions and suppliers. It is shown to anyone who holds
`purchasing:draft`, `purchasing:submit`, `purchasing:approve` or `purchasing:credit`; someone with `purchasing:receive` alone has Receive, the only orders the server lists for them.
Inside it every button follows the key its route asks for (`orderRights`, `orderActions` in `orderView.ts`): New order, Change and Cancel `inventory:manage`, Submit and Email
`purchasing:submit`, Approve and Reject `purchasing:approve`, Reorder and guides `purchasing:draft`, Receive `purchasing:receive`, credit notes `purchasing:credit`, Share as PDF `purchasing:submit`, Reorder suggestions `inventory:manage`, Suppliers `inventory:count`, Add supplier `inventory:manage` with `inventory:count`.

**Online for every write.** Nothing here goes to the outbox: a write waits for the server, says it needs a connection when there is none, and the order is read again after it. A write whose
reply was lost counts as done only when the order shows it (`useOrder`). Lists are kept on the phone (`cachedList`: first page per filter, person and location), so they open with no signal with a banner
saying from when; an order opened with no signal shows what its list row knows, without items or buttons. A refusal (a permission taken away) clears the kept copy.

**The order being written** (`draft.ts`, `draftStore.ts`) is kept on the phone as it is typed, so leaving or closing the app loses nothing and the list offers "Continue your order"; it is not on the
server until it is saved. Saving carries an id made on the phone (`poId`): the same save again answers the first order, and if the order was changed after a save that did land, the server's 409 `CONFLICT`
turns the save into an edit of it. Save and submit that only failed to submit opens the saved draft and says so. Changing a saved draft uses the same form, at the order's own location, and is not kept on the phone.

**Costs.** A price, total, stock or par the server leaves out is not shown, never zero (`figure` in `packages/shared/src/schemas/purchasing.ts`). The form adds up only the prices on it and says how many items have none.

**Stock and par on an existing order.** The order screen shows them under each line, as "In stock 4 kg, par 25 kg" (mock-only sample quantities). They are the store room stock and the par of the order's own location, which may not be the one chosen on the phone, in the kitchen unit. The phone reads them after each read of the order (`GET /api/inventory/locations/:locId/ingredients`). A line shows neither figure:

- until that read answers, or if it fails, or if the latest read of the order failed (no signal, for one);
- for someone without `inventory:count`, which the route needs;
- for an item not in use at that location;
- for a line ordered in a unit that is neither the item's kitchen unit nor its package unit.

One figure the server leaves out is left out on its own, and a zero is shown. Without `inventory:cost` the server leaves out the stock quantity, so the line shows the par alone ("Par 25 kg", a mock-only sample quantity). The organisation par is not used here, so an item with no par at the location shows none. The order form does fall back to it.

**Approvals.** Where the server says `canApprove: false` (an order the approver raised or changed while someone else can approve it) the reason is shown instead of Approve; Reject stays. Whether an order needs
approval at all (the spending limit, an unpriced line) is the server's answer to Submit. Approve and Reject ask the app lock first (below): someone who unlocked more than two minutes ago is asked again, and a prompt that does not go through sends nothing.

**Credit notes** are raised from a discrepancy of a confirmed delivery, one per discrepancy, for no more than the server says it is worth; the form's id makes a repeat safe. One with no price is listed and explained, not opened.

**Reorder suggestions** are the server's list of items at or below par at this location, by preferred supplier (`GET /auto-po-suggestions`): on hand, par, what to order (whole packages where the item is bought in them) and its cost where sent. Each supplier with a known number has Call. Nothing is ordered from it, as on the web.

**Suppliers** lists the organisation's active suppliers with their contact and terms; a number opens the dialler (`tel:` with only the digits, `+` and pauses; a phone that cannot call says so and gives the number). Both lists are kept on the phone (`cachedList`), so a supplier can be called with no signal. **Add supplier** takes a name and optional contact name, phone and email (`POST /suppliers`, online only, blank fields left out). A name already taken says so and refreshes the list.

**Share as PDF** (`orderPdf.ts`) downloads the server's PDF of the order, writes it to the app's cache (`purchase-orders/<order number>.pdf`) and opens the system share sheet (`expo-sharing`) on it. On iOS the file is deleted when the sheet closes. Android answers when its chooser closes, before the app picked (mail, Drive) has read the file, so there it is deleted before the next share and at every start (`app/_layout.tsx`). One PDF at most is ever left.

**Links.** A sent order opens its delivery; a delivery (while receiving and once done) opens its order; a received order lists what can be claimed from it. An order opened from outside its tab (`from=link`) goes back to the list,
because the tab may hold nothing else.

Differences from the web (`PurchaseOrderList.tsx`, `PurchaseOrderForm.tsx`, `ApprovalQueue.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| A draft cannot be changed (a rejected order is told to "amend and resubmit", but only Cancel is offered) | Change order | The server route is new (PR 229). **The web still needs it.** |
| New PO is shown to everyone on the page; a person without `inventory:manage` gets a 403 on save | Only to holders | The phone offers what the server allows. |
| Submit, Cancel, Receive, Send to supplier and Reorder are shown whatever the person holds | Only to holders | Same. |
| Orders are the newest 50, filtered on the phone's side of the wire; an older pending or sent one is not found | The server filters by status, with Show more | An old pending order must not vanish from the approvals queue. |
| Received lists fully received orders only; part-received ones are found only under All | Received lists both | |
| Approve and Reject are on the approvals row | On the order, under its items; the row opens it | Approving money from a list row is one stray tap; the items are read first. |
| Approve and Reject show the raw server sentence in an alert | On the screen, under the order; an order someone else already decided is read again and shown as it stands | |
| "Another approver must approve your order" | "You raised or changed this order, so another approver must approve it." | Since PR 229 an editor waits for another approver too. **The web sentence is now incomplete.** |
| Save & Submit that fails to submit stays on the form: a second tap makes a second draft | Opens the saved draft and says it was not submitted | Web bug, flagged. |
| A lost reply on save: a second tap makes a second order (no `poId`) | Safe to repeat | **The web does not send `poId` yet.** |
| The form is lost when the page is left | Kept on the phone | |
| A supplier with no linked items leaves nothing to search | Every item is offered | |
| Picking a guide replaces the items without asking | Asks first when there are items | |
| Stock and Par columns beside each line of an existing order, with the organisation par where the location has none | One line under each item, with the location's own par only (**Stock and par on an existing order**, above) | The missing organisation par is a gap. |
| Expected delivery is a date picker | A week of days to tap, then Later days | No date picker on the phone, no new dependency. |
| PDF download | Share as PDF, through the system share sheet | A phone shares a file rather than downloading it. |
| Suggestions: a table, offered to everyone on the page (the route refuses all but `inventory:manage`) | Cards by supplier, only to `inventory:manage`, with Call where the number is known | |
| Suppliers: a table with add, change and delete | Add (name and contact only) and Call | Change, delete and terms are done on the web. |
| Each line's order, unit, cost and line total always shown in a row | The same on a tablet; on a phone a row to tap open | A phone has no width for four fields. |
| Guides editor, Spend thresholds tabs | Not on the phone | Guides can be used, not edited. |
| Reorder (the server's `clonePO`) writes par less stock in each line's own unit, rounded up to whole units. A line whose unit cannot be converted keeps its last quantity, and the alert says which to check (`reorderCheckLine`) | The same server answer, opened as a draft to check and change before it is submitted; the check line is shown with the notice | Same behaviour. The bug that wrote 62.5 kg below par of an item bought in 12.5 kg bags as 62.5 bags is fixed on the server. |
| Emailing is offered only in the list's row, where the ordering method is known | The same; an order opened from a notification offers it and the server answers for a supplier that does not take email | The detail route does not send the ordering method. |
| Credit notes have no page | To claim and Raised | The routes had no screen anywhere. `GET /credit-notes` sends no item, supplier or order name, so Raised shows the reference, amount, date and notes. |

## App lock (`src/lock`)

On for anyone who holds `purchasing:approve`, any roster permission, their own shifts included (`roster:read-own`, `roster:read-all`, `roster:manage`, `roster:publish`, `roster:manage-award-rules`), or any compliance
permission, their own documents included (`compliance:read-own`, `compliance:read-all`, `compliance:verify`, `compliance:manage-rules`), and for Administrators (owner, Q6); read from the permissions the server already sends (`LOCK_PERMISSIONS`). It cannot be switched off.
Nobody else sees a lock or a setting. `LockProvider` is around every screen (`app/_layout.tsx`), so the location choice and first run are behind it too, with no signal as well.

- **Locked** at a cold start, at a sign-in, and when the app was in the background for more than 60 seconds (`GRACE_MS`). Elapsed time is read from the phone's clock and from the app's own running time, whichever is longer; a clock that went backwards locks.
- **The lock screen** says nothing of the kitchen: Unlock and Sign out. The screens stay mounted under it (what was typed is there after an unlock), behind an opaque page and hidden from screen readers; Back does nothing.
  While the app is not in front a blank page covers it, so the way back shows nothing, nor the app switcher on iPhone and iPad. Android takes its app switcher picture before the page is drawn, so there the app asks for no picture at all
  (`hideFromRecents` in `app.config.ts`, Android 13 and later, for everyone; ordinary screenshots still work). On Android 12 and earlier the app switcher can still show the last screen.
- **Unlock** is the system's own prompt: Face ID, Touch ID or Android biometrics, with the device passcode as the fallback (`nativeAuth.ts`, `expo-local-authentication`). A cancelled prompt, five failed tries or a lockout leave it locked; nothing but Sign out signs out.
- **No passcode and no biometrics on the device:** the screen says to set one up or sign out. The app does not open for that person until then.
- **Guarded actions** call `confirm(reason)` right before the request: Approve, Reject and Raise credit note today, and any later approval (a compliance document verified or rejected, a roster published) should. Asked again when the last unlock is more than two minutes old (`RECENT_MS`);
  a prompt that does not go through sends nothing and locks the app. A person without the lock (someone who may only raise credit notes) is asked nothing.
- It is in front of the session, not part of it: the server still checks every call. A tapped push or a link opens its screen under the lock.
- **Native questions** (`Alert`) sit above any screen of ours and cannot be closed from JavaScript: one left open when the app locks stays readable, but its buttons do nothing until the app is unlocked (`alerts.ts`).
- **Device walks** run with the lock off (`EXPO_PUBLIC_APP_LOCK=off`, read only in development builds: `__DEV__` is false in a release). `device/appLock.device.test.ts` is the lock's own walk, on the tablet emulator.

Compared with the web: the web has no app lock and asks nothing before Approve or Reject; the lock exists because a phone is picked up and lost. No other difference.

## Roster, the staff side (`src/roster`, `app/(app)/(roster)`)

Roster is always listed under More (`underMore` in `src/shell/tabs.ts`: the bar stays as it is) and is shown to `roster:read-own` holders, the key the server asks for on
every route it uses. It is the web's My Shifts and My Availability (`/roster`). Building, publishing and approving a roster stay on the web. A shift notification opens the shift, or My shifts.

**Times are the venue's.** A shift is an instant and is read on its own venue's clock (`ianaTimezone` on every row), days and Monday-to-Sunday weeks too; nothing uses the phone's zone
(`shiftView.ts`). A venue with no zone is read as the server reads it (`Australia/Melbourne`). An open swap carries its venue's zone and name, so its time shows for any venue. From a server that predates that it is
shown only at a venue the person works at or has a shift at; the rest are counted in one line that says to see them on the web.

**Drafts are never shown** (the owner has not decided on draft visibility): the server is asked for `excludeDrafts`, and a draft it still sends (one with a public-holiday question on it)
is left out. The list then says a question is waiting and to answer it on the web. A swap of a draft or cancelled shift is not shown either (`shiftStatus`).

**Read offline, changed online.** The last answer of My shifts (with the open swaps) and of My availability is kept on the phone, sealed (see "The sealed copy" below), and shown with no signal
under a banner saying how old it is ("Saved on this phone 2 h ago"); it is read again when the screen is opened or Try again is pressed with a signal. Nothing is queued: every answer, offer and availability change needs a connection.

- **My shifts**: this week, next week, then anything further on, so a shift three weeks out that needs an answer is not hidden. A shift's page has Confirm and Decline, the public-holiday question
  (apart from the shift's own answer) and Offer to swap. Every answer is **online**: it is given to the shift as it stands. After each write the shifts are read again, and one whose reply was lost, or
  that the server refuses as a repeat (its 409s carry no code), counts as done only when the fresh copy shows it.
- **Open swaps** (`workforce_enabled`): taking one is first come, first served. The server's codes (`SWAP_CLAIMED_BY_YOU`, `_BY_OTHER`, `SWAP_CANCELLED`, `SHIFT_ALREADY_ASSIGNED`,
  `ASSIGNMENT_BLOCKED_COMPLIANCE` with the document that is missing) each have a sentence; `SWAP_CLAIMED_BY_YOU` is success.
- **Availability** is changed online too (no queued copies, for the same reason). The server makes a repeat safe (one row per exact window, migration 0005): a repeated add answers with the row it has and a
  removal of one already gone is done; an edit that would make a twin is refused with the server's words. The form refuses an exact twin itself and keeps what was typed until it is saved. The first day starts as the venue's today.

A module that is off answers 404 to everyone: "The roster isn't in use here", and swaps simply do not show.

Differences from the web (`MyShiftsView.tsx`, `MyAvailabilityManager.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Times on the venue's clock, no line saying so | The venue's clock, with a line saying so | A cook reading the roster away from home saw the wrong hours. |
| Every shift ever, oldest first, drafts included | This week, next week and later; published only | Asked for in the wave. |
| A public-holiday question on a draft shift can be answered | Pointed to the web | Drafts are not shown on the phone yet: an owner call. |
| Confirm, Decline and Offer act at once | Decline, Offer and Take ask first | One stray tap on a phone; a decline cannot be undone. |
| Offer and Confirm also on shifts that are over | Not once the shift has started (offer) or ended (answer) | |
| Open swaps list past ones, on the venue's clock | Published, not started yet, on the venue's clock | |
| A 409 or a lost reply shows the server's sentence | Read again first; done if it was done | |
| A blocked claim shows "Cannot assign. Sam's RSA…" | "You can't take this shift until you add your RSA." | |
| No venue name on a shift | The venue | |
| Availability: add and remove | Add, change and remove | The server's `PUT` exists. |
| The first day defaults to the UTC date | The venue's today | Morning in Sydney is yesterday in UTC. |
| Remove acts at once; a failed remove is silent | Asks first; the row says why when it fails | |
| No time off, no requests to one person | The same | Neither the web nor the server has them. |
| No offline view | The last answer, sealed, with its age | |

## Documents, the staff side of compliance (`src/compliance`, `app/(app)/(documents)`)

Documents is always listed under More and is shown to `compliance:read-own` holders. It is the web's Profile > My Documents: the person's own certificates, what needs them first (not accepted,
expired, to renew), then what is with their manager, then the rest. Verifying, venue documents, the team dashboard and the rules stay on the web. A document notification opens the document;
one about a colleague's says so.

**There are no temperature logs, checklists or sign-off tasks on the web or the server**, so there are none here: a staff member's compliance work is their documents.

**Read offline, changed online.** The last list is kept on the phone, sealed (see "The sealed copy" below), and shown with no signal with its age; a certificate's photo never is. Nothing is queued. An upload
that cannot be sent says so in one sentence, keeps the form, and sends the same photo again on a tap. Sending is safe to repeat: every upload has its own file id, so after a lost reply the phone looks for that
file among the person's documents before it sends anything again (`documentStore.ts`).

**The photo.** Camera or photo library (the system picker), JPEG or PNG, compressed, at most 10 MB, checked before it is sent. The camera's permission is asked
the first time, after the form has said what it is for; a refusal offers Settings and the library. Before it leaves the phone everything the camera wrote into it (place, time, device) is taken out
(`packages/shared/src/utils/photoMetadata.ts`, shared with the web and the server; Android's picker copies it into the compressed photo), and one that cannot be cleaned is not sent. Anything after the picture's end (an HDR gain map, a motion-photo part) is dropped. Only the rotation (the EXIF Orientation tag) is written back, alone: Android's picker omits it and hands over upright pixels, but on an iPhone the photo library path keeps the rotation only in that tag (expo-image-picker `MediaHandler.swift`, PHPicker path), so an iPhone portrait photo would otherwise arrive sideways. Not checked on an iPhone or iPad (no Mac); if the picker already bakes the rotation into the pixels the tag is 1 or absent and nothing changes. The picker leaves copies in the app's cache: they are deleted as soon as the
photo is read, and again at the next start (`src/photos/photoFiles.ts`); from then on it is in memory, while the form is open. It is sent as bytes (`src/api/photo.ts`): Expo's fetch refuses React Native's `{ uri }` file parts. The profile picture goes the same way. The stored photo is read into memory when the person asks for it, never through the image cache; a PDF opens in the browser.

A refusal is read by its status. The upload and documents routes now send the server's error codes (see `CHANGELOG.md`); the phone does not read them yet.

Differences from the web (`MyDocumentsTab.tsx`, `MyDocumentsList.tsx`, `DocumentUploadForm.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| A tab of the profile page, for `compliance:read-own` holders | Under More, for the same people | A place of its own is easier to find than a tab of the profile. |
| One list, newest first | Needs you, With your manager, On record | |
| Status words of the server (Rejected, Requires Renewal); a verified document past its day still says Verified | Not accepted, Renew it, Expired | |
| Photo or PDF | Photo only; a PDF is added on the web | No file picker on the phone (a new native module). |
| A file over 10 MB is refused by the server | Refused before it is sent | |
| A failed upload: choose the file again | Send the photo again | |
| A lost reply on Send for review: sent again with the same client-made id, so no second record | Looked for first | |
| The preview loads when the row is opened | Show the photo (each view is logged on the server) | |
| Dates in the browser's date box | Typed on the number pad, day first, with the date in words under it | |
| A gold dot marks what was read off the photo | "Read from the photo. Check it." | |
| Edit, delete, nudge after 48 hours | The same rules | |
| No offline view | The last list, sealed, with its age; never the photo | |
| Which documents the person still has to add is not shown | The same | The required list needs `compliance:manage-rules`. |

### The sealed copy (`src/lock/lockedCache.ts`)

Roster and documents are the only screens whose saved copy is encrypted (owner, Q6: allowed once the app lock covers `roster:read-own` and `compliance:read-own`). One copy per store (`roster`, `availability`, `documents`), the last
successful answer only, in the kv table as AES-256-GCM (`expo-crypto`) under a random key kept in the Keychain or Keystore, where the tokens are (`nativeSeal.ts`). Each copy is sealed with its account, kitchen and name,
so it opens nowhere else.

- **Read** only when the server cannot be reached and nothing fresher is on screen, only by the person who passed the app lock (`unlockedUserId`), for the account and kitchen that saved it, while they hold the screen's permission.
  A screen opened under the lock (a tapped push) reads it once the lock is passed. Device walks run with the lock off and read it as if it were passed.
- **Not saved** when an answer arrives after the account or kitchen changed, or when the key cannot be kept (an iPhone with no passcode).
- **Emptied, key and all,** at sign-out (a session that ended included), when the account is deleted, when another account or another kitchen opens (not while the kitchen is being chosen: that can be cancelled), and when the unlock prompt says
  the phone has no screen lock any more. A copy is dropped when the server refuses it (403) or the module is off (404), and at sign-in or a change of the person's permissions when they no longer hold its key.
- On iOS the Keychain drops the key when the passcode is removed and keeps it out of backups. Android has no such option: a screen lock removed and set again without opening the app in between keeps the copy.
- The inbox keeps its own copy, not sealed: a notification's text can name a document and a date (`src/notifications/inboxStore.ts`).

## Inbox and push (`src/notifications`, `app/(app)/(inbox)`, `app/notification-settings.tsx`)

The **Inbox** tab is everyone's (an entry in `src/shell/tabs.ts` with no permission: the server's notification routes need only a sign-in), with the unread count on its button, or on More and the Inbox row of the More list when the Inbox is under More.
It lists the server's unread notifications (`GET /api/inventory/notifications?limit=50`, the count from `/count`), newest first, each with a heading and a sentence for its type
(`notificationView.ts`; every type in `NOTIFICATION_TYPES` has its own words, a type this build does not know reads "Notification"). The list is kept on the phone, so it opens with no signal.
It is read when the tab opens, when the app wakes, when a push arrives and every minute while the app is open. **Mark read** is the queued command `notification.read`
(a 404 counts as done), so it works offline and the row stays gone if a refresh lands before the server has it. **Open** shows only where the phone has the screen the notification is about
(an overdue delivery opens the Receive list; an approval, its answer or a discrepancy opens its order, for someone with the Orders tab; a push about a discrepancy names only the delivery and opens the orders list); a shift opens on the roster and the person's own document in Documents; a manager's notifications about someone else's shift or document stay in the inbox.

**Push** (`push.ts`, native side in `nativePush.ts`): off until the person taps **Turn on** (the card at the top of the inbox, or Notification settings); the app never asks at launch.
Turning it on asks the system, gets the Expo push token and registers it with `POST /api/notifications/register-device`, sending the refresh token so the server ties it to this sign-in.
It is registered again at every sign-in, app start and return to the foreground (tokens change, and the person may have changed the permission in the phone's settings), removed with `unregister-device` when turned off, and removed before sign-out (3 s at most; the server also drops it when the sign-in ends).
A refused permission shows **Open settings**. A tapped push opens the screen it is about (and marks it read) or the inbox; one that started the app waits for the session. A push that arrives with the app open shows as a banner and refreshes the inbox.
**Notification settings** lists the server's kinds with a switch each (`PUT /api/notifications/push-preferences`, `disabledTypes`) and sets quiet hours (24-hour times in the phone's own time zone; a push inside the window is skipped, not saved for later). Neither touches the inbox.

**Before push works on a phone** (owner, needs credentials): `eas init` (writes `extra.eas.projectId` into the app config), FCM credentials in the Expo project and `google-services.json` for Android, an APNs key for iOS,
then `EXPO_PUSH_ENABLED=true` in Settings > Integrations. Until then **Turn on** ends at "This version of the app can't receive pushes yet", and the inbox works as before. `expo-notifications` is a native module: rebuild the development build (`device/README.md`).

Differences from the web bell (`components/layout/NotificationBell.tsx`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| A bell in the header; the 20 newest unread | A tab with a badge; the 50 newest unread; the count from the server, so it can be more than the list | |
| Thirteen types have a label; the other six (Brain problems, document expiring, holiday shift asked or declined, swap picked up, document to review) show "Approval needed" | Every type has its own heading and sentence | The web fallback is wrong for them. |
| Text: `body`, `summary`, else the order number, reason and supplier | The same, plus the document and whose it is, the holiday shift's date, the Brain error count; a plain sentence when the payload has nothing | |
| A click marks it read and opens Purchasing for an order; any other type opens nothing | **Open** only where the phone has the screen; **Mark read** always | Managers' roster and compliance screens are later waves. |
| X dismisses | Not on the phone: Mark read takes it off the list the same way | The dismiss route stays on the web. |
| A failed read is silent | Queued; works with no signal; a refusal stays in the Account sync list | |
| No read history, no "mark all read" | The same | **The server keeps only unread rows**; history and mark-all need server routes. |
| No push, no settings page | Push and Notification settings | Phone only. |

## Profile and account (`app/(app)/account.tsx`, `app/profile.tsx`, `app/change-password.tsx`, `app/two-step.tsx`, `app/kitchen-profile.tsx`)

The Account tab is the hub: picture, name, email and location, then **My details**, **Kitchen profile**, **Password**, **Two-step verification** and **Notifications**, then the sync list, change location, Add Sign in with Apple (iPhone and iPad), sign out, the legal pages and Delete my account.
A change of name, picture or two-step setting reads the person again (`session.refreshUser`), so every screen shows it at once. The picture is picked with `expo-image-picker` (`src/profile/pickImage.ts`, a native module: rebuild the development build), cropped square on the phone and uploaded as multipart `file`.

Differences from the web profile (`pages/ProfilePage.tsx`, `components/profile`), found while comparing:

| Web | Phone | Why |
|---|---|---|
| Account Details: name, bio (300), address, five social links; Save, and an autosave when leaving the tab | The same fields; Save only | A phone screen has no tab switch to hang an autosave on. |
| An emptied field is sent as nothing, so it cannot be cleared (and clearing every address field leaves the old address) | Every field is sent, an emptied one as `""`, which clears it; the six address fields always go together (the server writes them as one) | |
| Picture: a file, then a crop window | Choose photo or Take photo, the system's square crop, compressed; HEIC is refused on the phone with a plain sentence | The server takes PNG, JPEG and WebP. |
| Change password shows the form to an account with no password; the server answers "Account uses OAuth login" | Says there is no password to change | |
| Change password does not send the refresh token in the body (the cookie does it) | Sends it, so this phone stays signed in while every other sign-in ends | |
| Two-step set-up: a QR and the key | The key with **Open in authenticator app** (an `otpauth:` link) and the QR for an authenticator on another device | Scanning a QR on the phone that shows it is not possible. The server does not send its `otpauth` URL, so the phone builds it with the server's issuer ("CulinAIre Kitchen") and the account's email. |
| A sign-in that is too old for a change (no-password account) shows the server's sentence | Says so and offers Sign out | |
| Kitchen profile: accordion sections; a non-admin sees only the skill level and Save sends the whole form | Flat sections; a non-admin sees the skill level and Save sends only the skill level | Never overwrites the organisation's answers from a cook's phone. |
| Skill levels, cuisines, dietary needs and equipment come from the admin-managed list; when it is empty the form shows no choices | The same lists; an empty skill-level list falls back to the six levels the server accepts, and an empty list is hidden | Otherwise nobody can set a skill level until an admin fills the list. |
| Organisation tab (members, keys, locations) | Not on the phone | Organisation admin is Wave 8. |
| My Documents | Under More: see "Documents, the staff side of compliance" | |
| Onboarding wizard | Not on the phone | Out of scope (the kitchen profile covers its answers). |

**No location yet** (`app/first-run.tsx`, the web's `NoLocationScreen`): never empty tabs. A person with no location gets the join screen: the organisation's key first if they are in no organisation, then the location's key.
It also says what to do without a key (an admin can add them from the organisation's settings on the web), who is signed in, and keeps sign out, the legal pages and Delete my account reachable (App Store 5.1.1(v)).
The web's "create your first location" link for an admin is a sentence here: making locations is organisation admin, Wave 8.

**Refusals are read by the server's code** (`ApiError.hasCode`): `INVALID_CREDENTIALS`, `WEAK_PASSWORD` and `PASSWORD_NOT_SET` on a password change; `FILE_TOO_LARGE`, `UNSUPPORTED_FILE_TYPE` and `UPLOAD_FAILED` on a picture; `INVALID_MFA_CODE`, `MFA_REQUIRED`, `RECENT_SIGN_IN_REQUIRED` and `MFA_ALREADY_ENABLED` on two-step; `VALIDATION` on the kitchen profile; `NOT_FOUND` on a notification read (done). The HTTP status and the server's sentence are the fallback for a server without codes (`passwordChangeMessage`, `avatarMessage`, `mfaMessage` in `src/api/account.ts`).

## Tests

`check:layout` renders the stock lookup in Chromium at large text sizes (build `packages/shared` first; `playwright install chromium` once). It fails on a first result needing over 80 px of scroll, first-result text that cannot be seen (only area and category may be cut short), a control under 44 px, or a list that moves. CI reports it on PRs that touch `mobile/`; it is not a required check.

`check:test` runs the logic tests (`src/**`) and the screen tests (`tests/*.test.tsx`); `check:e2e` runs the real client and queue against a server, signed in once as the E2E user for the whole run (`e2e/signIn.ts`: a code is accepted once)
(`e2e/phoneFlow`, `e2e/wasteQueue`, `e2e/prepQueue`, `e2e/stockQueue`, `e2e/chatRecipes`, `e2e/storeRoom`; `e2e/brain` (Your Brain, no queue); `e2e/bench` (two colleagues and an outsider over real sockets, no queue); `e2e/rosterDocuments` (a manager publishes shifts, a plain account answers, swaps, keeps availability and sends a certificate); `e2e/receiving` uses the client alone, receiving has no queue; `e2e/orders` uses the client, lists and order form, which have none either; `e2e/accountNotifications`
covers details, kitchen profile, password, two-step, the inbox read queue and push settings with a just-registered person; set `E2E_NOTIFICATION_ID` to a notification made for that person to check a real row, as the suite cannot make one through the API). See `device/README.md`.
