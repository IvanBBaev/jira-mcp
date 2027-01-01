# Corner cases

> Status: normative and implemented — this document and the code ship together;
> drift is a bug.

Enumerated behaviours the implementation must get right. Each becomes at least
one test. IDs (`CC-01`…`CC-430`) are **stable**: test names reference them, so
they are never renumbered — new cases append, dead cases are struck through
with a note, and gaps stay gaps.

## Search

- **CC-01** `nextPageToken` expired/invalid mid-loop → Jira returns **400**
  with message substring "next page token is invalid or expired" (NOT 410;
  disambiguate from JQL-syntax 400 by the substring) → restart from page one,
  single retry, loop guard; surface hint `pagination_restarted`.
  Caller-supplied expired token (not mid-loop) → fail fast with remediation,
  no silent restart.
- **CC-02** Search is eventually consistent → after create/update,
  `jira_search` results may lag. The server keeps a session registry of the
  numeric issue ids its APPLIED writes touched (last 50, insertion-ordered,
  `mcp/recent-writes.ts`) and passes them as `reconcileIssues` when the caller
  supplies none; caller-supplied ids always win. The `eventual_consistency`
  hint on an empty result right after a write stays caller-triggered (D27/D32).
- **CC-03** Empty `fields` from caller → inject default field set, never send
  none.
- **CC-04** `maxResults` > cap → clamp to 100, note in result.
- **CC-05** JQL syntax error → Jira 400 with `errorMessages` → verbatim
  passthrough + remediation "check quoting; strings with spaces need double
  quotes".

## ADF

- **CC-06** Unknown node types (new Atlassian nodes) → recurse children, never
  throw.
- **CC-07** `mention` without displayName attr → render accountId.
- **CC-08** Empty doc / null description → empty string, not "undefined".
- **CC-09** Deeply nested lists → flatten with indentation, depth cap (guard
  against pathological trees).
- **CC-10** Text → ADF: CRLF input normalized; single \n = hardBreak, blank
  line = new paragraph; leading/trailing blank paragraphs trimmed.

## HTTP / retry

- **CC-11** 429 on POST → retried (429 is retried for ALL methods),
  Retry-After honoured, capped at 60 s.
- **CC-12** 503 on an unsafe POST (a write) → NOT retried; `JiraError
  kind=ambiguous_write` with "verify before retrying" remediation. 503 on a
  `safe: true` POST (`/search/jql`, `/approximate-count`) → retried.
- **CC-13** Timeout after request sent: GET or `safe: true` → retried; unsafe
  write → ambiguous_write. PUT is NOT retried (GET-only idempotence — see
  JIRA-API.md).
- **CC-14** Retry-After absurdly high (e.g. 3600) → capped at 60 s and the
  retry proceeds after the capped wait (cap-and-retry, donor semantics); the
  real server value is logged.
- **CC-15** Non-JSON error body (HTML from proxy) → status-based error, body
  snippet (bounded, redacted) in detail. This snippet is the sole exception to
  the never-log list (OBSERVABILITY.md).

## Permissions / identity

- **CC-16** 404 on an existing issue → error text says "not found OR no
  permission".
- **CC-17** 401 → remediation mentions token expiry (Cloud tokens expire
  ≤ 1 year).
- **CC-18** 403 with `X-Failed-Login-Count` style responses → treated as auth,
  not generic.
- **CC-19** GDPR-masked email in user search → return accountId + displayName,
  note email hidden; never fail.

## Writes

- **CC-20** `plan` mode: write tool returns the exact method/path/body it
  WOULD send (redacted), plus a `plan` hint; nothing hits the network.
- **CC-21** Transition id stale (workflow changed between get_transitions and
  transition) → Jira 400 → remediation "re-fetch transitions".
- **CC-22** Assign with `unassign: true` AND `accountId` set → input
  validation error (strict schema, zod refinement).
- **CC-23** Worklog `started` without offset → formatter adds the offset of the
  authenticated user's Jira timezone (`/myself`, cached per process; host TZ as
  fallback — D16); `Z` suffix never sent. The offset source is injected, so the
  test pins it (e.g. `+05:30`) while the host runs UTC.
- **CC-24** Create with unknown custom field id → Jira 400
  `errors{customfield_x}` → field-level message passthrough + hint to call
  `jira_list_fields`.

## Envelope / truncation

- **CC-25** Result over budget → drop whole issues/comments from the tail, set
  `_truncation {dropped, of}`; JSON always parseable; `ok` and `hints` always
  survive.
- **CC-26** Single item alone over budget (huge description) → truncate that
  field with ellipsis marker, note in `_truncation`.

## Config

- **CC-27** `JIRA_SITE` given as full URL with path → path stripped, warning
  in report. On Cloud; under `JIRA_DEPLOYMENT=datacenter` the path is the
  context path and is kept (CC-257).
- **CC-28** Site host not `.atlassian.net` and not allowlisted → startup error
  naming `JIRA_ALLOWED_HOSTS`.
- **CC-29** `JIRA_TOOL_PACKAGES=reader` + `JIRA_PACKAGES_DENY=core` → core
  force-re-added (capabilities/doctor must always exist).
- **CC-30** http transport without `JIRA_HTTP_TOKEN` → refuse to start (fail
  closed).

## Appended after the 2026-08-07 panels

- **CC-31** `jira_update_issue` with `description` (text or raw ADF) replaces
  the whole rich-text field — tables/panels in the previous value are lost.
  The tool description states it; incremental label edits use
  `labelsAdd`/`labelsRemove` instead of `labels` (TOOLS.md).
- **CC-32** `apply: true` with a missing, stale or mismatched `plan_id` →
  `JiraError kind=write_gated`, nothing sent; remediation says re-plan.
- **CC-33** Journal write fails (disk full, path unwritable) after a successful
  write → tool still returns `ok: true` + hint `journal_unavailable` +
  `journal_write_failed` event. A journal failure never fails a tool.
- **CC-34** Agile root returns 403/404 (Agile API not enabled or not
  permitted) → `kind=unsupported` naming the Agile permission, not a generic
  `not_found` that reads like "board doesn't exist". Owner: `api/agile.ts`
  (`asAgileError`) — the only layer that can tell a root probe from an
  id-bearing route. Root probe (`/board` list): 403/404 → `unsupported`.
  Id-bearing route (`/board/{id}`, `/sprint/{id}`): the kind is KEPT (the id
  really may be wrong) and the remediation additionally names the
  licence/permission possibility. `core/http.ts` stays root-agnostic.
- **CC-35** A content-bearing read that is also truncated keeps both markers:
  the injection warning and `_untrusted: true` survive alongside `ok`/`hints`
  while items are dropped from the body. Rendering un-branded content through
  the taint renderer throws (donor semantics) — silent unwrapping is a bug,
  not a fallback.
- **CC-36** A sprint lifecycle call is refused because the state moved on
  (400: already active, already completed, a second active sprint on a board
  without parallel sprints) → the error KEEPS Jira's own words
  (`jiraMessages`, `detail`, `httpStatus`, `kind`, `cause`) and only the
  remediation is replaced, with a state-specific one that names
  `jira_list_sprints` and says whether a retry can ever succeed (for a closed
  sprint it cannot). Owner: `api/agile.ts` (`staleSprintState`). 400 ONLY —
  403/404 stay CC-34's business and 5xx propagates untouched. This is an
  error rewrite rather than a hint because the hint vocabulary is closed and
  no code means "the sprint moved on".
- **CC-37** A sprint state change succeeds but the echoed body cannot be read
  (proxy stripped it, upstream shape change) → the tool still returns
  `ok: true` with `{ sprintId, state, status }` and simply omits `sprint`.
  The write has already been applied, so reporting `unexpected_shape` here
  would tell the caller a started sprint was not started. The create path is
  the opposite by design: a created sprint whose `id` cannot be read IS
  `unexpected_shape`, because no caller can use the result.
- **CC-38** A saved filter read (`jira_list_filters`, `jira_get_filter`) must
  never surface `sharePermissions`, `editPermissions`, `subscriptions` or
  `sharedUsers` — Jira returns them unasked, and they are a roster of
  accountIds, groups and project roles. `api/filters.ts` maps to an allowlist
  of six fields by construction (build, never spread), so a new Jira field
  cannot leak by default; the test asserts both the exact key set and the
  absence of the forbidden substrings in the rendered result.
- **CC-39** `jira_update_comment` replaces the WHOLE comment body — Jira has no
  partial comment edit — so a model that "adds a line" by sending one sentence
  destroys the rest of the comment. Same hazard as CC-31, one level down: the
  tool description says so, the annotation is `destructiveHint: true`, and the
  request body carries `body` (+`visibility` when given) and nothing else.
- **CC-40** A saved filter's `jql` is tenant-user-authored text that the model
  is expected to execute. The filter tools are therefore content-bearing
  (`_untrusted: true` + `untrusted_content`) and never run the filter
  themselves: the JQL reaches the search endpoint only through a separate,
  deliberate `jira_search` call.
- **CC-41** `adfToMarkdown` must degrade OUTSIDE its subset exactly as
  `adfToText` does — tables, panels, media, task lists, cards, emoji, status,
  date, unknown containers and unknown leaves produce the identical string, and
  the `MAX_NODE_DEPTH` / `MAX_LIST_INDENT_DEPTH` caps and `DEPTH_LIMIT_MARKER`
  behave identically (CC-06/07/08/09 parity). A markdown renderer that is
  merely "richer" is not acceptable: two renderers that disagree about the same
  node are two behaviours a caller must learn. Neither converter ever throws —
  `null`, a cycle and a 200-deep tree all terminate.
- **CC-42** Text that LOOKS like markup must survive `adfToMarkdown` →
  `adfFromMarkdown` unchanged: `\`, `` ` ``, `*`, `[`, `]` are escaped inline,
  and a paragraph opening with `- `, `1. `, `# `, `>` or a fence has its leading
  marker escaped. Otherwise an issue description containing "1. do this"
  silently becomes an ordered list on the next write.
- **CC-43** `adfFromMarkdown` never emits a `mention` node it did not get from
  a caller-supplied resolution map (D100 — with no map, no mention, ever), and
  a markdown link whose scheme is not `http(s):` or `mailto:` renders as plain
  text with the href dropped. Mentions need an accountId lookup that a pure
  converter cannot do (D38), so the ids in the map come from the tool ring,
  never from this module; an unrestricted href would let Jira-authored content
  carry a `javascript:`/`data:` URL into whatever renders the markdown.
- **CC-44** The markdown round trip is lossless only up to a normal form and
  only over the subset. Enumerated losses, each a test: an empty paragraph
  disappears; `rule` returns as a `---` paragraph; a mention returns as literal
  text; tables/panels/media/task lists/cards return as their text rendering; an
  unsafe-scheme link keeps its text and loses its href; mark order and adjacent
  same-mark text runs are normalised (markdown cannot spell the difference —
  `**a****b**` is one bold run).
- **CC-45** `format` on a read tool is a RENDERING choice, never a shape change
  and never a second request: the same bytes go to Jira with and without it,
  the field set / paging facts / user projection are identical, `format` is
  never forwarded as a query parameter, and the D15 taint envelope
  (`_untrusted`, the `untrusted_content` hint, the `TAINT_BEGIN`/`TAINT_END`
  fence) is unchanged — markdown is Jira-authored text like any other and
  travels inside the fence. Omitting `format` is byte-identical to the
  pre-`format` output; `raw: true` + `format` is refused (CC-45 pairs with the
  §Read shaping rule).
- **CC-46** `format` on a write tool interprets the STRING form of a rich-text
  input only. `format: "markdown"` parses via `adfFromMarkdown` in the tool
  ring, so plan mode shows the exact ADF an apply would send (CC-20). A raw ADF
  document needs no interpreting, so `format` alongside one is refused — the
  write-side twin of CC-45's `raw` × `format`. `format` with `description:
  null` is allowed (null still clears the field, CC-31); `format` with no
  rich-text input at all is a no-op; omitting `format` is byte-identical to the
  v1 `adfFromText` behaviour.

## Appended with the D45 graduation (2026-08-13)

- **CC-47** `jira_list_watchers` on an issue whose watcher list the caller may
  not see → Jira answers **200** with `watchCount` present and the `watchers`
  array ABSENT. That must never be reported as "nobody is watching": the result
  carries `watchersVisible: false` and a plain-language `note` saying the list
  was withheld by the "View voters and watchers" permission. An empty list with
  `watchersVisible: true` is the genuinely-nobody case and carries no note.
- **CC-48** A `DELETE` in the `collab` package destroys nothing.
  `jira_remove_watcher` and `jira_remove_vote` are reversible links restored
  exactly by their `add` twin, so both are standard tier with
  `destructiveHint: false` (D50). The rule is about what a call can lose, not
  about its HTTP verb — and the counter-example is in the same wave:
  `jira_delete_comment` is a `DELETE` that belongs to the irreversible tier.
- **CC-49** `jira_update_component` / `jira_update_version` are PARTIAL updates
  — the exact opposite of `jira_update_issue` (CC-31) and `jira_update_comment`
  (CC-39). Omitting a field keeps its stored value; it does not clear it.
  Clearing a description is `description: ""`, explicitly. A call that names no
  field to change is refused locally with nothing sent (D22) rather than
  dispatched as `PUT {}`.
- **CC-50** The project reference is asymmetric: `jira_create_component` takes
  the project **KEY** in its body, `jira_create_version` takes the **numeric
  projectId**. Passing a key where an id is wanted is a 400 whose message does
  not explain itself. The asymmetry is Jira's; it is passed through and
  documented rather than hidden behind a lookup that would add a request and a
  permission surface to every create (D52).
- **CC-51** Component and version `description` is **plain text, not ADF**, and
  neither endpoint has a `format` field — D44's write-side `format` argument
  deliberately does NOT appear on the four `collab` writes. Sending an ADF
  document here stores its JSON as literal text that a human then reads in the
  project settings screen. Version dates are calendar dates (`YYYY-MM-DD`) with
  no time of day: a timestamp is rejected locally rather than truncated against
  a timezone nobody chose.
- **CC-52** `GET /project/{key}/role` returns a name → URL map with no
  membership in it and no id field; the id is the last segment of the URL. The
  client flattens it to `[{id, name}]` sorted by name — unsorted output would
  inherit JSON key order and change between two calls against the same project.
  This is also why the role list and the role drill-down are one tool: neither
  call is useful without the other (D55).
- **CC-53** `?redirect=false` is what this client sends, but a 3xx is still
  handled: exactly ONE hop, only for a binary GET, only to an `https` host that
  is not private/link-local, carrying NO `Authorization`, no XSRF header and no
  cookies. The hop runs inside the attempt (it holds the semaphore slot, races
  the attempt timeout, spends no retry) and emits its own `http_response` event;
  the signed media URL is a bearer credential and is never logged. A second
  redirect, a missing/unparseable `Location`, a non-https target or a blocked
  host is `kind=config`, `retryable: false`. A JSON GET is never redirected —
  for it a 3xx stays the refusal it always was.
- **CC-54** The 50 MiB cap is enforced DURING the transfer, not after it: the
  download reader is cancelled at the byte that crosses the line (nothing
  buffers the whole oversized body first), and the upload is measured — file
  `stat` in the tool ring, summed part sizes in the client — before any `Blob`
  exists. Both breaches are `kind=validation`, `retryable: false`, the same
  kind an HTTP 413 maps to.
- **CC-55** A Jira filename is untrusted tenant text and never reaches a path
  unsanitized: separators of both families, `..`, control characters, `NUL`,
  Windows-forbidden characters and trailing dots/spaces are stripped; the
  Windows device names (`CON`, `nul.txt`) get an `_` prefix; the name is
  truncated to 120 characters keeping a short extension; an empty result
  becomes `attachment`. `../../etc/passwd` therefore lands at
  `<JIRA_MEDIA_DIR>/passwd`, and the untouched original is still reported as
  `filename` inside the taint envelope.
- **CC-56** A download NEVER overwrites: the file is opened `wx`, a collision
  uniquifies (`report.pdf` → `report-1.pdf`, up to 100 attempts, then
  `validation`), and the result carries `renamed: true` whenever the name on
  disk differs from Jira's. Downloading the same attachment twice leaves two
  files — which is why the tool is annotated `idempotentHint: false` (D47).
- **CC-57** `jira_upload_attachment` REFUSES a `name` that is not a plain
  basename instead of sanitizing it (D48) — `../secret`, `/etc/passwd`,
  `sub/dir/f`, backslash variants: `kind=validation`, no file opened, no
  request sent. Sanitizing would upload a different file than the one asked
  for; accepting a path would make the tool a file-exfiltration primitive. The
  store re-resolves and re-checks the prefix as an independent second lock, and
  a non-regular file (directory, device) is refused too.
- **CC-58** Without `JIRA_MEDIA_DIR` the two byte-moving tools answer
  `kind=config` naming the setting, having made ZERO Jira calls, while
  `jira_list_attachments` keeps working — metadata needs no directory. A
  directory that does not exist, or is not writable, is diagnosed at call time
  (`config`), not at startup: an operator typo must not stop the server.
- **CC-59** An upload that fails ambiguously (timeout, transport error
  mid-flight) is reported as `ambiguous_write` and is never retried
  automatically; the remediation names `jira_list_attachments` as the way to
  find out whether the file landed. A download, being a GET, retries normally.
- **CC-60** An apply refused by the irreversible tier does NOT consume the
  caller's `plan_id`. The config check sits after the plan branch and before
  plan-store consumption, so `JIRA_ALLOW_IRREVERSIBLE` being off is a property
  of the server, not a mistake by the caller: the operator flips the variable,
  restarts, and the plan the model was shown is still the plan. Every other
  refusal (unknown / mismatched / missing plan_id) still consumes, as D14
  requires.
- **CC-61** A delete PLAN is always allowed, on every server, including one
  that will never permit the apply. The plan is how a model finds out what a
  delete would cost; refusing to plan would push it towards guessing. When the
  opt-in is off the `plan` hint states that apply is disabled and names the
  variable — the warning rides inside the existing `plan` hint because
  `HINT_CODES` is a closed vocabulary.
- **CC-62** The before-state is captured by the HANDLER, not by the gate: each
  delete tool reads its target through `ctx.jira` (a GET, so plan mode lets it
  through) and calls `noteBeforeState` before issuing the delete. In apply mode
  the slot is unregistered and the same call is a silent no-op — one code path,
  no plan branch in any tool. Two notes in one call: the first wins, so a
  handler cannot overwrite the snapshot its plan already promised.
- **CC-63** `deleteSubtasks` is visible only in the before-state.
  `PlannedRequest` is `{method, path, body?}` and a DELETE has no body, so
  without the flag inside the snapshot the plan for "delete PROJ-1" and for
  "delete PROJ-1 and its 14 subtasks" would render identically.
- **CC-64** A delete result is `_untrusted` even though it is a write. Writes
  normally echo what the caller sent; a before-state is tenant-authored text
  (summary, comment body, display names) read out of a live project. Free text
  in a snapshot is excerpted at 500 characters with an explicit truncation flag
  and subtask keys at 20 with a count — a plan is a summary, not an export.
- **CC-65** An apply echoes the same snapshot the plan showed, because Jira
  answers 204 with no body and the journal line carries only an `argsHash`. It
  is the same expression in both modes, not a second code path.
- **CC-66** A thin issue still yields a valid snapshot: Jira omits
  `status`/`issuetype` from a projection the caller has no permission for, and
  a `subtasks` array can carry rows without a `key`. The snapshot drops the
  keys it cannot fill rather than inventing empty strings, and non-object
  subtask rows are skipped **from the list — they still count toward
  `subtaskCount` (CC-87)**.

## Appended with the Wave-8 hardening (2026-08-14)

- **CC-67** `jira_get_issue` with `format: "markdown"` on a deeply nested
  document: rendering is a single shaping walk, so `format` selects the
  renderer without changing which values are visited or how deep the walk
  goes. Markdown and text hit `MAX_SHAPE_DEPTH` at the same node; below the
  cap the two renderings differ only inside the rich-text fields themselves.

## Appended with the Wave-9 adversarial pass (2026-08-15)

- **CC-68** A tool result or a planned body nested deeper than the redactor's
  cap used to come back with a subtree replaced by `[MAX_DEPTH]` — a
  `raw: true` ADF description lost its marks, and a planned comment lost the
  `attrs` of its links, so the operator approved a body whose URLs they were
  never shown. The cap is now 128 (`core/redact.ts`), justified as stack
  safety rather than as a log-field bound (D64).
- **CC-69** A symbolic link inside `JIRA_MEDIA_DIR` pointing at a regular file
  elsewhere on the host used to be uploadable: `stat` follows links, and the
  path check only constrains the name. `createNodeMediaStore.read` now
  `lstat`s first and refuses any link whose `realpath` leaves the (also
  `realpath`-ed) root; a dangling link stays `not_found`. Downloads were never
  affected — `open(…, 'wx')` refuses to write through an existing link (D65).
- **CC-70** Jira text containing the literal closing taint delimiter used to
  close the D15 block early, so everything after it read to the model as this
  server's own output. `mcp/result.ts` now escapes the delimiter code points
  inside the fenced JSON; the escape is parse-identical, so the text channel
  still parses to exactly `structuredContent` (D66).
- **CC-71** A Jira display name shorter than four characters is deliberately
  *not* used as a free-text needle by `scripts/record-fixture.mjs` — sweeping
  every "Bob" out of an ADF body would corrupt the fixture it is trying to
  preserve. The `displayName` field itself is still replaced; only the prose
  sweep declines, and the fixture PII lint cannot see it either, because that
  lint knows email shapes, accountIds, hostnames and credential keys, not first
  names. The recorder now emits a warning naming the case, so the residue is a
  reviewed decision rather than a silent one (D70, D71).

## Appended in Wave 10 (2026-08-16)

- **CC-72** The hint-code table in TOOLS.md and the `HINT_CODES` catalog in code
  drift apart: a code is added to one and not the other, or removed from one and
  left in the other. A test parses the table out of TOOLS.md and asserts set
  equality with `HINT_CODES` in both directions — an undocumented code and a
  documented-but-dead one both fail, and a parser that matched nothing fails
  first. It cannot assert the *authoring order* TOOLS.md describes (that stays
  [honor], D77); it asserts only that the two agree once the dust settles.

- **CC-73** A fixture corpus that is empty, or nearly so, makes its own PII lint
  pass unconditionally — the walk finds no files, reports no findings, and the
  build goes green while the guard has never once executed its detector. The
  suite asserts the corpus is non-empty before asserting it is clean, and runs
  the same exported detector over 17 adversarial documents and 11 legitimate
  placeholder forms built inside the test, with a meta-test that fails if a
  `PiiRule` has no sample. Verified by planting a fixture carrying a real-shaped
  site host, `Authorization` key, accountId and email: the lint failed with all
  four rules and exact JSON paths (D75).
- **CC-74** A `JIRA_MEDIA_DIR` that is not what the config claims fails as
  `config`, never as a Jira problem and never as a missing file: a path running
  *through* a regular file reports the directory as non-existent on write and
  `failed (ENOTDIR)` on read; a directory the server cannot write to (`0o555`)
  says `is not writable by this server`; a file it cannot read (`0o000`) is
  explicitly **not** `not_found` — and nothing is sent to Jira in that case. An
  errno the store has no advice for is still named verbatim, e.g.
  `failed (ENAMETOOLONG)`, and a create that fails leaves the directory empty.
  Every one of these carries a remediation naming `JIRA_MEDIA_DIR` (D45, D49,
  D76).
- **CC-75** The server announces itself even when its own `package.json` is
  missing, truncated, a JSON scalar, or carries an empty `name` / a numeric
  `version`: the identity read falls back to `FALLBACK_SERVER_NAME` /
  `FALLBACK_VERSION` instead of throwing during import, because a server that
  throws at import is one the client never sees. The test proves it against a
  copied, map-free tree with a sentinel control case — without the sentinel the
  assertion would pass even if the read had silently succeeded, since the
  fallbacks equal the real package's own fields.
- **CC-76** A placeholder credential destroys the diagnostics that would explain
  it: registered secrets are matched as literal text, so `JIRA_API_TOKEN=t`
  rewrites doctor's own report into
  `se[REDACTED][REDACTED]ings: 5 JIRA_* variables presen[REDACTED]`, and a
  longer placeholder is no protection — `settings` is eight characters and eats
  the status label it collides with. Redaction is not weakened for either
  (refusing to protect a value the operator believes is secret is the worse
  failure); `core/settings.ts` raises a `warning`-severity `redaction_collision`
  finding naming the variable, so the noise has a stated cause and startup still
  proceeds. A realistic 192-character `ATATT…` token is unaffected, and the
  predicate measures blast radius rather than credential shape, so an operator's
  unusual-but-real token is never called fake (D79).
- **CC-77** A `JIRA_*` variable is documented in CONFIGURATION.md and never added
  to `server.json`, so it exists for anyone reading the docs and does not exist for
  anyone installing from the MCP registry — the state the manifest shipped in for
  `JIRA_ALLOW_IRREVERSIBLE` and `JIRA_MEDIA_DIR`. A test parses the same table
  `src/env-docs-sync.test.ts` parses and asserts set equality with
  `packages[0].environmentVariables` in both directions, minus two exemptions that
  must each name their reason and must each still be a documented row; a parser
  that matched nothing fails first. Defaults, requiredness and the `isSecret` flag
  are compared per variable, and every failure names the variable, the side it is
  missing from and the line that documents it. Verified by deleting the
  `JIRA_ALLOW_IRREVERSIBLE` row and watching one test go red with that message
  (D78).
- **CC-78** `doctor --json` must stay parseable even when a registered secret also
  occurs inside JSON syntax. Serializing the report and then running the string
  redactor over the finished document corrupts it — with `JIRA_API_TOKEN=t`,
  `"ok": true` becomes `"ok": [REDACTED]rue` and no parser will take it. The report
  object is deep-redacted first and serialized second, and written straight to the
  stream so the string pass never sees the document. The test asserts `JSON.parse`
  succeeds _and_ that the output is still unreadable (probe ids come back
  `[REDACTED]`): a placeholder credential destroys the diagnostics (CC-76) but must
  never destroy the format (D79, D81).
- **CC-79** Omitting `argv` means "no options", not a second read of `process.argv`.
  `run()` defaulted to `process.argv.slice(2)`, but the bin dispatcher has already
  consumed the `doctor` subcommand, so an in-process caller that passed no argv had
  the whole process argv re-parsed and `jira-mcp-ai doctor` failed with
  `Unexpected argument "doctor"`, exit 2. The default is now the empty list, and the
  option's JSDoc states that it is post-subcommand argv.
- **CC-80** A real env file on disk is loaded once, reported once, and its mode judged
  once. `JIRA_ENV_FILE` pointing at a 0644 file must produce exactly one `0644`
  mention in the report — `loadEnvFile` and the env-file probe both notice the
  permissive mode, and the probe deduplicates against the startup finding instead of
  saying it twice — and a 0600 file must produce no "readable beyond the owner"
  wording at all. The test runs against a real temporary file with only `argv`,
  `stdout` and `stderr` injected, so the default `env`, `homeDir`, `cwd`, `platform`,
  `clock` and `fs` seams are the ones exercised.
- **CC-81** A duplicated argument schema must be inlined, never shared. zod 3's
  JSON-Schema converter deduplicated an identical property schema into an
  intra-document `$ref` — `jira_update_issue.labelsAdd`/`labelsRemove` emitted
  `{"$ref": "#/properties/labels", "description": "…"}` — and under draft-07, which
  `$schema` declares, a `$ref`'s siblings are ignored, so those descriptions were
  droppable by a conforming reader. A sibling `$ref` inside a tool `inputSchema` is
  also a known interop hazard for LLM function-calling clients. zod 4 inlines
  instead, and a test now fails on any `$ref` in any emitted schema: do not
  "optimize" two identical arguments back into one reference (D82).
- **CC-82** The manifest snapshot records the whole emitted JSON Schema, because a
  key list cannot see a converter change. It used to record sorted property names
  only, and `src/mcp/server.test.ts` checks `type`, property names and `required` —
  so the zod 3 → 4 swap rewrote all 52 emitted schemas, 28 of them semantically
  (added `maximum` and `propertyNames`, two `$ref`s inlined), with the whole gate
  green. Descriptions are stripped at every depth before recording, so the snapshot
  locks semantics without failing on a wording pass. Anything that moves under
  `toJsonSchemaCompat` — a zod major, an SDK major, a converter option — now shows
  up as a reviewable diff instead of a silent contract change (D82).

## Appended in Wave 13 (2026-08-17)

- **CC-83** A destructive Gate C run must name the site it is about to write to.
  `scripts/verify-live.mjs` is the only procedure in this repo that mutates a real
  Atlassian tenant, and the failure mode is not a typo — it is a `JIRA_SITE` left
  exported from an earlier session, so the operator runs the gate believing it
  points at the scratch site while it points at whatever the last shell touched.
  `--write`, `--irreversible` and `--purge` therefore each require
  `--confirm-site <host>`, matched against `JIRA_SITE` by host only: scheme,
  trailing slash, case and port are noise, because rejecting a site the operator
  named correctly in a different shape only teaches them to work around the guard.
  A host that merely *contains* the confirmed one is a mismatch, and an
  unparseable `JIRA_SITE` refuses rather than comparing nothing. Reads are never
  blocked — making them need a flag would teach operators to always pass it. The
  check runs before the first child process is spawned, so a refused run makes
  zero requests (D83).
- **CC-84** What the Gate C purge is allowed to call its own. `--purge` turns the
  residue inventory into a delete list, and the inventory narrows on the wire with
  `summary ~ "gate-c verify-live"` — but Jira's `~` is a fuzzy word match: it
  stems, it ignores case, and it would happily return somebody's "Gate C rollout
  plan" epic. Membership is therefore decided client-side by anchored patterns
  only this script's own writes can produce: the issue summary, the
  `gate-c-<runid>` version and sprint names, and the `gate-c-<runid>.txt` media
  file it staged itself — a *downloaded* attachment is named by Jira and may be
  something the operator wanted. `purgePhase` re-checks each candidate's summary a
  second time immediately before the delete and aborts the run on a mismatch, so a
  regression that widened the JQL would have to defeat both checks to touch a real
  issue (D83).
- **CC-85** The Gate C residue table is exhaustive, and honest about what it
  cannot clear. A `--write` run leaves artifacts on a real site, and the
  operator's only account of them is the table printed at the end of every run —
  so the table is fixed and exhaustive rather than derived from what a particular
  run happened to find: all five classes print, and an empty one prints `none`, so
  that "the site is clean" is read rather than inferred from silence. Two
  properties matter more than completeness. First, `removal` is a fact and not a
  wish: only throwaway issues and local files can be removed by a command, while
  versions, components and sprints said *manual* with a UI path for as long as
  this server shipped no delete for them (D73 refused to add one purely to
  service the gate); since D102 (2026-09-01) the deletes exist for users and
  `--purge` uses them — a class the tenant's permissions refuse still prints
  *manual*, honestly.
  Second, a class the inventory could not read prints `UNKNOWN — could not
  read (…)` and never `none` — on a site whose token cannot see sprints,
  `sprints: none` is a lie the operator has no way to catch. A partially-read
  class prints `UNKNOWN` and still lists what it saw (D83).
- **CC-86** A multipart upload's plan must summarize the parts, or there is nothing
  to approve. `PlannedRequest` is `{method, path, query?, body?}` and
  `jira_upload_attachment` sets no `body` — its whole meaning is in `multipart` — so
  the plan for "upload screenshot.png" and for "upload salary-review.pdf" both
  rendered as a bare `{"method":"POST","path":"/issue/PROJ-1/attachments"}`. The
  capture now records field, filename (redacted like every other captured value),
  content type and byte LENGTH. The length, never the payload: a plan envelope is
  rendered back to the model, and the file the user asked to upload has no business
  being echoed into it (D14).
- **CC-87** A subtask row Jira did not name still counts toward what a delete
  destroys. CC-66 records that `fields.subtasks` can carry rows without a readable
  `key`; the before-state used to derive `subtaskCount` from the key LIST, so three
  unnameable children planned as `subtaskCount: 0` and then died on apply. The count
  is now rows, the list is still only the rows that could be named, and the two are
  documented as deliberately different lengths. A plan for something Jira cannot undo
  may over-state the damage; it may never under-state it (D45/D57).
- **CC-88** A tool-package selection doctor calls green and the server refuses.
  The three selection variables are split into tokens by `core/settings.ts` but
  resolved against the vocabulary only in `mcp/registry.ts`, while building the
  tool surface. Doctor printed the tokens as `info`, so `JIRA_TOOL_PACKAGES=bogus`
  — or an unexpanded `${user_config.jira_tool_packages}` from a plugin manifest —
  exited 0 while the server then exited 2, contradicting `assertStartupOk`'s own
  remediation that doctor "prints the same report without starting the server".
  Doctor now calls the real `expandSelection` and reports its `config` error as a
  `fail`.
- **CC-89** `process.exit()` truncates the diagnostic it exists to deliver. Under
  an MCP client stderr is a pipe, and `process.exit()` tears the process down with
  the write still buffered, cutting the message at the 64 KiB pipe buffer
  (measured: 200 071 bytes written, 65 536 arrived). `bin/jira-mcp-ai.cjs` sets
  `process.exitCode` and returns instead, on all three failure paths. The
  defending test strips comments and single-quoted strings before scanning,
  because the explanatory comment names `process.exit()` itself.
- **CC-90** A plugin manifest with a misspelt field installs silently. Claude Code
  ignores unrecognised top-level fields at runtime and only warns under
  `claude plugin validate` (errors under `--strict`), and the MCPB/DXT manifests
  people merge in spell the block `user_config`, not `userConfig`. Such a typo
  installs, prompts for nothing, and hands the server six literal
  `${user_config.…}` strings — the exact shape D84 exists to catch.
  `src/manifest-sync.test.ts` pins the manifest's vocabulary: allowed top-level
  names, field keys, field types, where interpolation may appear, which prompts
  are `sensitive`, and that the launch command is this repo's package run with
  `-y`.
- **CC-91** A binary GET answered 204 yields zero bytes, not a stream error. The
  byte-metering reader meters `Response.body`, and a 204 has none — `body` is
  `null` — so the metering path has nothing to attach to. The read falls back to
  the buffered form and still answers in bytes, because a binary read that
  sometimes answers `undefined` would push the shape check into every caller.
  The over-cap arm of that same buffered branch is unreachable through a
  conformant fetch (a null body means a bodiless response) and is kept and
  documented in place rather than forced: without it, a fetch that ever buffers
  instead of streaming would hand the process an unbounded allocation.
- **CC-92** An error body that cannot be read costs the snippet, not the verdict.
  The status has already decided the outcome; a body stream that errors mid-read
  — a connection reset after the headers arrived — must not turn a 503 into a
  different failure. `readTextOrEmpty` therefore answers `''` and the request
  still fails as `transport`/503 with `jiraMessages: []`. The same rule covers a
  drained redirect body: content that cannot change the outcome may fail to
  arrive without changing it.
- **CC-93** A media 303 to a `Location` that no parser accepts is refused, not
  guessed. A proxy that rewrites the signed media URL can emit something
  unparseable, and the hop must end there: falling back to the site origin would
  send the `Authorization` header to a URL nobody vouched for. The refusal is
  `config`, nothing is sent, and the unparseable value is not quoted back at the
  operator.
- **CC-94** Aborting an unsafe write warns that the change may already have
  landed. `AbortController.abort()` on an in-flight POST fails as `transport`
  with `retryable: false`, and the remediation says the change may or may not
  have been applied — never "call again". The bytes were already on the wire, so
  cancellation says nothing about what Jira did with them; the caller must
  verify, not re-send (the same rule as CC-59 for a timed-out multipart upload).
- **CC-95** A sprint route called on a board that has no sprints is
  `unsupported`, not `validation`. Jira answers HTTP 400 "The board does not
  support sprints" for a kanban or a team-managed board, which the status table
  reads as "your arguments were wrong" — they were not: the board id is real and
  the request is well formed, the board is simply the wrong kind, permanently.
  `asAgileError` rewrites that one sentence to `unsupported` and points at
  `type: scrum`; an ordinary 400 on the same route keeps its `validation` kind,
  because the rule is keyed on Jira's message, not on the status (D89).
- **CC-96** Jira refuses a project-configuration read with HTTP **401**, and that
  is a permission story, not a credentials one. `GET /project/{key}/role` answers
  401 "You cannot edit the configuration of this project" for an account that may
  not administer the project — on a company-managed and a team-managed project
  alike, with credentials every other call in the same session accepted. 401 is
  `auth`, whose remediation says to check `JIRA_EMAIL`/`JIRA_API_TOKEN` and
  regenerate the token: following it costs a working credential and changes
  nothing. `asCollabError` rewrites that one sentence to `permission` and replaces
  the remediation with the "Administer projects" hint, dropping the regenerate
  advice rather than extending it. Keyed on Jira's message, not the status — a
  genuinely expired token reaches the same route with the same 401 and must keep
  saying so (D90).

## Appended with Phase 8 — OAuth 2.0 (3LO) (2026-08-21)

- **CC-97** A `state` mismatch on the callback is refused **before** the token
  exchange. The loopback handler compares the returned `state` against the one
  `login` generated, in constant time, and a mismatch gets a 400 and no request
  to the token endpoint — the authorization code is discarded unspent. (It
  ended the run until CC-246; now the flow keeps waiting for its own
  callback.) Atlassian documents `state` as "(required for security)"
  and walks through the session-fixation attack it prevents: an attacker who can
  get their own authorization code into somebody else's callback ends up with
  the victim's client holding a session against the *attacker's* account, which
  then quietly collects whatever the victim writes. Exchanging first and
  checking after would be no defence at all, because the exchange is the step
  that creates the session (D96).
- **CC-98** N concurrent tool calls that all see an expired access token perform
  exactly ONE refresh. The resolver keeps the in-flight refresh promise and
  hands it to every caller that arrives while it is pending; the rest await it
  rather than starting their own. Without this, a burst of parallel tool calls
  — the normal shape of agent traffic — fires N refreshes against a rotating
  grant, and N-1 of them present a refresh token that the first one has already
  invalidated. Atlassian's documented 10-minute reuse leeway means such a race
  is usually survivable, but a leeway is a safety net, not a licence: the design
  is single-flight in-process plus the cross-process lock, and the leeway covers
  only the window the design cannot (CC-99).
- **CC-99** A rotated refresh token is persisted **before** it is used, and a
  failed store write fails the refresh. The store is re-read inside the
  cross-process lock, so a second process that refreshed first wins and this
  process adopts its token instead of burning it. If the write itself fails, the
  refresh reports failure even though Atlassian answered 200 — because a rotated
  token held only in memory is a logout at the next restart, and the operator
  would have no way to connect the two events. The 10-minute leeway is what
  makes the surviving window (crash after Atlassian rotated, before we wrote)
  recoverable rather than terminal.
- **CC-100** A terminal token-endpoint error is **a set of error codes on 400 or
  403**, not one documented string. Any response from the token endpoint whose
  status is 400 or 403 and whose `error` is one of `invalid_grant`,
  `unauthorized_client` or `invalid_client` is terminal: no retry, no backoff,
  `kind=auth`, remediation "run `jira-mcp-ai login` again". The set is wider than
  the single code it started as, because the documentation and the live endpoint
  disagree — Atlassian documents exactly one error (403 `invalid_grant`, "Unknown
  or invalid refresh token"), while the live endpoint answered 403
  `unauthorized_client` for a bad refresh token and 400 `invalid_client` for an
  unknown client. Matching the one documented string would have left the real
  refresh failure looking retryable, which is a loop against an already-dead
  token: every attempt fails identically, nothing recovers, and the one action
  that would fix it is never suggested.
- **CC-101** A cloudId containing `/`, `..`, a `?` or anything outside letters,
  digits and hyphens is refused **before** a URL is built. The gateway path is
  `/ex/jira/<cloudId>/<api path>`, so an unvalidated cloudId is a path-injection
  primitive that can point an authenticated, bearer-carrying request at a
  different Atlassian tenant's prefix or smuggle a query string into a URL the
  caller believes is a path. The check is anchored, the failure is `config` with
  the value not echoed back, and it runs at `gatewayHost` construction rather
  than at request time so no code path can reach the network with an unchecked
  id.
- **CC-102** `JIRA_AUTH_MODE=oauth` with no token store is a **config** error
  that names `jira-mcp-ai login` — not a 401 from Jira, and not a startup crash.
  The resolver refuses locally, before any request, because there is no
  credential to send and sending none produces an authentication failure whose
  remediation (check your token, regenerate it) is advice for a different
  problem entirely. The same shape covers a store that exists but holds no entry
  for the requested profile: the error names the profile and the store path.
- **CC-103** Accessible-resources returning several sites with no pin is an
  ambiguity error that **lists them**. `selectSite` throws `config` naming each
  candidate's site URL and name, so the operator can re-run `login --site` or
  set `JIRA_OAUTH_CLOUD_ID`; picking the first entry silently would bind a
  long-lived grant to whichever site Atlassian happened to order first. Two
  properties of that response force the shape: Atlassian documents that the `id`
  is **not unique across containers**, so it cannot be treated as a primary key
  and `--site` matches on `url`/`name`; and the endpoint "won't tell you
  anything about the user's permissions", so a site appearing in the list is not
  a promise that any tool will work against it, and neither the error nor doctor
  may imply otherwise.
- **CC-104** The loopback callback binds `127.0.0.1` only and rejects a request
  that carries no `code`. Binding the wildcard address would expose the callback
  — and therefore the authorization code — to anything that can reach the host
  on that port, which on a shared or containerised machine is not nobody. A
  request to `/callback` without a `code` (a stray browser probe, a favicon
  fetch, a scan) answers with a plain refusal and does **not** end the wait; an
  Atlassian error redirect that carries `error` instead does end it, reporting
  what Atlassian said. The server is torn down in a `finally`, so a failed or
  timed-out login never leaves a listener behind.

## Appended with mention resolution (2026-08-29)

- **CC-105** `@[name]` resolves only when `format: "markdown"` AND
  `resolveMentions: true`; otherwise the token stays literal text,
  byte-identical to before, and a markdown call with tokens but no flag
  carries the `mentions_skipped` hint. `resolveMentions: true` without
  markdown format is a schema refusal at path `resolveMentions` — and that one
  rule also covers a raw ADF body, because `format` is a precondition of
  `resolveMentions` and `format` alongside raw ADF is already refused (CC-46).
- **CC-106** Zero active matches for a token → `validation` refusal naming the
  token, remediation naming `jira_search_users`; nothing is written and no
  plan is produced. If only inactive users matched, the refusal says so
  instead of pretending the name is unknown.
- **CC-107** Ambiguity refuses and lists up to 5 candidates as
  `displayName (accountId)`; a single case-insensitive exact displayName match
  beats any number of partial matches; two exact matches still refuse. A full
  first page with no unique exact match is treated as ambiguous, never
  paginated past.
- **CC-108** The converter never invents an id: `adfFromMarkdown` emits a
  `mention` node only for a token present in the caller-supplied resolution
  map, and with no map at all the output is byte-identical to the pre-feature
  converter. (Continuity of CC-43's guarantee under D100.)
- **CC-109** No extraction and no resolution inside code spans, fenced code
  blocks, or after a backslash escape (`\@[` stays literal). Extraction and
  conversion share one grammar — one scanner, two sinks — so the tokens the
  tool ring resolves and the tokens the converter replaces cannot disagree.
- **CC-110** The read side is unchanged: mentions render as `@Display Name`,
  never `@[Display Name]`, so read → write round trips cannot re-resolve even
  with `resolveMentions: true`.
- **CC-111** Resolution is execution-time: a plan's resolved mentions are a
  snapshot of the directory at plan time; apply re-resolves, so directory
  drift between plan and apply can change the resolved ids or turn the apply
  into a refusal. `plan_id` binds arguments, not resolved output.
- **CC-112** More than 20 distinct names (case-insensitive) in one call →
  `validation` refusal before any search is issued; duplicate spellings of one
  name cost one search and resolve identically across every rich-text field of
  the call.
- **CC-113** Only active non-app accounts are candidates: `active: false` and
  `accountType: "app"` matches are excluded before the exact-match tiebreak
  and before ambiguity counting — a bot is not a mention target by name.

## Appended with the HTTP transport (2026-08-30)

- **CC-114** Every HTTP request — POST, GET and DELETE alike — must present
  `Authorization: Bearer <token>` equal to `JIRA_HTTP_TOKEN`. The comparison
  is constant-time (`timingSafeEqual` behind a length gate, the login CLI's
  `state` pattern); missing or mismatched → **401** with a terse JSON-RPC
  error body that never echoes the presented value. The token is already a
  registered secret, so it cannot reach a log field either. The `Bearer`
  scheme name matches case-insensitively (RFC 7235 §2.1); the token itself
  never does.
- **CC-115** The listener binds `127.0.0.1` only — `listen({ host, port })`
  with both named, never a bare port — so no other interface can connect.
  Transport close leaves no listener behind: the port accepts nothing
  afterwards.
- **CC-116** DNS-rebinding defense runs before any JSON-RPC processing: a
  request whose `Host` is not the bound loopback authority
  (`127.0.0.1:<port>` or `localhost:<port>`; on port 80 the bare host too,
  because RFC 9110 has clients elide the scheme's default port), or whose
  `Origin` header is
  present and not a loopback origin (hostname `127.0.0.1`, `localhost` or
  `::1`, any port), is refused with **403**. A request carrying no `Origin`
  at all — curl, MCP clients — passes: the header marks a browser context,
  and rebinding is a browser attack.
- **CC-117** One MCP session per `Mcp-Session-Id`: created on `initialize`
  (each session gets its own `Server` from the factory), destroyed on HTTP
  `DELETE` or idle timeout — idle meaning no request *and* no response still
  open, so a client holding the standalone SSE stream keeps its session
  alive. Teardown closes the session's transport and
  `Server`, aborting in-flight calls — and the session's plan_id table dies
  with its `Server`, so an armed plan from a dead session can never be
  applied. A request naming an unknown session id → **404**.
- **CC-118** `close('sigint' | 'sigterm')` stops the listener — no new
  connections, no new sessions — tears down every live session, then
  resolves; the process exits cleanly with no timer or socket left behind.
- **CC-119** stdout stays MCP-pure under http: the protocol rides the socket,
  stdout carries nothing at all, and diagnostics still go to stderr as
  NDJSON.

## Appended with the component, version and sprint deletes (2026-09-01)

- **CC-120** The three project-entity deletes live in `issues-delete` with
  `writeTier: 'irreversible'`, not in a new package: a
  `JIRA_PACKAGES_DENY=issues-delete` written against 0.9 must keep removing the
  entire irreversible surface across the upgrade. The package id is historical;
  its title says deletes generally ("Deletes (irreversible)"), so the id/title
  pair is honest in both directions (D102).
- **CC-121** The component before-state names the blast radius: `issueCount`
  comes from a second GET (`component/{id}/relatedIssueCounts`) and is the
  number of issues Jira will rewrite when the component goes. A thin component
  (no lead, no description) still yields a valid snapshot — unfillable keys
  drop, per the CC-66 rule.
- **CC-122** The version delete never calls the deprecated
  `DELETE /version/{id}`. The wire is `POST /version/{id}/removeAndSwap`, and
  an empty swap body means "clear the `fixVersion`/`affectedVersion`
  occurrences", not "fail" — absence of a target is a documented outcome the
  plan must show, never an input error.
- **CC-123** The version before-state carries all three related-issue counts —
  `issuesFixedCount`, `issuesAffectedCount` and
  `issueCountWithCustomFieldsShowingVersion` — because a version's blast radius
  has three distinct edges and a receipt naming only one would understate the
  other two.
- **CC-124** The sprint delete ships no client-side state guard: the DELETE is
  sent whatever the sprint's state, and a Jira refusal is re-aimed with
  remediation exactly like the other sprint writes. The documented consequence —
  open issues move to the backlog — is stated in the tool description, and the
  before-state's `state` field is the auditable record of what state the sprint
  died in. A single-sprint read must first identify that same sprint (CC-1574).
- **CC-125** Reassignment targets are visible in the plan surface.
  `PlannedRequest` carries no query or body detail (the CC-63 rule), so
  `moveIssuesTo`, `moveFixIssuesTo` and `moveAffectedIssuesTo` ride in the
  before-state — plan and apply both show where the references will go, or
  that they will be cleared.

## Appended with the bulk operations (2026-09-02)

- **CC-126** The two bulk writes live in `issues-delete` with
  `writeTier: 'irreversible'`, not in a new package — the second application
  of the D102 argument: a `JIRA_PACKAGES_DENY=issues-delete` written against
  an earlier release must keep removing the entire irreversible surface.
  CC-120's set equality grows on both sides, and once more the title, not the
  id, generalizes — it now reads "Deletes and bulk changes (irreversible)"
  (D103).
- **CC-127** A 201 from a bulk submit means ENQUEUED, not done. The result is
  a task id and says so, naming `jira_get_bulk_status` as the way to find out
  what happened — the tool never blocks polling the queue inside the write
  call.
- **CC-128** The 1000-issue wire cap is enforced client-side in the input
  schema, so an over-cap request never leaves the process — the D22 refusal
  shape on a much bigger number.
- **CC-129** The bulk before-state is the request's own blast radius — the
  issue count, the first 20 ids echoed and a truncation marker — with no
  per-issue pre-fetch. Server truth about which entries were real and
  reachable arrives later, as `invalidOrInaccessibleIssueCount` on the queue
  read.
- **CC-130** Bulk edit posts to `/bulk/issues/fields` — there is no
  `/bulk/issues/edit` — and `selectedActions` is derived from the inputs
  actually present, in the api layer, never caller-supplied.
- **CC-131** `notifyUsers` maps to `sendBulkNotification`; when absent the
  field is omitted from the body so Jira's own default (true) applies — the
  client invents no default.
- **CC-132** `jira_get_bulk_status` is a safe read in the `issues` package,
  deliberately outside the irreversible surface: it survives
  `JIRA_PACKAGES_DENY=issues-delete`, and it can watch bulk tasks submitted
  through the Jira UI, because the queue endpoint needs only the global Bulk
  Change permission.
- **CC-133** Edit-action pairing is validated client-side: values and their
  action come together, `REMOVE_ALL` takes no values, and at least one edit
  family must be present — every violation is a validation error with nothing
  sent.

## Appended with the 2026-09-23 defect hunt

- **CC-134** An `expand` never widens the user projection. On `jira_search`
  every section of a row is shaped like `fields` — an expanded `changelog`
  author loses `emailAddress` and `avatarUrls` exactly as an assignee does. On
  `jira_get_issue`, sections the tool does not restate itself (`renderedFields`,
  `names`, `schema`, `versionedRepresentations`, …) come back under `expanded`,
  shaped the same way, instead of being requested and then silently dropped.
- **CC-135** A queued call's attempt timeout is measured after the host slot
  is granted, from the budget the wait left. Measured before it, an attempt
  that queued for most of `JIRA_CALL_BUDGET_MS` could run a full request
  timeout past the deadline; a call that gets its slot with no budget left
  releases it and fails as `budget_exceeded` without sending.
- **CC-136** A rich-text string input is capped at 65,536 characters, and a
  longer one is a validation error with nothing sent. Jira stores at most
  32,767 characters in a text field, so the cap costs no write that could
  succeed; what it buys is a bound on the markdown parser, whose link and
  code-span scans are quadratic in the length of a line.
- **CC-137** A markdown link with an empty label (`[]` followed by a
  destination) keeps its URL: the href becomes the visible text and carries
  the link mark, instead of the link vanishing.
- **CC-138** The OAuth refresh POST, which runs while the token-store lock is
  held, has its own timeout (`LOCKED_REFRESH_TIMEOUT_MS`, 20 s) below the
  lock's staleness horizon (`DEFAULT_STALE_MS`, 30 s), whatever
  `JIRA_REQUEST_TIMEOUT_MS` says. A waiting process breaks a lock older than
  the horizon; a refresh that outlived it would let a second process rotate
  the same refresh token, and one rotation would be lost — a logout.
- **CC-139** The HTTP transport reads a POST body itself, capped at 4 MiB
  (`HTTP_MAX_BODY_BYTES`, the SDK's own SSE limit), and hands the SDK the
  parsed value — the SDK's Streamable HTTP transport reads a body whole with
  no cap. Over the cap, declared or crossed mid-stream → **413**, after the
  body is drained without being kept, so the client reads the refusal rather
  than a reset. A body that is not JSON → **400** `-32700`, the SDK's own
  parse-error shape.
- **CC-140** An invalid `JIRA_OAUTH_AUTH_ORIGIN` / `JIRA_OAUTH_GATEWAY_ORIGIN`
  is echoed in its `invalid_origin` finding with any userinfo masked
  (`https://***@host`): the value is not a registered secret, and no redaction
  pattern matches a URL password, so the finding itself must not carry it.
- **CC-141** Integer knobs accept plain decimal digits only. `Number()` alone
  would take `0x0D06`, `3e4`, `4.0` or `+4` as valid; each is an
  `invalid_number` error instead.
- **CC-142** `JIRA_TOKEN_EXPIRES` is read only as ISO 8601 (a date, optionally
  a time and a zone). `Date.parse` alone takes `1/2/2027` in US order and
  local time, so the same value would name different days on different
  machines; it is `invalid_date` instead.
- **CC-143** A bare `JIRA_SITE=host:port` is a host with a port, not a URL
  with the scheme `host:` — only `name://` counts as a scheme. The port then
  meets the same rules as in a full URL (kept on an allowlisted host,
  `site_port` on a canonical Cloud host).
- **CC-144** The login callback ignores a provider-error redirect whose
  `state` is not ours (400, the flow keeps waiting): any page can navigate to
  the loopback listener, and only the authorization we started may end it.
  The `error` and `error_description` of a genuine one reach the terminal
  with C0/C1 control characters stripped, so no escape sequence rides along.

## Appended with the third 2026-09-23 defect hunt

- **CC-145** The plan fingerprint canonicalizes arguments into a
  null-prototype object. `JSON.parse` makes `__proto__` an own key; assigned
  into a plain `{}` it would re-parent the object instead of becoming a key,
  so two plans differing only there would share a fingerprint and one plan's
  token would apply the other's arguments.
- **CC-146** `jira_get_project` is content-bearing (`_untrusted`): the
  project, component and version descriptions it returns are tenant text,
  like any issue field.
- **CC-147** On the markdown read path, every string taken from a node
  attribute — mention, emoji, status and date text, card URLs, panel type,
  media labels — is markdown-escaped. Tenant text in an attribute cannot forge
  a link, emphasis or a fake media placeholder in what the model reads. A
  media node renders as `\[media: name\]` in markdown and `[media: name]` in
  plain text.
- **CC-148** `adfFromMarkdown`: a code span keeps a surrounding `link` mark
  but never `strong` or `em` — Jira refuses a `code` mark combined with any
  mark other than `link` and `annotation`, so `**`x`**` would fail the whole
  write.
- **CC-149** `adfFromMarkdown` parses in linear time. Every inline scan
  (delimiter search, code-span closer, emphasis run) spends from one budget per
  top-level parse, 4,096 steps plus 32 per input character; once it is spent,
  the rest of the markup is read as literal text. Unclosed-opener floods at
  the CC-136 size cap (`[` × 65,536, `` ` `` runs, `*` runs, nested brackets)
  finish in milliseconds instead of seconds.
- **CC-150** A media basename is capped in UTF-8 bytes as well as characters
  (`MAX_MEDIA_NAME_BYTES`, 240) and truncated on code-point boundaries.
  Filesystems count bytes, so 120 CJK characters (360 bytes) would fail with
  `ENAMETOOLONG`; a cut through a surrogate pair would leave a lone half in
  the name on disk.
- **CC-151** `adfFromMarkdown`: the angle-bracket destination form (the
  href wrapped in `<` and `>` inside the parentheses) is recognised before
  paren counting, so an href with
  unbalanced parentheses written that way survives intact.
- **CC-152** `adfFromMarkdown`: a link whose label is only a mention keeps its
  URL — the mention, a space, then the URL as linked text — because a mention
  node cannot carry a link mark and the link would otherwise vanish.
- **CC-153** `adfFromMarkdown`: a link whose href is `javascript:`,
  `vbscript:` or `data:` (case-insensitive, after stripping control
  characters and spaces) is written as plain text — label, then the href —
  never as a link mark the model could be steered into planting.

## Appended with the fourth 2026-09-23 defect hunt

- **CC-154** `adfFromMarkdown`: a fenced code block or a second paragraph
  indented under a list item belongs to that item, and a blank line counts only
  as far as its own indent reaches. The renderer writes the continuation
  indent on blank lines inside an item, so `markdownFromAdf` →
  `adfFromMarkdown` round-trips a list item holding a code block.
- **CC-155** The credential-shape backstop in `core/redact.ts` masks the word
  after `Basic`, `Bearer`, `Authorization:` or `Cookie:` only when it looks
  like a credential: it has a digit, a token symbol (`+/=._~-`) or an internal
  case change. The pass runs over every tool result and planned body, so
  "Fix basic navigation" or "Cookie: chocolate chip" in an issue summary must
  survive. Registered secrets are still masked as literals everywhere.
- **CC-156** The root logger `start()` builds is not bound to a correlation
  id. http, retry, journal and OAuth events receive it, and a bound `-` would
  win over the ambient id each tool call sets, so none of those lines could be
  tied to the call that caused them.
- **CC-157** `isBlockedHost` parses an IPv6 literal into its eight groups
  before classifying it, instead of matching the spelling. `URL` rewrites
  `::ffff:169.254.169.254` to `::ffff:a9fe:a9fe`, and `0:0:0:0:0:0:0:1` is
  `::1`. IPv4-mapped, SIIT, IPv4-compatible, NAT64 (`64:ff9b::/96`, and all of
  `64:ff9b:1::/48`) and 6to4 (`2002::/16`) addresses are checked against the
  IPv4 rules. A colon-bearing host that does not parse is refused.
- **CC-158** Error texts are scrubbed BEFORE they are cut to
  `MESSAGE_DETAIL_MAX`. A cut through a registered secret leaves a prefix that
  no literal needle matches any more.
- **CC-159** A `Cookie:` / `Set-Cookie:` echo is masked to the end of the line,
  not just the first pair. The password in URL userinfo
  (`scheme://user:password@host`) is masked; the user name survives.
- **CC-160** `fetchAll` trusts an explicit `isLast: false` over a short page.
  Permission-filtered endpoints (boards, filters, projects) drop the rows the
  caller cannot see and still have more to give. The short-page rule applies
  only when the server reports no `isLast`.
- **CC-161** The comment, worklog and changelog readers report how many rows
  the server sent (`ClassicPage.scanned`) when they drop one they cannot map.
  The offset and the short-page test count server rows. Counting kept rows
  would stop the loop early and re-read the tail.
- **CC-162** `jira_update_issue` refuses a raw `fields.labels` combined with
  `labelsAdd`/`labelsRemove`, just as it refuses the named `labels`. Both write
  the same field, and Jira's result for a set combined with an add/remove is
  undefined. The refusal happens before any request is sent.
- **CC-163** `jira_delete_component` and `jira_delete_version` refuse a swap
  target (`moveIssuesTo`, `moveFixIssuesTo`, `moveAffectedIssuesTo`) that names
  the record being deleted. The request builder refuses it, so the plan fails
  too, and nothing is sent.
- **CC-164** HTTP transport shutdown has two guards:
  - `close()` raises a stopping flag before its teardown loop. Until the process exits, every request gets 503 with `connection: close`. Otherwise a request arriving on an already-open connection while the loop awaits could register a session nobody closes.
  - When a speculative (never-initialized) pair is closed, the transport close and the Server close are guarded separately. A rejected transport close no longer skips the Server's.
- **CC-165** Under OAuth, `JIRA_OAUTH_CLOUD_ID` is checked against the cloudId
  stored with the profile's tokens, not substituted for it. A token granted for
  one site sent to another site's gateway path fails in confusing ways. A
  mismatch is a `config` error before any request is sent.
- **CC-166** `login --profile <name>` matches the site of that profile
  (`JIRA_PROFILE_<NAME>_SITE`) when `--site` is absent, not the active
  profile's `JIRA_SITE`.
- **CC-167** Token-store writers wait `TOKEN_STORE_ACQUIRE_TIMEOUT_MS`, which is
  longer than `DEFAULT_STALE_MS`, for the lock. The generic 10s budget
  expired before a live holder's refresh finished, and before a killed
  holder's lock went stale enough to break.
- **CC-168** `acquireEnvLock` removes a lock directory it made but could not
  claim, for example when the owner record write fails. Left behind, the
  directory blocked every other writer until it went stale.
- **CC-169** The OAuth scope errors point at commas. `JIRA_OAUTH_SCOPES` is a
  comma list, and the old remediation ("space-separated", "single spaces")
  sent the user back to the input that had just failed.
- **CC-170** The token store holds its profile map with a null prototype and
  reads it with `Object.hasOwn`. A profile named `constructor` or `toString`
  reads as absent, not as an `Object.prototype` function. A profile named
  `__proto__` round-trips as its own record.
- **CC-171** The OAuth resolver registers the refresh token it read from the
  store with the redactor, before any refresh. Tokens from a token response
  were registered already; one that came off disk was not, so an echo of the
  refresh POST body could quote it unmasked.
- **CC-172** A stale env lock is broken by rename, verify, then remove, not by
  removing the path. Two breakers that observed the same stale lock could
  both succeed: the second deleted the fresh lock the first had just taken.
  The rename moves one directory. If its owner record is not the one observed
  as stale, the directory is renamed back.
- **CC-173** `fetchAll` advances a permission-filtered window (`isLast:
  false`, fewer rows than the echoed `maxResults`) by the echoed `maxResults`,
  not by the rows read. The hidden rows were counted server-side, so advancing
  by rows read re-read the tail of the window as duplicates. An empty window
  marked `isLast: false` continues too, but only while the offset can move.
  A page that echoes no `maxResults` still stops, which keeps the anti-spin
  guard.
- **CC-174** ADF to markdown renders a heading on one line. A `hardBreak`
  inside a heading ended the ATX line early, and the rest parsed back as a new
  block: `## a` followed by `- b` became a heading and a list.
- **CC-175** A caller abort during a retry backoff is a typed `transport`
  cancellation, the same answer as an abort mid-attempt. It surfaced as a bare
  `AbortError`. For a write that is not replayable, the remediation says the
  write may or may not have been applied.
- **CC-176** Sprint goals are board-user prose. `jira_list_sprints` is branded
  untrusted, and so is a `jira_start_sprint` echo that carries a goal (and only
  then).
- **CC-177** The transition hint is attached only to the two transition
  failures: a name that matched no transition, and a 400 from Jira. Another
  local refusal of the same call, such as an unresolved mention in the comment,
  no longer points the client at the transition list.
- **CC-178** Every label argument, including `jira_bulk_edit_issues`, refuses
  a label that contains whitespace, and names the value. Jira refused it with a
  400 after a plan that looked fine.
- **CC-179** A dot-less `JIRA_SITE` is completed to `.atlassian.net` only when
  it has no port and is not allowlisted as given. Completing an allowlisted
  single-label internal host sent the credentials to someone else's Cloud site.
- **CC-180** `doctor --save` never writes into a project-local `.env` that it
  loaded. It saves to the XDG env file instead, so credentials never land in a
  checkout.
- **CC-181** The numeric-id arguments of the component, version and delete
  tools accept a canonical digit string (`"10100"`) as well as a number. The
  list tools report ids as strings, so a client passing an id back as it read
  it was refused. `"0"`, `"010"`, `"1e3"` and names are still refused.
- **CC-182** A version date that is not on the calendar (`2026-02-30`,
  `2026-13-01`, `2025-02-29`) is refused before anything is sent. Jira rolled
  it over into a different, real date.
- **CC-183** A bulk write that Jira accepted into its task queue (201) carries
  its own hint code, `enqueued`, pointing at `jira_get_bulk_status`. It had
  borrowed `discovery`, which sent the client to a lookup tool.
- **CC-184** `JIRA_MEDIA_DIR` and `JIRA_JOURNAL_PATH` expand a leading `~` and
  resolve a relative path against the cwd, like `JIRA_ENV_FILE`. A literal `~`
  directory was created under the cwd.
- **CC-185** The `invalid_origin` message masks the whole userinfo of a site
  URL. The mask stopped at the first `@`, so a password that contained `@` or
  `/` leaked its tail.
- **CC-186** Upload names stay within the name cap in two places:
  - A collision variant (`name-2.ext`) of a full-length name is cut on the
    stem, on code points, so the name still fits the cap.
  - Truncating a name without an extension never leaves a trailing dot or
    space, which Windows would strip on creation and strand the file.
- **CC-187** `jira_search` normalises the reconcile ids it compares
  (`recentlyWrittenIssueIds`) to Jira's own spelling. `007` went on the wire
  as 7 and came back as `"7"`, so an issue that was returned was also reported
  as missing.
- **CC-188** Two profile variables that differ only in case
  (`JIRA_PROFILE_eu_API_TOKEN` and `JIRA_PROFILE_EU_API_TOKEN`) are refused
  with `duplicate_profile_variable`. Profile names are case-insensitive, so
  one value silently won, and the other token never reached the redactor.
- **CC-189** A finding about a site or email that the active profile supplied
  names the profile variable (`JIRA_PROFILE_EU_SITE`), not `JIRA_SITE`, which
  the user never set.
- **CC-190** `doctor --save` refuses a site, email or expiry date that the
  next start would refuse, and writes nothing. It had saved a file the server
  then would not start with.
- **CC-191** Markdown emphasis follows the whitespace half of CommonMark
  flanking: a `*` or `**` with a space on its inner side is literal. The
  expression `2 * 3 * 4` came out as `2 ` plus the italic text ` 3 ` plus ` 4`.
- **CC-192** An applied irreversible write (a delete, a bulk edit) records
  nothing in the recent writes. Its ids are deleted or only enqueued, and a
  bulk batch evicted the issues the session really wrote.
- **CC-193** A top-level code fence indented by one to three spaces strips that
  indent from its body lines, as CommonMark does. The indent had stayed in
  the code.
- **CC-194** `jira_get_comments` offers only the sort keys that Jira
  documents for comments (`created`, `-created`). `updated` was accepted and
  echoed back as the order used, though Jira ignores or refuses it.
- **CC-195** A digit-string id past `Number.MAX_SAFE_INTEGER` is refused at
  the schema. The conversion rounded it to a neighbouring id, which could
  then be updated or deleted.
- **CC-196** A due date is sent as the system field id `duedate`. The API
  layer sent `dueDate`, an unknown field to Jira, so the whole create or edit
  was refused. A raw `duedate` next to the named option now counts as
  setting the field twice.
- **CC-197** Redacting a credential parameter (`token=`, `password=`…) stops
  at a backslash. The redactor also runs over serialized JSON lines, and
  swallowing the `\` of an escaped quote wrote a journal or log line that no
  longer parsed.
- **CC-198** A `__proto__` key in data (an entity-property key is
  tenant-defined) survives redaction as an own property. Plain assignment set
  the copy's prototype instead, so the key and its value silently vanished.
- **CC-199** A journal rotation whose rename fails still appends the entry.
  The file runs over its budget until the next append retries the rotation.
  The rename error had escaped the append, so the entry was lost and the
  write reported `journal_unavailable`.
- **CC-200** `tool_call_end` logs the `ok` of the envelope the caller got. A
  result the renderer could not serialize reached the caller as an error but
  was logged as a success.
- **CC-201** An assignable user search (`issue` or `project` given) treats
  a short page as a filtered window, not the end. Jira takes `maxResults`
  candidates and then drops the unassignable ones, so the offset advances by
  the whole window, and only an empty window or the thousandth candidate
  ends the sweep. A short first page had been reported as complete.
- **CC-202** A request path with a backslash is refused. The URL parser
  reads `\` as `/` and then resolves `..`, so a backslash dot segment
  climbed out of the API root (or the gateway's cloud id prefix) behind the
  dot-segment check.
- **CC-203** A `Retry-After` of zero (or a date already past) earns the
  same backoff as no header at all. It had retried back to back with no
  jitter.
- **CC-204** A caller cancel reaches a call that is queued for a host slot.
  The cancelled call had held its place ahead of live ones until a slot
  freed or the budget ran out.
- **CC-205** An unsafe write whose 2xx headers arrived but whose body then
  timed out or broke is reported as applied, with the status, and told not
  to be sent again. It had been called ambiguous, which invites a resend,
  and a resend of a create is a duplicate.
- **CC-206** In oauth mode a tool call that names no profile resolves
  `JIRA_ACTIVE_PROFILE`, as `login`, `logout` and `doctor` do. It had read
  the `default` key, so a grant stored under the active profile was invisible
  to every call, and the `login` the error named stored it there again.
- **CC-207** `login --json --no-browser` (or `--json` where no browser opens)
  prints the authorize URL on stderr, keeping stdout one JSON object. It had
  printed nothing and waited out the timeout.
- **CC-208** A 401 or login-denied 403 under OAuth names `login` and the
  scopes, not `JIRA_EMAIL`/`JIRA_API_TOKEN`, which sign nothing in that mode.
- **CC-209** The HTTP transport holds at most 32 sessions; an initialize past
  that is refused 503 until one closes or expires. An initialize loop without
  DELETE had grown the server set, each with its own plan store, for the
  30-minute idle window.
- **CC-210** `doctor --save` single-quotes a value that needs quoting, and
  refuses one holding a single quote or a line break. Node's `.env` parser
  unescapes nothing, so the double-quoted `\"` it had written read back
  truncated, and a backslash read back doubled.
- **CC-211** `logout --all` removes a stored key that is not in normalized
  form (a hand-edited `"Work"`), and reports only what it removed. It had
  said "Removed" while the refresh token stayed on disk.
- **CC-212** `doctor --save` refuses in oauth mode, and under an active
  profile that overrides the site, email or token, naming the variables that
  win. It had written top-level values that nothing reads, then said "Saved."
- **CC-213** `jira_list_statuses` refuses a `projectId` that is not a
  numeric id. The description asked for the number, but a project key went
  to `/statuses/search` as-is, and the result came back labelled with the
  key.
- **CC-214** `jira_get_bulk_status` says `processedCount` counts the
  issues that succeeded, and that COMPLETE can carry failures. The wire's
  `processedAccessibleIssues` holds only successes, and a partial failure
  ends COMPLETE. The description had pointed the model at FAILED or DEAD
  tasks, so a COMPLETE task read as a clean run.
- **CC-215** The bulk delete and bulk edit issue lists are trimmed in
  validation. The plan had echoed `" PROJ-1"` while apply sent `PROJ-1`,
  and an all-blank entry passed validation.
- **CC-216** The site's tier cards count the tools the manifest holds. They
  still said 27 reads, 22 writes and 6 irreversible after phases 9–12 took
  the surface to 28/22/8, and nothing checked them.
- **CC-217** The README generator, the live-gate driver and the fake Jira
  compare real paths when they decide whether they were run directly. Run
  through a symlink, the generator's `--check` had exited 0 without
  checking anything.
- **CC-218** `server.json` declares no computed default as a literal. It
  gave `JIRA_OAUTH_TOKEN_FILE` the default `<config dir>/oauth.json`, and a
  registry client that pre-fills defaults would have set that placeholder
  as the real path.
- **CC-219** `verify-live` refuses `--irreversible` without `--write` (the
  residue purge keeps its own route), and its banner announces the delete
  phase from the same predicate the phase runs on. It had promised a delete
  phase under `--keep` and with `--irreversible` alone, then ran none.
- **CC-220** `jira_get_bulk_status` tells the model to compare
  `processedCount` with `totalIssueCount`, and that a count Jira did not
  report is absent rather than 0. The mapper never invents a zero, and the
  description had said only "check failedCount", which a terse body leaves
  out.
- **CC-221** A write Jira answered 2xx whose body was then lost (the
  CC-205 `ambiguous_write`) is recorded for search reconcile like any other
  applied write. The server told the model the write had landed and to
  search for it, while the registry treated it as a rejection.
- **CC-222** Markdown emphasis wraps the text inside its whitespace: strong
  `Note: ` renders `**Note:** `, and whitespace alone carries no emphasis.
  `**Note: **rest` had come back as a stray star and the wrong italics
  (CC-191 flanking).
- **CC-223** A list item keeps its children in document order on both paths;
  on the markdown path a paragraph after a nested list opens with a blank
  continuation line. The paragraph had been hoisted above the nested list.
- **CC-224** An unknown node is escaped on the markdown path like a known one:
  its text is markdown-escaped and its placeholder renders `\[type\]`. Both
  were emitted raw, so tenant text could forge a link (the CC-147 class).
- **CC-225** A table cell renders flat on the markdown path, as on the text
  path: a heading drops its `#`, and a row opening with a list marker is
  escaped. `# H | - x` had come back as a heading swallowing the whole row.
- **CC-226** A link href containing a backtick takes the `<…>` form. In the
  bare form the closer scan stepped into a code span opened in the href and
  swallowed the `)`, so the link was lost.
- **CC-227** Marked text over a line break is marked line by line
  (`` `a` `` / `` `- b` ``). The reader parses one line at a time: `**a\nb**`
  came back as literal stars, and a code span got a block-start escape
  planted inside it.
- **CC-228** A list continuation line drops only its item's own indent, so
  spaces after a hardBreak survive the round trip. `line.trim()` had
  removed them.
- **CC-229** A downloaded name is one the upload side accepts unchanged:
  leading dots and whitespace are stripped together, and trailing whitespace
  of any kind goes. `. .env` had become ` .env` (refused), and ` .. a` had
  become ` a`, which uploads as a different name.
- **CC-230** A `JIRA_OAUTH_GATEWAY_ORIGIN` whose host is loopback, private,
  link-local or a metadata address is refused by the OAuth resolver before
  anything is sent, naming that variable. It had passed the allowlist check,
  and every call died in the request layer with advice about `JIRA_SITE`.
- **CC-231** A `JIRA_ALLOWED_HOSTS` regex without both `^` and `$` is a
  startup error naming the entry and its anchored form. Startup had silently
  anchored it, and every request then threw "not anchored".
- **CC-232** A task item keeps its children in document order, as a list
  item does (CC-223). Text after a nested list becomes a continuation line
  after it, preceded by a blank line on the markdown path. It had been
  collapsed into the box line above the nested list.
- **CC-233** A `JIRA_SITE` host that is loopback, private, link-local or
  internal (`10.0.0.5`, `localhost`, `jira.internal`) is a startup error
  (`host_blocked`) even when it is in `JIRA_ALLOWED_HOSTS`. It had started
  cleanly, and every request was then refused by the blocklist.
- **CC-234** The HTTP session cap counts initialize requests still in
  flight, so a parallel burst cannot open more than `HTTP_MAX_SESSIONS`.
  The check had counted only registered sessions, which register two awaits
  later, so every request in a burst passed it.
- **CC-235** A session that registers after `close()` has begun is torn down
  as it registers. An initialize already past the `stopping` check had
  registered after close copied the session keys, and nothing ever closed it.
- **CC-236** A blank process-env value does not shadow the env file: the
  file's value loads, and a blank the file lacks is left as it was.
  `JIRA_API_TOKEN=""` had hidden a valid file token, and startup reported it
  as not set.
- **CC-237** `doctor --save` rewrites every assignment of a key, so the saved
  value is the one the next start reads. Only the first line had been
  rewritten, and a later duplicate (the one Node keeps) silently won.
- **CC-238** A non-JSON error body is redacted in full, then cut to 200
  characters. It had been cut first, so a secret straddling the cut left an
  unredactable prefix.
- **CC-239** `doctor --save` reads and merges the env file inside the env
  lock. It had read outside the lock, so an edit made between the read and
  the write was lost.
- **CC-240** Jira `errorMessages`/`errors` embedded in `JiraError.message` are
  scrubbed and capped at 300 characters, as `errors.ts` does. `http.ts` had
  embedded them uncapped.
- **CC-241** `@[ Alice Smith ]` resolves by trimmed exact match and shares one
  search with `@[Alice Smith]`; a whitespace-only `@[   ]` stays literal like
  `@[]`. The untrimmed compare had never matched exactly (an ambiguous
  refusal, or a lone partial match won), and a blank token hit a generic
  "non-empty query" error.
- **CC-242** Bulk-edit `priorityId`, `assigneeAccountId` and `fixVersionIds`
  are trimmed at the schema, so the plan echoes what apply sends. The plan
  had shown the padded values `api/bulk.ts` trimmed before sending.
- **CC-243** Bulk issue lists drop exact duplicates (after trim, first-seen
  order) before the 1000 cap and the count. Duplicates had inflated an
  irreversible plan's `issueCount` and used up the cap.
- **CC-244** Each HTTP session has its own recent-writes registry, and every
  tool call runs with its server's registry in scope, so `jira_search` only
  reconciles the writes of the session that searches. All sessions in the
  process had shared one ambient registry, so one client's writes widened
  another client's searches.
- **CC-245** `login --cloud-id` without `--site` picks the site by id alone.
  The environment's site (`JIRA_SITE`, or the profile's) was applied on top as
  a second filter, so a cloud id naming any other site of the grant was
  refused with "No accessible site matches". Both flags given together still
  both apply.
- **CC-246** A code callback whose `state` is not ours is answered 400 and
  ignored, and the login keeps waiting. Its code is still discarded unspent
  (CC-97), one stderr line explains the stale-tab case, and the timeout
  message counts the ignored callbacks. The login used to abort on it, so any
  page that navigated to the loopback listener could cancel every login the
  operator started (CC-144 had closed the same hole for error redirects only).
- **CC-247** A 429 from the token endpoint is advised by what was throttled.
  A throttled refresh says to retry the tool call, because the stored grant is
  intact. A throttled login exchange says to run `jira-mcp-ai login` again.
  The transport's text sent both to a new login, which throws away a valid
  authorization for a transient limit.
- **CC-248** `profileOf` trims the profile name as the token store's
  `profileKey` does. `login --profile " work "` stored the tokens under `work`
  but matched the site against the default profile's.
- **CC-249** The character-budget ladder trims the largest array at any depth
  under `data` (`data.project.components`, not only top-level rows), provided
  it holds at least half of the payload. The `_truncation` marker names its
  path in `field`. Only a top-level array was a candidate, so a result whose
  bulk sat one level down skipped straight to the string cut or the floor.
- **CC-250** Rung 3 caps every string leaf under `data` at one common length,
  found by binary search, and `field` names the longest. Only the single
  longest string was cut, so many medium strings (comment bodies, descriptions)
  that together broke the budget dropped the result to the floor.
- **CC-251** The `truncated` hint says not to follow `nextPageToken` or
  `nextStartAt` from a trimmed page — both skip the dropped rows — and to
  resume at `startAt` + rows received instead. It named only
  `nextPageToken`.
- **CC-252** `jira_get_changelog`'s description gives the tail offset as
  `startAt = max(0, total - maxResults)`. The bare difference is negative
  for a changelog shorter than one page, which the input schema rejects.
- **CC-253** `jira_list_fields` and `jira_list_link_types` say their result
  is complete unless a `truncated` hint is present. They said "always
  complete", which is false once the character budget trims the array, and a
  model told so would not look for the hint.

## Appended with the Data Center settings surface (2026-09-26, D106 stage 13.2)

- **CC-254** `JIRA_DEPLOYMENT=datacenter` is a startup error
  (`deployment_unavailable`, field `JIRA_DEPLOYMENT`) — even when every other
  finding is clean — unless `JIRA_DATACENTER_PREVIEW=true` (since stage 13.3,
  CC-269). It is
  reported alongside every other finding, and the settings, the PAT and the
  resolved host are still parsed, so doctor can check a prepared configuration.
- **CC-255** The deployment and the auth mode must agree: `pat` with `cloud`,
  and `datacenter` with `basic` or `oauth`, are startup errors
  (`auth_mode_deployment`, field `JIRA_AUTH_MODE`) — the products share no
  credential, and a guess would send one product's secret to the other's host.
  `pat` without `JIRA_PAT` is `missing_credential` naming `JIRA_PAT`, not the
  Basic-auth variables.
- **CC-256** A `JIRA_PAT` the active mode does not use is a `pat_ignored`
  warning and is still registered with the redactor. Under `pat`,
  `JIRA_TOKEN_EXPIRES` is `token_expires_ignored`, not parsed.
- **CC-257** Under `datacenter` the site's context path is kept as
  `HostRef.pathPrefix` (`https://jira.corp.example/jira/` → `/jira`, trailing
  slash dropped) and composes with the root: `…/jira/rest/api/2/issue/ABC-1`. A
  query or fragment is still stripped with `site_path_stripped`. On Cloud the
  same URL is still stripped (CC-27 unchanged).
- **CC-258** Under `datacenter` an `.atlassian.net` host is refused
  (`host_deployment_mismatch`, field `JIRA_DEPLOYMENT`), and a dot-less name is
  never completed to `.atlassian.net` — it must be allowlisted as given, or it
  is `host_not_allowed`.
- **CC-259** A context path that contains a `rest` segment
  (`/rest/api/2`, `/jira/REST/api/latest`) is refused as `site_context_path`,
  because it would double the API root; `/restricted` is a real context path. A
  path the request builder's `assertApiPath` would reject (an escaped dot that
  survives URL parsing) is refused at startup with the same code.
- **CC-260** The PAT resolver sends `Authorization: Bearer <PAT>` to the site
  host and its context path. A requested profile — named per call or through
  `JIRA_ACTIVE_PROFILE` — is a `config` error rather than being answered with
  the default PAT; a missing PAT or host names `JIRA_PAT`.
- **CC-261** Under `pat` a leftover `JIRA_EMAIL`/`JIRA_API_TOKEN` pair never
  becomes the Basic credentials doctor sends, and doctor's host line shows the
  context path. (As written at stage 13.2 this case also said doctor fires no
  request under `datacenter`; stage 13.3 replaced that half with real Data
  Center probes — CC-266.)
- **CC-262** `doctor --save` is refused under `pat`: it writes an API token,
  which this mode never signs with.

## Appended with the Data Center read adapter (2026-09-26, D106/D107 stage 13.3)

- **CC-263** Under `datacenter` the registry lists exactly the tools the
  adapter serves; every other manifest tool is excluded with reason
  `deployment_unsupported`, and calling one answers `unsupported` naming Data
  Center with nothing sent. `jira_capabilities` carries
  `deployment: { product: "datacenter", verified: false, note }`; on Cloud the
  field is absent and nothing is excluded by the adapter step.
- **CC-264** The Data Center user projection is an allowlist: `name`, `key`,
  `displayName`, `active`. It recognises a user by a string `displayName` next
  to a string `name` or `key` and no `accountId`, so a project (`key` + `name`),
  a status or a version is not mistaken for one. Without it a DC user falls
  through the Cloud rule with `emailAddress` and `avatarUrls` intact.
- **CC-265** Every tool the adapter serves reaches only `/rest/api/2` or
  `/rest/agile/1.0`, returns users as `name`/`key` and never an email, avatar
  or invented `accountId`. `format: "markdown"` is refused as `validation`
  before any request. (Written at stage 13.3, when wiki markup still came back
  as Jira sent it; since 13.3b the known rich-text fields are flattened —
  CC-274.)
- **CC-266** Under `datacenter` doctor probes `identity`
  (`GET /rest/api/2/myself`, `name`/`key`) and `deployment`
  (`GET /rest/api/2/serverInfo`) with the PAT resolver — also while the preview
  flag is unset, so a site can be checked before the server is turned on — and
  skips `search` and `agile` by name. A site that reports `Cloud` fails the
  deployment probe; a `/myself` without `name` or `key` fails identity; a PAT is
  never sent while the deployment is `cloud`.
- **CC-267** `jira_search` on Data Center posts to `/rest/api/2/search` by
  `startAt` and hands the offset back as an opaque `dc1:<startAt>` cursor; the
  last page carries none. A cursor this server did not issue (`dc1:-1`,
  `dc1:01`, `dc2:5`, a Cloud token) is `validation` before any request, and
  `reconcileIssues` is refused rather than dropped.
- **CC-268** `/project` and `/status` answer whole arrays on Data Center, so
  `query`, `typeKey`, `searchString` and `statusCategory` are applied here and
  the result is one complete page; the status category `key` (`new`,
  `indeterminate`, `done`) maps to `TODO`/`IN_PROGRESS`/`DONE`. `orderBy`,
  `projectId` and status `expand` have no Data Center equivalent and are
  refused as `validation` before any request.
- **CC-269** `JIRA_DATACENTER_PREVIEW=true` turns `deployment_unavailable` into
  the warning `deployment_unverified` and the server starts; it does not excuse
  a wrong deployment/auth pairing. Set on Cloud it is
  `datacenter_preview_ignored`.
- **CC-270** `/myself` on Data Center (`GET /rest/api/2/myself`) returns
  `name`, `key`, `displayName`, `active`, `timeZone`, `locale`; a body with
  neither `name` nor `key` is `unexpected_shape`. `jira_get_myself` reports
  `name`/`key` and no `accountId`.

## Appended with the Data Center wiki flattener and collab reads (2026-09-26, stage 13.3b)

- **CC-271** `wikiToText` renders Jira wiki markup in `adfToText`'s
  conventions: headings as their text, `- ` / `1. ` lists with two-space
  nesting (a bullet list and a numbered one at the same depth are separate
  lists, and a blank line restarts numbering), `a | b` table rows (a link's own
  `|` inside a cell does not split it), `[text|url]` as its text, `[~name]` as
  `@name`, `!file.png!` as `[media: file.png]`, `{code:lang}` / `{noformat}` as
  a fence with the content verbatim, `{info}` / `{panel}` as `[panel:info]` /
  `[panel]` once per panel, `----` as `---`, `\\` as a line break and `\*` as
  a literal `*`.
- **CC-272** Text that only looks like markup is left alone: a mark is removed
  only when paired on one line with a non-word character or the line edge
  outside and a non-space inside (`2026-09-26`, `a*b*c`, `x - y - z`,
  `snake_case`, `Wow!Great!`, `what?? ok??` survive), an image needs a file
  extension or a URL, and an unknown `{macro}` stays visible. A non-string
  input is `''`.
- **CC-273** Hostile input stays bounded and total: an unclosed code block
  keeps its content, a line longer than `MAX_INLINE_LINE_CHARS` passes
  verbatim instead of being scanned, text carrying the private-use sentinel
  characters is not rewritten, and arbitrary strings never throw.
- **CC-274** On Data Center the known rich-text fields — `description`,
  `environment`, comment bodies, worklog comments — are flattened with
  `wikiToText`; any other string (a `summary` with asterisks, a custom text
  field whose id says nothing) is returned as sent. `raw: true` returns the
  markup as Jira sent it, and still projects users. Cloud reads never pass
  through the flattener.
- **CC-275** `jira_list_components` and `jira_list_versions` on Data Center
  read the `/project/{p}/components` and `/versions` arrays and apply `query`
  (name and description) and `status` here — an archived version is
  `archived`, not `released`; `jira_list_watchers` reads the same
  `/issue/{key}/watchers` route with DC users, and a withheld list stays
  `watchersVisible: false`.

## Appended with the Data Center fake and rehearsal (2026-09-28, stage 13.3b)

- **CC-290** `scripts/fake-jira.mjs --deployment datacenter` answers in Data
  Center's shape: the site sits under a context path (`/jira`), users are
  `name`/`key`/`displayName` with `emailAddress` and `avatarUrls` and no
  `accountId`, and the description, comment bodies and worklog comments are
  wiki-markup strings. A fake without the email could not show the server
  stripping it, and one at the host root could not catch a dropped context
  path — the rehearsal would be green for the wrong reason.
- **CC-291** The Data Center fake accepts only `Authorization: Bearer <PAT>`;
  no header, HTTP Basic (even the Cloud fake's valid credential), another
  scheme and a wrong token each get Data Center's 401
  (`X-Seraph-LoginReason: AUTHENTICATED_FAILED`) with the reason and scheme
  recorded. A fake that took any header would pass a server that sends Basic
  under `JIRA_AUTH_MODE=pat`.
- **CC-292** On the Data Center fake `/rest/api/3`, `/search/jql` and
  `/search/approximate-count`, any `accountId`/`accountIds` query, anything
  outside the context path and any route the adapter does not call answer 404
  and are recorded as unmatched with the reason. Otherwise a Cloud-only call
  the adapter should never make would be served and look fine.
- **CC-293** The Data Center fake's `POST /search` pages classically
  (`startAt`/`maxResults`/`total`, oldest first, no cursor), and a
  `nextPageToken` in the body is a 400 recorded as
  `cloud_cursor_on_classic_search`. A fake that paged by cursor would hide the
  `dc1:` translation going wrong.
- **CC-294** Cloud mode is untouched by the Data Center mode: the origin has no
  context path, v3 is served behind Basic, a PAT is a 401, and no Data Center
  bookkeeping appears on a Cloud record; an unknown deployment or a malformed
  context path is refused at start. Otherwise the Data Center twin could
  quietly break the Cloud rehearsal it sits beside.
- **CC-295** The Data Center rehearsal's leak check flags an `accountId`,
  `emailAddress` or `avatarUrls` key at any depth (any case) and an email
  address or `useravatar` URL inside any string, naming the path. A weaker
  check would call a result clean that still carries the identity the server
  promises to strip.
- **CC-296** The rehearsal's wire audit flags a request outside
  `<context>/rest/api/2` and `/rest/agile/1.0`, a Cloud-only or unmatched
  request, one outside the context path, a non-Bearer credential, an auth
  failure, a handler crash or a recorded violation — and every
  `DATACENTER_ROUTES` entry that was never called. Without the last, a tool
  that silently stopped calling its route would still pass.
- **CC-297** The rehearsal requires `tools/list` to equal `DATACENTER_TOOLS`
  in both directions, its plan calls each Data Center read exactly once and no
  write (D109: the served writes are listed but pinned by
  `src/tools/datacenter-write.test.ts`, not rehearsed), and the child's
  environment is built from nothing (a PAT Data Center preview, the rehearsal
  host allowlisted, no `JIRA_EMAIL`/`JIRA_API_TOKEN`/`JIRA_WRITE_MODE` from the
  parent). Otherwise an unlisted tool, an unrehearsed read, a write fired at
  the fake or a developer's Cloud credential would go unnoticed.

## Appended with the Data Center wiki writer (2026-09-28, stage 13.4a)

- **CC-276** `wikiFromAdf` writes the subset that `adfFromMarkdown` and
  `toAdf` emit: paragraphs (a hardBreak is a newline), `hn.` headings, `*` /
  `#` lists nested by repeated markers, `{code:lang}` blocks, `{quote}`,
  `----`, `||h||` / `|c|` tables, strong / em / strike / code / link marks.
  `wikiFromMarkdown` and `wikiFromText` are that writer over `adfFromMarkdown`
  and `toAdf`. Anything else would mean parsing markdown twice.
- **CC-277** Every wiki metacharacter `* _ - + ^ ~ ? { } [ ] | !` in text is
  written `\X` and `wikiToText` reads it back literally, so `*bold*`,
  `[label|url]`, `[~admin]`, `!x.png!` and `{color:red}` stay text. An escaped
  `\{quote}` is text to the reader too. Without that, tenant text would gain
  markup, links or images on Data Center.
- **CC-278** A line whose first non-space character would start `h1.`–`h6.`,
  `bq.` or a `#` list is written with that character as a numeric reference
  (`&#104;1.`, `&#35;`). The leading `*` / `-` of a list is a plain `\*` /
  `\-`. Otherwise a sentence could turn into a heading, quote or list.
- **CC-279** What a backslash cannot say is written `&#N;`: a backslash
  (`\\` is a line break), an `&` that would start an entity, an emoticon's `(`
  the `( ) P D` after a `:` and the `)` after a `;`, and U+2028/U+2029 plus the reader's
  sentinels U+E000/U+E001. Jira renders `:)` and `(y)` as images, and turns
  `\\` into a break.
- **CC-280** `wikiToText` decodes decimal and hex numeric references last, in
  one pass. It leaves named entities alone, and references to NUL, a surrogate
  or anything past U+10FFFF. So a decoded `#` is never re-read as markup, and
  a malformed reference stays text.
- **CC-281** C0/C1 control characters other than tab and newline are dropped,
  and `\r\n` / `\r` become `\n`. XML-based renderers reject them, and a bare CR
  would split lines differently on each side.
- **CC-282** strong / em / strike are written only where Jira's boundary rule
  renders them. There is no letter or digit outside, edge whitespace moves
  outside the mark, and there is no same-mark neighbour. Anywhere else the text
  stays and the mark is dropped. `{{code}}` is always written. A mark Jira
  would not render would leave stray `*` in the issue.
- **CC-283** A link keeps its target only if `unsafeHref` passes (CC-153's
  rule). A `javascript:` link keeps its label as plain text. In the URL,
  `[ ] | { } ! " < >`, whitespace and a leading `~` / `^` are percent-encoded;
  in the label `[ ] |` are references. Otherwise a label or URL could close the
  `[..|..]` token and inject a second link.
- **CC-284** A code body holding `{code}` is written in `{noformat}`. A body
  holding both closers gets a zero-width space after each closer's `{`, and a
  language outside `[\w+#.-]{1,32}` is dropped. The body is verbatim. Without
  this, a body could close its own block early and render the rest as markup.
- **CC-285** Lists nest by repeating the marker chain (`*#*`). Paragraphs in
  one item are joined with `\\`, a code block inside an item becomes
  `{{line}}` spans, content after a nested list opens a new item, an empty item
  is `* ` and `order` is not kept. Wiki list items are single lines, so there
  is no other way to keep the text.
- **CC-286** A mention is written as its display text (`@Ann Lee`, or `@` +
  id), escaped like any text, never as `[~id]`. A Cloud accountId is not a
  Data Center username, so `[~id]` would notify the wrong user or no one.
- **CC-287** Any node or mark outside the subset (panel, underline, a node
  with no type, nesting deeper than 64) throws a `validation` JiraError naming
  it, with a remediation. The name is sanitised and capped at 40 characters. A
  write must never silently drop content.
- **CC-288** Tables are written `||h||` / `|c|`. `[ ] |` inside a cell are
  references, and an empty cell is a space. Because the reader splits cells
  before reading escapes, a `\|` would still split the cell.
- **CC-289** `{quote}` does not nest: an inner quote is flattened into the
  outer one. An empty heading or quote writes nothing. The inner `{quote}`
  would close the outer one, and an empty `h1.` renders as a stray tag.
- **CC-299** Property: over generated documents rich in metacharacters,
  `wikiToText(wikiFromAdf(doc))` equals `adfToText(doc)`. Lines are trimmed,
  the gap after a list marker is collapsed, blank and fence lines and control
  characters are ignored, and tables are left out. A missed escape surfaces
  as text that changed on the way back.
- **CC-300** Property: once `\X` escapes and references are removed from
  `wikiFromText` output, no metacharacter, backslash, emoticon, line-leading
  block tag, CR or sentinel is left, and the text reads back unchanged. This is
  escape soundness over inputs no example thought of.
- **CC-301** Property: `wikiFromText` and `wikiFromMarkdown` never throw on
  any string. The Cloud builders' output is always inside the subset, so a
  model's text can never reach the validation error.

## Appended with the Data Center writes (2026-09-28, D109 stage 13.4b)

- **CC-298** On Data Center, `jira_get_issue`'s embedded
  `fields.comment.comments[].body` and `fields.worklog.worklogs[].comment` are
  flattened from wiki markup like the description, and the rehearsal's step
  check looks inside embedded comments too. Otherwise `[~jdoe]` or `*bold*`
  reaches the model inside the issue while the same comment read on its own is
  clean.
- **CC-302** Each of the seven served Data Center writes (create, update,
  transition, add/update comment, add worklog, link) sends exactly one
  non-GET request under `/rest/api/2/`, with no ADF anywhere in its body and
  its rich-text field (description, `update.comment[0].add.body`, comment
  `body`, worklog `comment`, link `comment.body`) rendered as wiki markup
  with metacharacters escaped. An ADF body on v2 is stored as literal JSON.
- **CC-303** On Data Center, markdown input is rendered to wiki (`## x` →
  `h2. x`, `**b**` → `*b*`, `` `c` `` → `{{c}}`), raw ADF input is rendered
  the same way, and an ADF node outside the writer's subset (`panel`) is a
  `validation` error naming the node before any request. A silent drop would
  lose content.
- **CC-304** Data Center writes refuse `assigneeAccountId` (and the port
  refuses `reporterAccountId`) with `validation` whose remediation shows
  `fields: { "assignee": { "name": "<username>" } }` — before any request.
  Users are by name on Data Center; an accountId would be ignored or rejected
  late. ~~`resolveMentions` with an `@[Name]` token is `unsupported`~~ —
  superseded by D112 (stage 13.6a): mentions now resolve on Data Center, see
  CC-323…CC-329.
- **CC-305** Comment and worklog writes on Data Center answer with the author
  projected like the reads (name as the identity, no email). A write result
  must not leak what the read projection hides.
- **CC-306** In plan mode a Data Center write reports the root-relative path
  and the wiki body the apply would send, and makes no call. The plan must
  show what will actually be stored, not the pre-render ADF.

## Appended with the Data Center user reads (2026-09-30, D110 stage 13.5a)

- **CC-307** `jira_search_users` on Data Center sends `GET
  /rest/api/2/user/search` with `username=<query>` and never Cloud's `query=`,
  and each row comes back as `{ name, key, displayName, active }`. Data
  Center ignores or rejects `query`, so a Cloud-shaped call finds nobody.
- **CC-308** On Data Center, `issue` or `project` switches the search to `GET
  /rest/api/2/user/assignable/search` with `issueKey=` or `project=`, and the
  issue wins when both are given (the same rule as on Cloud). Otherwise
  "assignable here" silently becomes "anyone".
- **CC-309** `includeEmail: true` on Data Center is a `validation` error before
  any request, and `includeEmail: false` is served. The Data Center user
  projection has no email field; honouring the flag silently would be a lie,
  and widening the projection is a separate decision.
- **CC-310** A Data Center user-search row that carries an `accountId`, or
  has neither `name` nor `key`, or is not an object is `unexpected_shape`, and
  no email from it reaches the error. Passing it through would put a
  Cloud-shaped or anonymous user in front of the model.
- **CC-311** `jira_list_project_roles` on Data Center reads the role map and
  `/role/{id}` on `/rest/api/2`. A user actor
  (`atlassian-user-role-actor`) comes back as `{ type, name, displayName }`,
  with no `accountId` and no avatar. A group actor is `{ type, displayName }`,
  as on Cloud. The Cloud path does not read `name`. Otherwise a role would
  list its people with no identity that a Data Center write accepts.
- **CC-312** The fake's Data Center `/user/search` answers `username=` with
  name/key rows and no `accountId`. It refuses Cloud's `query=` with a 400 and
  records a violation, and it requires `username`. Its assignable search
  requires a project or an issue. Its role detail names a user actor by
  `name`. The rehearsal's step check flags a user row or a user actor with no
  `name`. Otherwise a green rehearsal could hide a Cloud-shaped user call.

## Appended with the Data Center user writes (2026-09-30, D111 stage 13.5b)

- **CC-317** On Data Center, `jira_assign_issue` sends
  `PUT /rest/api/2/issue/{key}/assignee` with `{ "name": "<username>" }` and
  unassigns with `{ "name": null }`; `jira_add_watcher` sends
  `POST /rest/api/2/issue/{key}/watchers` with the username as a bare JSON
  string; `jira_remove_watcher` sends `DELETE .../watchers?username=<username>`
  with no body; the vote tools send `POST|DELETE /rest/api/2/issue/{key}/votes`
  with no body. An `accountId` key or a v3 path is ignored or rejected by a
  Data Center host.
- **CC-318** On Data Center, `accountId` on `jira_assign_issue`,
  `jira_add_watcher` and `jira_remove_watcher` is a `validation` error whose
  remediation says to pass `username`, before any request; the Data Center
  twins also refuse a username together with `unassign: true`, an assignment
  with neither, and a watcher write with no username. Data Center has no
  accountIds, so the call could never mean what it says.
- **CC-319** The Data Center results carry `username` (the assign result
  `username: null` on unassign) and no `accountId` key. A result must name the
  user in the identifier the host actually took.
- **CC-320** In plan mode the Data Center user writes report the
  root-relative path with the `{ "name": … }` body, the bare-string watcher
  body and the `{ username }` query the apply would send, and make no call; an
  `accountId` refused below the plan seam is still refused in plan mode.
- **CC-321** On Jira Cloud, `username` on `jira_assign_issue`,
  `jira_add_watcher` and `jira_remove_watcher` is a `validation` error before
  any request, with a remediation pointing at `jira_search_users`. Cloud
  ignores `name` since the GDPR migration; sending it would be a silent no-op
  or a 400.
- **CC-322** CC-22's exactly-one rule is extended: the assign schema takes
  exactly one of `accountId`, `username` and `unassign: true` (two of them are
  ambiguous, none is intentless), and the watcher schemas take exactly one of
  `accountId` and `username`. The deployment is unknown to the schema, so it
  enforces the shape and the adapter enforces the dialect.

## Appended with the Data Center mention resolution (2026-09-30, D112 stage 13.6a)

- **CC-323** On Data Center, `resolveMentions: true` with `format: "markdown"`
  resolves each `@[Name]` through `GET /rest/api/2/user/search?username=`
  (the v2 root, `username`, never `query`) and the write body carries the
  mention as `[~username]`; case-insensitive duplicates share one search and
  every rich-text field of the call resolves the same way. With
  `resolveMentions` off the token stays literal text, no search is made, and
  `mentions_skipped` is hinted, as on Cloud. A Data Center mention must notify
  the user the caller named, in the only form wiki markup has.
- **CC-324** A resolved Data Center username is written only when every
  character is a letter, a digit or one of `. _ - @ +` (1–255 characters).
  A username holding `]`, `|`, `[`, `{`, `}`, `~`, `\`, `*`, whitespace or a
  line break — or a matched user with no username at all — is a `validation`
  error whose remediation says to write the name as plain text, before any
  write; the check runs at resolution, when the node is tagged, and again
  when it is written. A username is refused, never rewritten: `]` or `|` would
  end or alias the link and inject markup, and a rewritten name would mention
  somebody else.
- **CC-325** In plan mode a Data Center write with `resolveMentions: true`
  makes the user-search GET (a read, CC-111) and reports the body with
  `[~username]` — the body the apply would send — and writes nothing. The plan
  must show the mention Jira will store, not the pre-render ADF.
- **CC-326** The D100 rules hold on Data Center unchanged: no match,
  inactive-only matches and ambiguity refuse the whole call with the Cloud
  texts (CC-106, CC-107, CC-113), the ambiguity remediation lists candidates as
  `displayName (username)`, a unique exact display-name match wins over
  partial ones, and more than 20 distinct names are refused before any search
  (CC-112). The two deployments must not disagree about who a name means.
- **CC-327** Only a mention built from a target the Data Center resolver
  produced in this process is written `[~username]`. A mention node in
  caller-supplied ADF (a raw `body`, a `fields` value) stays literal display
  text whatever its `attrs.id`, and so does a mention built from any other map
  — hand-made, copied, or a Cloud resolution — even with the same id and text.
  An arbitrary id written as a user link would let a caller notify, or inject
  markup as, anyone (CC-286 kept).
- **CC-328** Cloud mention resolution is unchanged: `CLOUD_API` keeps its own
  `resolveMentionNames` (`GET /rest/api/3/user/search?query=`, accountIds) and
  `adfFromMarkdown`, and a Cloud target passed through the Data Center parse
  still writes literal text. The Data Center twin must not leak into Cloud.
- **CC-329** The wiki writer writes a tagged mention as `[~username]`, as one
  token (so emphasis around it and word characters next to it do not break
  it) and inside `*…*` or other expressible marks; under a `code` or `link`
  mark, which cannot hold a user link, it falls back to literal text. The tag
  is a module-private symbol: tagging copies the tree (the input is not
  mutated), the tag does not survive JSON or `structuredClone`, and
  `wikiToText` reads `[~jdoe]` back as `@jdoe`. A forgeable tag would reopen
  CC-327.

## Appended with the Data Center admin and agile writes (2026-09-30, D113 stage 13.6b)

- **CC-330** On Data Center, `jira_create_component` / `jira_update_component`
  send `POST /rest/api/2/component` / `PUT /rest/api/2/component/{id}` and
  `jira_create_version` / `jira_update_version` send
  `POST /rest/api/2/version` / `PUT /rest/api/2/version/{id}`, each with the
  Cloud body fields unchanged (`project` key, numeric `projectId`,
  `YYYY-MM-DD` dates, plain-text descriptions sent as given);
  `jira_create_sprint`, `jira_start_sprint`, `jira_move_to_sprint` and
  `jira_move_to_backlog` send the Cloud request on `/rest/agile/1.0`. One
  request each, never a v3 path, never ADF. The two products share these
  routes and fields, so the only change is the root.
- **CC-331** On Data Center, `leadAccountId` on `jira_create_component` or
  `jira_update_component` is a `validation` error before any request, raised
  in the adapter (below the tools ring), with a remediation to drop it. Data
  Center has no accountIds; a component lead there is a username, which this
  server does not send yet.
- **CC-332** A Data Center component answer projects its lead in the Data
  Center user dialect (no email, no avatar, no accountId); version and sprint
  answers keep the same allowlist as on Cloud (`userStartDate` /
  `userReleaseDate` and `self` are dropped). A result must not leak what the
  Cloud projection would have dropped.
- **CC-333** In plan mode the Data Center admin and agile writes report the
  root-relative path and the body the apply would send, and make no call; a
  `leadAccountId` refused below the plan seam is still refused in plan mode.
- **CC-334** No served Data Center write has `writeTier: 'irreversible'`, and
  `jira_close_sprint` is not served (the port member throws `unsupported`,
  the registry excludes the tool). A closed sprint cannot be reopened, so it
  waits for a proven host with the deletes and bulk tools (D109, D113).

## Appended with the Data Center count, changelog and attachment reads (2026-09-30, D114 stage 13.6c)

The IDs between CC-334 and CC-340 are unused; the gap is deliberate.

- **CC-340** `jira_count` on Data Center sends `POST /rest/api/2/search` with
  `maxResults: 0` and answers `{ count: total, approximate: false }` with no
  `approximate` hint; on Cloud it still reads `/search/approximate-count` and
  answers `approximate: true` with the hint. The classic search total is the
  host's exact count, and labelling it an estimate — or an estimate exact —
  misleads the caller.
- **CC-341** A Data Center search answering a `total` that is missing, negative,
  fractional or not a number is `unexpected_shape`, never a count. Zero is a
  real answer; a guessed zero is not.
- **CC-342** `jira_get_changelog` on Data Center sends
  `GET /rest/api/2/issue/{key}?expand=changelog&fields=` and pages
  (`startAt`/`maxResults`, `nextStartAt`, `partial`) inside the embedded
  history, oldest first as on Cloud. History items pass through as Jira sent
  them, and the author takes the Data Center user projection. Data Center has
  no `/issue/{key}/changelog` route.
- **CC-343** When the embedded changelog holds fewer histories than its
  `total`, the result carries `incomplete: { reachableStartAt,
  reachableEndAt, total, note }`, the note starting `INCOMPLETE:`, and paging
  stops at the embedded window: `partial` is false and there is no
  `nextStartAt` past it, even for a `startAt` beyond it. A truncated history
  presented as complete is a wrong answer about what happened to an issue.
- **CC-344** A Data Center issue read with no `changelog` object, or with a
  non-array `histories`, is `unexpected_shape`, never an empty history.
- **CC-345** `jira_list_attachments` on Data Center sends
  `GET /rest/api/2/issue/{key}?fields=attachment`, drops the `self`,
  `content` and `thumbnail` URLs as on Cloud, and projects the author as
  `{ name, key, displayName }` — no email, avatar or accountId.
- **CC-346** A Data Center attachment author carrying an `accountId` is dropped
  rather than passed through; the Cloud list is unchanged — v3, no root
  override, the `{ accountId, displayName }` author.
- **CC-347** `jira_download_attachment`, `jira_upload_attachment`,
  `jira_list_filters`, `jira_get_filter` and `jira_get_create_meta` stay
  unserved on Data Center; the count, changelog and attachment list are
  served. The first two move bytes on routes never checked on Data Center; the
  last three depend on the Data Center release. *Amended by D115 (stage
  13.7a): `jira_list_filters` and `jira_get_filter` are served without
  `/filter/search` (CC-350…CC-357). Amended by D116 (stage 13.7b):
  `jira_get_create_meta` is served over the paged 8.4+ routes
  (CC-360…CC-365); only the download and the upload stay unserved.
  Amended by D117 (stage 13.8): `jira_download_attachment` is served over
  `/rest/api/2/attachment/{id}` and the `/secure/attachment` servlet
  (CC-370…CC-379); only `jira_upload_attachment` stays unserved, because no
  tool in the catalog removes an attachment, so an upload could not be undone
  by a served write (D109).*
- **CC-348** The fake's Data Center twin answers a `maxResults: 0` search with
  a positive `total` and no issues, embeds a changelog with a named DC author
  for `expand=changelog&fields=`, and returns attachment rows with a named DC
  author and a `content` URL for the server to strip.
- **CC-349** The rehearsal's step checks name an `approximate` count, a missing
  count, an empty history, a history author with no name, a whole history
  flagged `incomplete`, an empty attachment list, an attachment author with no
  name and an attachment that kept a `self`/`content`/`thumbnail` URL.

## Appended with the Data Center filters (2026-10-01, D115 stage 13.7a)

- **CC-350** `jira_list_filters` on Data Center sends one
  `GET /rest/api/2/filter/favourite` with no query — never `/filter/search`,
  which many Data Center releases lack — and the result carries
  `scope: { source: "favourites", note }`, the note starting `SCOPE:`: the
  list is the caller's favourite filters, not every filter they can see.
  `jira_get_filter` sends `GET /rest/api/2/filter/{id}`. Both project the owner
  as `{ name, key, displayName }` — no email, avatar or accountId.
- **CC-351** `filterName` is applied here on Data Center as a
  case-insensitive substring of the filter name, and echoed in the result as
  on Cloud; a blank `filterName` is refused at the schema, as on Cloud
  (CC-430).
- **CC-352** `maxResults` and `startAt` page the favourites here over the one
  response, with Cloud's paging semantics: `total` is the matched count,
  `partial` and `nextStartAt` say more rows remain, `stopReason` is
  `max_pages` or `exhausted`.
- **CC-353** `accountId` is refused on Data Center as `validation` before any
  request — Data Center has no accountIds, and ignoring the argument would
  answer a question that was not asked.
- **CC-354** A favourites answer that is not an array, a row that is not an
  object, or a filter body that is not an object is `unexpected_shape`, never
  an empty list.
- **CC-355** A Data Center filter owner carrying an `accountId` is dropped
  rather than passed through, and neither tool returns share permissions, edit
  permissions, subscriptions or the `viewUrl`/`searchUrl` URLs.
- **CC-356** On Cloud both tools are unchanged — `/filter/search` and
  `/filter/{id}` on v3 with the Cloud query, no `scope`, the
  `{ accountId, displayName }` owner.
- **CC-357** A filter name passed as `filterId` is refused on Data Center as
  `validation` before any request, as on Cloud; both tools are in
  `DATACENTER_TOOLS`.
- **CC-358** The fake's Data Center twin serves `/filter/favourite` and
  `/filter/{id}` with a named DC owner and share permissions for the server to
  strip, and answers `/filter/search` with a 404 recorded as a violation that
  the rehearsal names.
- **CC-359** The rehearsal's step checks name an empty favourites list, a
  filter row with no owner name, a list without `scope.source: "favourites"`,
  a single filter with no JQL or owner name, and a filter that kept its share
  permissions, edit permissions or subscriptions.

## Appended with the Data Center create metadata (2026-10-01, D116 stage 13.7b)

The last two IDs of the reserved block (the eighth and ninth after CC-360) are left unused; the gap is deliberate.

- **CC-360** `jira_get_create_meta` without `issueTypeId` on Data Center sends
  `GET /rest/api/2/issue/createmeta/{project}/issuetypes` with `startAt` and
  `maxResults`, reads the rows from `values`, and follows `isLast` to the next
  page; the result is the Cloud `choose_issue_type` shape.
- **CC-361** With `issueTypeId`, Data Center sends
  `GET /rest/api/2/issue/createmeta/{project}/issuetypes/{issueTypeId}` and
  answers the Cloud `create_screen` shape: `required`, `schema`, `operations`
  and `allowedValues` kept. No field carries a `defaultValue`, and a user-typed
  allowed value keeps its username only — no email, user key, avatar or
  accountId reaches the result.
- **CC-362** A 404 from either paged create-metadata route with no Jira error
  message is `unsupported`, naming Jira Data Center 8.4 or later; exactly one
  request is sent, and never to the legacy
  `/issue/createmeta?expand=projects.issuetypes.fields`, which Jira 9.0
  removed.
- **CC-363** A 404 carrying Jira's own messages stays `not_found` with the
  messages in the reason and the 8.4 floor in the remediation; any other
  failure (a 403, say) passes through with its own kind and no 8.4 hint.
- **CC-364** A Data Center create-metadata page without a `values` array —
  including a Cloud-shaped `issueTypes` or `fields` page — is
  `unexpected_shape`, never an empty list.
- **CC-365** On Cloud the create metadata is unchanged: v3, no root override,
  rows in `issueTypes`/`fields`, and a 404 is not re-aimed at a Data Center
  version floor.
- **CC-366** The fake's Data Center twin serves the two paged routes (both in
  `DATACENTER_ROUTES`) with rows in `values` and `isLast`, a reporter default
  that carries an email, and a 404 for an unknown issue type; the legacy
  `GET /issue/createmeta` answers 404 and records the violation
  `legacy_createmeta_removed_in_jira_9`, which the wire audit reports.
- **CC-367** The rehearsal calls the type list and, as a checked `also`, the
  create screen; its step checks name an empty type list, a screen flagged
  partial, an empty screen, a screen without `summary` required, a field that
  kept its `defaultValue`, and an unknown step.

## Appended with the Data Center attachment download (2026-10-01, D117 stage 13.8)

- **CC-370** `jira_download_attachment` on Data Center sends exactly two
  requests: `GET /rest/api/2/attachment/{id}` on the `v2` root, then
  `GET /secure/attachment/{id}/{filename}` on the `secure` root, as binary
  with no query. The bytes land in `JIRA_MEDIA_DIR` and the result has the
  Cloud shape, with the author in the Data Center projection (no email).
- **CC-371** The filename travels as exactly one `encodeURIComponent` segment
  (`../../etc/passwd`, `?`, `#`, `%` and `\` included) and is written to disk
  through `safeMediaName`, inside the media dir. An empty, dot-only or
  ill-formed-Unicode filename is `unexpected_shape` after the metadata request
  and before any byte request.
- **CC-372** A metadata `size` over the cap is `validation` with no byte
  request; bytes over the cap are refused even when the metadata
  under-reported the size, and nothing is written.
- **CC-373** A 404 on the metadata or the servlet is `not_found` and a 403 is
  `permission`, as on Cloud.
- **CC-374** The `content` URL in the metadata is never fetched, whether it
  names a foreign host, another path on the Jira host or the servlet itself;
  the byte route is always built from the id and the filename.
- **CC-375** Data Center never calls `/rest/api/3` or
  `/attachment/content/{id}`; the Cloud download is unchanged
  (`/attachment/content/{id}?redirect=false` on v3).
- **CC-376** With no media dir (no store, or a blank directory) the download is
  `config` naming `JIRA_MEDIA_DIR`, with no request sent.
- **CC-377** `DATACENTER_TOOLS` holds `jira_download_attachment` and not
  `jira_upload_attachment`; `DATACENTER_API.uploadAttachment` throws
  `unsupported`, and the Data Center download is not the Cloud function.
- **CC-378** `core/http.ts` composes the `secure` root under the context path
  (`https://host/jira/secure/attachment/…`), refuses any redirect on it
  (a login page or an object-storage host alike) as `config` after one
  request, and refuses a dot segment as `validation` before any request.
- **CC-379** The fake's Data Center twin serves the metadata and the servlet
  (both in `DATACENTER_ROUTES`), answers the servlet 404 unless the filename
  matches exactly, and answers `/rest/api/[23]/attachment/content/{id}` 404
  with the violation `cloud_attachment_content_on_datacenter`, which the wire
  audit names. The rehearsal downloads the seeded attachment into its own
  media dir, never uploads, and its checks name a file outside the media dir,
  a missing file and bytes that differ.

## Fifteenth defect hunt (2026-10-01, the Data Center preview, stages 13.3b–13.7)

- **CC-380** A pre-8.4 Data Center host answers a paged create-metadata route
  it does not have with the REST framework's own 404 body
  (`{"message":"null for uri: …","status-code":404}`), not an empty one. That
  `null for uri` text is not a Jira message: the 404 is `unsupported` naming
  Jira Data Center 8.4 or later, exactly as a bare 404 is (CC-362), never
  `not_found` asking to check the project key. Exactly one request is sent.

## Hardening wave (2026-10-02, deferred items)

- **CC-381** The OAuth refresh skew is capped at half the token's reported
  lifetime: a token whose `expires_in` is shorter than `TOKEN_REFRESH_SKEW_MS`
  is refreshed once and then reused, not refreshed on every call. A stored
  entry's lifetime is `expiresAt - obtainedAt`; with no usable lifetime the
  full skew applies.
- **CC-382** A damaged token-store entry fails only its own profile, as
  `config` naming the store, the profile and the field, with `login`/`logout`
  for that profile as the remedy. Other profiles read normally, `read()` lists
  the damaged keys, a `put` for another profile keeps the damaged raw entry, a
  `put` for the damaged profile replaces it, `remove` and `logout --all`
  remove it. File-level damage still blocks the whole store.
- **CC-383** `writeFileAtomic` fsyncs the parent directory after the rename
  (file fsync, rename, directory fsync, in that order); a directory that
  cannot be opened or fsynced (EINVAL and the like) does not fail the write.
- **CC-384** Text response bodies are read through a streaming cap,
  `MAX_TEXT_BODY_BYTES`: an over-cap JSON success is cancelled mid-stream and
  is `validation` (never parsed); an over-cap 2xx to an unsafe write is
  `ambiguous_write` saying it was applied and is not retried; an over-cap
  error body is dropped and the status still decides the kind.

## Hardening wave, tools (2026-10-02, deferred items)

Six items deferred by earlier defect hunts were re-checked against the code.
Two had already been fixed (`jira_list_statuses` refuses a non-numeric
`projectId`, CC-213; a task item keeps its children in document order,
CC-232); the two cases below are what remained to state or pin.

- **CC-396** The bulk delete and bulk edit `issues` property says the 1000 cap
  applies to distinct entries, and that exact repeats are dropped first and do
  not count. The advertised array has no `maxItems` (the dedupe runs before the
  cap, CC-243), while the prose had still said "at most 1000", which a list of
  1000 keys plus a repeat contradicts.
- **CC-397** A continuation call — the caller's own `nextPageToken` accepted —
  whose next, Jira-issued cursor expires mid-sweep restarts once from page one
  and reports `restarted`, so `pagination_restarted` tells the model to
  de-duplicate by issue id. Only a caller token refused on the first request
  fails fast (CC-01); this path had no test pinning it.

## Owner-decision sweep (2026-10-08, D118)

- **CC-398** Inside a `{quote}`, a code block whose body holds `{quote}` (any
  case) is written with a zero-width space after the `{`, as CC-284 does for
  `{code}`/`{noformat}`. Whether Jira's renderer lets the code macro shield the
  outer quote's closer has never been seen on a host; without the space a
  quoted snippet of wiki markup could end the quote early and spill the rest of
  the body out of it. Outside a quote the body stays verbatim.

## Sixteenth defect hunt (2026-10-09)

- **CC-399** The Data Center download refuses a 2xx from the
  `/secure/attachment` servlet that is not the file: a body whose length
  differs from the size the metadata stated, or an HTML body
  (`content-type: text/html`) for an attachment that is not itself HTML. Both
  are what a login page or an intercepting proxy answers with, and the servlet
  had been saving them under the attachment's name. The refusal is
  `unexpected_shape` and nothing is written; a size the metadata does not state
  is not compared. The size cap (CC-372) is checked first.
- **CC-400** On the OAuth path, a 2xx whose body is over
  `MAX_TEXT_BODY_BYTES` is refused instead of being handed on as an empty
  success. A token POST then fails as `auth` that says to run `login` again and
  never resends the request — the endpoint said yes, so a rotating refresh
  token has most likely been spent — rather than as a misleading
  `unexpected_shape` from the empty body. A GET fails as `validation`. Non-2xx
  bodies are still dropped to a snippet: the status decides those (CC-384).
- **CC-401** Inline code whose text is a macro name — `quote`, `color`,
  `code`, `noformat`, `panel`, `anchor`, followed by its end, `:` or `\}` — is
  written with that first letter as a numeric reference (`{{&#113;uote}}`):
  the second `{` of `{{` is the one bare `{` the writer emits, and with the
  text after it would spell the tag. The reader no longer strips a
  `{quote}`/`{color}` tag whose `{` follows another `{`, so a real Data Center
  description holding `{{quote}}` reads back as `quote` instead of nothing.
- **CC-402** The writer's check for an `&…;` that Jira would read as a
  character reference looks 40 characters ahead, not 10, so a named entity
  longer than eight letters (`&rightarrow;`, the 31-letter
  `&CounterClockwiseContourIntegral;`) is written as text like the short ones.

## Seventeenth defect hunt (2026-10-10)

- **CC-403** Bulk-edit `labels` and `fixVersionIds` drop exact duplicates
  (after trim, first-seen order kept, case not folded — labels are
  case-sensitive), as the issue list does (CC-243). The plan's `edits` then
  echoes the values apply sends instead of a repeat Jira would collapse.
- **CC-404** The shape backstop masks a credential parameter whose name
  carries a `_`/`-` separated prefix (`auth_token`, `x-api-token`,
  `db_password`), the `api_key`/`apiKey`, `id_token`, `oauth_token` and
  `session_token` families, and one that follows a `#` (OAuth's implicit flow
  returns `#access_token=`). `jql`, `key`, `id` and `token_type` stay
  workspace data.
- **CC-405** An `Authorization`/`Proxy-Authorization` echo with any scheme
  word (`Negotiate`, `Token`, `NTLM`…), not only Basic/Bearer/Digest, keeps the
  scheme and masks the credential after it. When the second word is prose,
  the first is checked as a scheme-less credential instead, so
  `Authorization: abc123 was rejected` still loses `abc123`.
- **CC-406** A registered secret is masked in every common percent-encoded
  spelling, not only `encodeURIComponent`'s: lowercase hex (`%2b%2f`) and
  form encoding (`+` for a space, `%28%29` for parentheses), each in either
  hex case.
- **CC-407** The HTTP transport reads the presented bearer token as the
  latin1 string Node makes of the header bytes, so a non-ASCII
  `JIRA_HTTP_TOKEN` a client sends as UTF-8 compares equal to its UTF-8
  encoding. It used to be re-encoded as UTF-8 a second time and was refused
  with 401 on every request.

## Eighteenth defect hunt (2026-10-10)

- **CC-408** An `invalid_origin` finding for `JIRA_OAUTH_AUTH_ORIGIN` or
  `JIRA_OAUTH_GATEWAY_ORIGIN` masks the userinfo however the value is
  spelt: `https:svc:pw@h`, `https:/svc:pw@h`, `https:\\svc:pw@h`, an
  upper-case scheme, another scheme, or none. The mask used to start at `//`
  and echoed every other form whole, password included. Only an http(s)
  scheme is kept in the echo.
- **CC-409** `jira-mcp-ai login` and `logout` refuse an error-severity
  settings finding, with the report, exit 2, before any socket or store
  write, as the server and `doctor` do. They used to run on the substituted
  default: a malformed `JIRA_OAUTH_REDIRECT_PORT` listened on the default
  port, and `JIRA_AUTH_MODE=oath` was reported as "basic". A missing
  `JIRA_SITE` (the grant names the site), client id or secret (named by
  their own message) or HTTP token (the server's) does not block.
- **CC-410** A list nested in an ordered item starts at the item's text
  column, not at the bare indent unit, so a paragraph or code block after the
  nested list stays in the ordered item on the way back. Under `1.` the
  sublist sat two columns in while the item's text sat three, and the reader
  handed the trailing block to the sublist's last item; under `10.` the two
  columns coincided and the markdown itself was ambiguous. Past the list
  cap (`MAX_LIST_INDENT_DEPTH`) no column is kept.
- **CC-411** The `truncated` hint tells a token-paged listing how to go on:
  `jira_search` takes no `startAt`, so with no `startAt` it retries with
  `maxResults` = rows received, or narrows `fields`. The hint said only
  "resume at `startAt` + rows received" (CC-251), which `jira_search`
  rejects as an unknown input.
- **CC-412** Adjacent code-marked text nodes with identical marks render as
  one code span. Two spans side by side fuse in markdown — `` `a` `` then
  `` `b` `` read back as the one span `` a``b `` — so the text changed on
  the round trip. The text path is unchanged; nodes whose marks differ stay
  separate.
- **CC-413** A link whose href ends in a backslash takes the angle-bracket
  form. In the bare form the backslash escaped the closing `)`, and the
  whole link came back as literal text.
- **CC-414** A list item whose first block is a code block puts its marker
  on a line of its own, with the fence below as continuation. On the marker
  line the reader opened no fence, so the code came back as literal
  backticks; the reader now drops the bare marker's empty paragraph when a
  fence follows it.

## Nineteenth defect hunt (2026-10-10)

- **CC-415** A `JIRA_TOKEN_EXPIRES` that is not on the calendar (`2026-02-30`,
  `2025-02-29`) is an `invalid_date`, as in CC-182. `Date.parse` rolled it
  over into a real date, so the expiry warning counted from the wrong day and
  `doctor --save` stored the value.
- **CC-416** A caller cancel that lands after the 2xx headers of an unsafe
  write is the CC-205 `ambiguous_write`: applied, do not send it again. It
  used to be the plain cancellation, whose "may or may not have been
  applied" invited a resend of a create that had already landed.
- **CC-417** A caller cancel of an unsafe write that never reached Jira — the
  signal was already aborted, the request was still queued for a host slot,
  or it was waiting out a 429 — says the write was not applied. It used to
  say "may or may not have been applied", which sent the caller to verify
  state that nothing had touched. A cancel during the fetch keeps that
  wording (CC-94).
- **CC-418** The CC-401 guard covers the panel macros too: inline code
  reading `info`, `note`, `tip` or `warning` (to its end, `:` or `\}`) is
  written with its first letter as a numeric reference. `{{note}}` was
  written as is, and Jira rendered `{` and then opened a note panel.
- **CC-419** Text after a closing `{code}` or `{noformat}` tag on the same
  line (`{noformat}ls{noformat} is the command`) is read as a line of its
  own below the fence, as Jira renders it. The reader dropped it.
- **CC-420** A table row splits on `|` past a `[` that no `]` follows, and
  past an escaped `\[` or `\|`. A stray bracket (`|[WIP task|done|`) used to
  hold the rest of the row in one cell, as if a link were open.

## Twentieth defect hunt (2026-10-10)

- **CC-421** A lone UTF-16 surrogate in a Jira-supplied filename becomes
  U+FFFD in the saved name, as the file system writes it. The download
  reported the lone surrogate with `renamed: false` while the file on disk
  held U+FFFD, and an upload of the reported name sent a different one.
- **CC-422** The Windows device-name guard runs after truncation too. An
  extensionless name whose cut ends on spaces (`nul` + 200 spaces + `x`)
  truncated to a bare `nul`, past the guard that had run before the cut.
- **CC-423** A `JIRA_MEDIA_DIR` at the file-system root (`/`, `C:\`) holds the
  files under it. The containment check appended a separator to a root that
  already ended in one, and no path starts with `//`, so every read and
  write was refused as "outside the media directory".
- **CC-424** A blank upload `contentType` (`'   '`) falls back to
  `application/octet-stream`. It passed the schema's `min(1)`, and `??` kept
  it, so the part went out with an empty `Content-Type` header.
- **CC-425** The permissive env-file warning prints the mode in four octal
  digits (`0004`, `0644`). A `0` was prefixed to the bare octal, so mode
  `0o004` read as `04`.
- **CC-426** An upload's plan_id is bound to the bytes the plan showed, not
  only to the arguments. The arguments name a file, so a file replaced
  between plan and apply was uploaded under the approved plan_id. The apply
  now refuses with `write_gated`, spends the id, and sends nothing.

## Twenty-first defect hunt (2026-10-11)

- **CC-427** A result whose bulk sits inside the one item truncation keeps
  (`jira_search` with `maxResults: 1` and comments or worklogs requested)
  drops rows from that inner list. Rung 2 tried only the enclosing
  `data.issues`, which cannot drop its only item, so the result went to rung
  3 (every comment body cut short) or to the floor (`data` deleted). Rung 2
  now keeps the first item and retries on the largest list inside it.
- **CC-428** A transition name that two available transitions share (a
  global "Close" to Won't Do and a local "Close" to Closed) is refused, with
  every candidate and its target status, instead of moving the issue to
  whichever one Jira listed first. An exact-case name beats a case-folded
  one, so `REOPEN` no longer resolves to an earlier `Reopen`.

## Owner-decision sweep (2026-10-11, D119)

- **CC-429** A mention name whose only case-insensitive exact matches are
  excluded accounts — inactive, or `accountType: "app"` (CC-113) — is refused
  instead of resolving to a lone active partial match: `@[User One]` no longer
  becomes "User Onederful" because the real User One left. The refusal names
  the cause and points at `jira_search_users`. An active exact match among
  excluded ones still wins, as before.

## Twenty-second defect hunt (2026-10-14)

- **CC-430** A whitespace-only narrowing argument on a list read — `query` on
  `jira_list_projects`, `jira_list_fields`, `jira_list_components` and
  `jira_list_versions`, `filterName` and `accountId` on `jira_list_filters` —
  is refused at the schema. It used to pass `.min(1)`, and the api layer then
  trimmed it to "no filter", so the read silently widened to everything while
  the result echoed the blank value as if the narrowing held:
  `accountId: "  "` listed every owner's filters. A padded value is trimmed at
  the schema too, so the echo names what was matched.

## Twenty-third defect hunt — CLI and Data Center (2026-10-14)

- **CC-470** `login` with a `JIRA_OAUTH_SCOPES` entry the authorize URL cannot
  carry (`read:jira-work offline_access`, space- rather than comma-separated,
  CC-169) is refused as configuration: one `--json` object, exit 2, nothing
  launched. The URL used to be built outside the flow's error handling, so the
  refusal escaped `run()` as a bare throw and `--json` printed nothing.
- **CC-471** `login --json` prints the authorize URL on stderr whether or not
  the opener reported success. `spawn` returns normally for a missing
  `xdg-open` and reports ENOENT only afterwards, so "opened" is a hope: a
  headless box used to get no URL anywhere and wait out the full timeout
  (CC-207 covered only `--no-browser`). stdout stays the one JSON object.
- **CC-472** `login` on Windows opens the browser through
  `rundll32 url.dll,FileProtocolHandler` instead of `cmd /c start`. The
  authorize URL has no space, so it reached cmd unquoted and cmd split it at
  the first `&`: the browser got a URL without `client_id`, `state` or the PKCE
  challenge, and the remaining query pieces ran as commands.
- **CC-473** The atomic write behind `.env` saves and the OAuth token store
  writes the temp file with `writeFileSync(fd, …)`, which loops until every
  byte is down. A single `writeSync` may return short on a nearly full volume,
  and its count was ignored: the truncated file was fsynced and renamed over
  the original, losing a just-rotated refresh token. The test spies `writeSync`
  to write one byte per call and checks the file reads back whole.
- **CC-490** On Data Center, `jira_list_components` and `jira_list_versions`
  honour `startAt` and `maxResults`. Both read one complete array and used to
  return every matching row from offset 0 as `exhausted`, so `startAt: 3`
  re-read rows the caller already had and `maxResults: 1` returned the whole
  catalogue. The matched rows are now windowed client-side with Cloud's paging
  semantics — `max_pages`, `partial` and `nextStartAt` when rows remain — as
  CC-352 does for the favourite filters.
- **CC-491** A blank entry in `jira_get_issue`'s `fields`, `expand` or
  `properties` is refused at the schema. `fields: [" "]` used to pass
  `.min(1)`; the api layer dropped it, so the read widened to every navigable
  field and the `fields_defaulted` hint stayed silent because the raw array
  was non-empty. Entries are trimmed at the schema, as CC-430 does for the
  list reads.
- **CC-492** `jira_update_issue` refuses a label named in both `labelsAdd`
  and `labelsRemove` (after trimming), naming the shared labels. It used to
  send `[{add:"a"},{remove:"a"}]`; Jira applies the ops in order, so the
  remove silently won and the plan showed it as an ordinary edit.
- **CC-493** The `issue` argument of the issue read, write, delete and collab
  tools is trimmed at the schema. The request already went to the trimmed key,
  but the result echoed the padded value — `{issue: " PROJ-1 "}` came back as
  `" PROJ-1 "` — while `jira_link_issues` echoed it trimmed. A blank key is
  still refused, now at the schema.

## Twenty-fourth defect hunt — core network/auth (2026-10-14)

- **CC-480** A `JIRA_SITE` with a mistyped scheme — `https:/mycompany.atlassian.net`,
  `https:\mycompany…`, `http:/…` — is refused as `site_malformed`. It is not
  `name://`, so it used to be prefixed into `https://https:/mycompany…`: the
  host became `https`, the dot-less name was completed to
  `https.atlassian.net`, the real host was demoted to a path stripped with
  only a warning, and the credentials went to somebody else's Cloud site.
- **CC-481** With the profile lock off, a call naming a profile that sets no
  site of its own goes to the top-level `JIRA_SITE`, as AUTH.md's per-field
  fallback says. The resolver used to hand it the host `loadSettings` had
  resolved — the ACTIVE profile's site — so profile B's email and token were
  signed to profile A's tenant, while `doctor` reported `JIRA_SITE`.
- **CC-482** An unsafe write that Jira answers 2xx with a body that is not
  JSON (a truncated or proxy-mangled reply) is `ambiguous_write`, not
  `unexpected_shape`: the change may have landed, so the error says it is
  unknown whether Jira applied it, was not retried, and to read the issue
  back before sending it again. A read keeps `unexpected_shape`.
- **CC-483** A regex entry in `JIRA_ALLOWED_HOSTS` is anchored as a whole at
  request time too, `^(?:…)$`, as `core/host.ts` already does at startup. An
  entry with a top-level alternation such as `/^jira\.a\.com|jira\.b\.com$/`
  used to anchor only its outer branches per request, so the media-host check
  admitted `jira.a.com.attacker.net` and `evil-jira.b.com`.
- **CC-484** A comma inside a slash-delimited regex entry of
  `JIRA_ALLOWED_HOSTS` no longer splits it: `/^jira\d{1,3}\.example\.com$/`
  is one entry. The list used to be split on every comma, so a quantifier
  turned one valid regex into two halves, each refused at startup as "not a
  valid host name" — fail-closed, but naming text the operator never wrote.
  An entry that opens with `/` and never closes stays whole and is refused by
  its own text.
- **CC-485** A `JIRA_SITE` the URL parser reads as IPv4 — a bare number
  (`12345` → `0.0.48.57`), a hex or octal form, a short dotted form (`10.1`) —
  is `site_malformed`, naming the text the operator wrote and suggesting the
  full `….atlassian.net` host. It used to surface as a `host_not_allowed` or
  `host_blocked` about an address nobody had typed. A dotted quad written as
  such is not reinterpreted and keeps the allowlist rules.

## Twenty-fifth defect hunt — search and attachments (2026-10-14)

- **CC-500** A whitespace-only `nextPageToken` on `jira_search` is refused at
  the schema. It used to pass `.min(1)`, and the api layer then trimmed it to
  "no cursor", so the call silently restarted at page 1 and returned rows the
  model had already seen as if they were the next page — the restart CC-01
  forbids for a caller-supplied cursor.
- **CC-501** A whitespace-only `jql` on `jira_search` and `jira_count` is
  refused at the schema. Data Center ran it as "every issue", so `jira_count`
  reported the site total as an exact count of a query nobody stated. The JQL
  is refined, not trimmed — a padded query is still sent verbatim.
- **CC-502** A hard link in `JIRA_MEDIA_DIR` is refused by
  `jira_upload_attachment`. `lstat` reports one as an ordinary file, so the
  CC-69/D65 symlink guard never fired: `ln ~/.ssh/id_rsa $JIRA_MEDIA_DIR/notes.txt`
  posted the key to Jira. Any file whose link count is above one is refused
  (its bytes may live outside the directory; copy the file in instead). The
  type, link-count and size checks and the read now share one descriptor
  opened with `O_NOFOLLOW`, closing the window in which a name checked as a
  regular file could be swapped for a symlink before `readFile` followed it.
- **CC-503** `contentType` on `jira_upload_attachment` must be a
  `type/subtype[; params]` mime type in printable ASCII. `Blob` turns any other
  type into `""`, and undici then sends `application/octet-stream`, so
  `contentType: "image/pngé"` was shown in the plan and recorded as
  octet-stream on apply. A blank value is now refused at the schema too; the
  CC-424 fallback in the api layer stays as the second lock.

## Twenty-sixth defect hunt — agile, bulk and worklogs (2026-10-14)

- **CC-520** An offsetless worklog `started` near a DST change takes the
  offset of its own side of the change. The wall clock was read as UTC and the
  zone's offset looked up at that provisional instant, which is off by the
  offset itself — so in Sydney `2026-10-03T17:00:00` (still +1000) was sent as
  `+1100` and logged an hour early, and the plan showed the same wrong string.
  The offset is now re-read at the corrected instant. A wall time inside a
  spring-forward gap moves forward by the gap; a repeated fall-back wall time
  takes the later occurrence.
- **CC-521** A bulk delete or edit submit answered 2xx without a usable
  `taskId` (an empty body, `{}`, a non-string or blank id) is
  `ambiguous_write`: the task was most likely enqueued, it was not retried, and
  the remediation says not to resend before checking. It used to be
  `unexpected_shape` with "Re-run the call", which would enqueue a second
  irreversible bulk operation over the same issues — the variant CC-482 left
  open, since an empty 2xx body never reaches the http layer's JSON check.
- **CC-522** A whitespace-only `jql` on `jira_get_sprint_issues` is refused at
  the schema, as CC-501 does for search. The api layer trims a blank filter
  away, so a read meant to narrow the sprint silently came back as every
  issue in it. Padded JQL still goes through verbatim.
- **CC-523** `projectKeyOrId` on `jira_list_boards` is trimmed and a blank
  value refused at the schema, as CC-430 does for the other list filters. It
  was sent verbatim: ` ABC` found no such project, and a whitespace-only value
  reached Jira as a filter nobody meant.
- **CC-524** A 403/404 from `jira_list_boards` with a `projectKeyOrId` keeps
  its kind and gains the CC-34 "or the Agile API is unavailable" advice, as
  on any id-bearing agile route. CC-34 treats `/board` as the root probe
  because it carries no id, but a project filter is one: an unknown or hidden
  project came back as `unsupported`, "Jira Software is not available to this
  account on this site", and sent the caller after a licence problem. The
  unfiltered list is still the root probe.

## Twenty-seventh defect hunt — core network/auth follow-ups (2026-10-14)

- **CC-530** A repeated `Retry-After` header, which reaches the client
  comma-joined (`5, 5`), honours the longest of its waits. `Date.parse` read
  that list as a date in 2001, so the wait became zero and the call fell back
  to a 0.5 s backoff, spending the retry budget while Jira was still
  throttling. A repeated HTTP-date is split before each day name; a value that
  is neither form (`0x10`, `1e3`, a mixed list) is unparseable and gets the
  ordinary backoff.
- **CC-531** An OAuth `expires_in` above 24 hours is capped at 24 hours
  (`MAX_TRUSTED_TOKEN_LIFETIME_S`); a smaller one is still used exactly as
  reported. Refresh is proactive only, so a lifetime too large ever to reach
  kept a dead access token in use until `login`, and `1e308` became
  `expiresAt: Infinity` — written to the token store as `null`, which the next
  read refused as damaged.

## Twenty-eighth defect hunt — comments, collab and transitions (2026-10-14)

- **CC-510** `jira_update_comment` without `visibility` keeps the restriction
  the comment carries. Jira reads a comment `PUT` that has no `visibility` as
  "public", so a body-only edit of a role- or group-restricted comment
  published it — and the tool told the model the restriction was "left as it
  is". The comment is now read first (a GET, so the plan shows what is kept)
  and its stored restriction resent; one the server cannot restate (no type,
  or neither value nor identifier) refuses the edit before the `PUT`.
  `visibility: null` lifts a restriction on purpose.

## Twenty-ninth defect hunt — markdown converter (2026-10-15)

- **CC-590** An ordered list renders inside nine digits on the markdown path.
  The reader takes an ordered marker of one to nine digits (`\d{1,9}`, as
  CommonMark does), so a list whose `attrs.order` was negative, or whose count
  ran past 999999999, came back as paragraph text instead of a list. The
  markdown path now clamps the start so every item number fits; the text path
  is never parsed back and keeps the tenant's numbers.
- **CC-591** A carriage return in tenant text is a line break, not a way out of
  the line. The reader folds `\r\n` and a bare `\r` into `\n` before splitting
  lines, but the renderer split on `\n` only, so a `\r` slipped past every
  per-line rule — the block-start escape, marks per line, the one-line
  heading, the item continuation indent: `**a\r- b**` came back as a stray
  star and a bullet list. The markdown path now folds both before it renders;
  the text path keeps the tenant's characters.
- Leads checked and rejected: the loopback HTTP transport (already covered by
  CC-114/116/117/139/164/209/234/407); a `\r` inside a code block (the fence is
  longer than any backtick run); a newline inside a status or mention attribute
  (already escaped). A property fuzz of the markdown fixed point (50 000 runs)
  and of the ADF subset round trip (20 000 runs) found nothing else.

## Thirtieth defect hunt — MCP result ring (2026-10-16)

- **CC-700** A log event whose every field is `undefined` omits `fields`. The
  logger counted keys, not values, so an optional field passed straight
  through (`{ status: maybeStatus }`) rendered `"fields":{}` — `JSON.stringify`
  drops the key but keeps the container — against the documented line shape,
  where `fields` is absent when empty. Defined fields next to an undefined one
  are unchanged.
- Leads checked and rejected: a whitespace-only per-call `profile` (trimmed to
  empty and refused as not configured, never the default profile); the log
  line's second redaction pass breaking JSON (fuzzed with quotes, backslashes
  and `\u` escapes beside cookie, authorization and userinfo shapes — every
  line parsed); an unredacted `cid` on the serialization fallback (every `cid`
  is minted by `newCorrelationId`); the telemetry error buckets. A property
  fuzz of the truncation ladder (30 000 runs: valid JSON, `json` mirrors
  `result`, within budget whenever `data` survives, exactly one `truncated`
  hint) found nothing else.

## Thirty-first defect hunt — filters, journal, recent writes and taint (2026-10-16)

- **CC-600** A component or version update echo that carries a description is
  branded untrusted. Both updates are partial, but Jira echoes the whole
  record, so a call that only renamed a component or released a version
  returned the description a tenant user wrote — unbranded, beside a list
  read of the same row that was branded. The echo now follows the sprint rule
  (CC-176): branded whenever it carries a description, and only then. A
  create echoes only what the caller sent and stays unbranded.
- Leads checked and rejected: `jira_list_boards` and the metadata lists
  (projects, fields, statuses, link types, users) are unbranded on purpose —
  TOOLS.md §Untrusted content names them metadata; the filter pair's mapper
  is an allowlist and its `filterName`/`accountId` are trimmed; the journal's
  serialized appends, rotation and 0600 mode; the recent-writes registry's
  skip of irreversible tiers and its leading-zero id canonicalization
  (CC-187); the taint fence's delimiter escape (CC-70).

## Thirty-second defect hunt — wiki writer (2026-10-16)

- **CC-800** A merged table cell keeps every later cell in its own column on
  the Data Center write path. Wiki markup has no `colspan` or `rowspan`, so the
  writer dropped both and wrote one cell per ADF cell: a header row
  `||A||B||C||` over a body row holding a two-column cell came back with `c`
  under `B`, and a cell spanning two rows pushed the next row's cells one
  column left. The writer now keeps the spanning cell's text in its first
  column and writes each column and row it covers as a blank cell of its kind
  (`|` or `||`). A span that is not an integer of 2 or more counts as 1; a
  `colspan` above 1000 is refused as a validation error instead of being
  padded out.
- Leads checked and rejected: an ordered list's `attrs.order` (wiki markup
  numbers from 1, documented in the writer's tests); a code block inside a
  list item losing its indent (documented); emoticon, entity and escape
  coverage (complete against the reader's rules).

## Thirty-third defect hunt — core settings, env lock and credentials (2026-10-16)

- **CC-760** A profile name is answered only from the profiles defined. The
  profile lookups indexed the record directly, so `constructor` (and every
  other `Object.prototype` member) resolved to an inherited value:
  `JIRA_ACTIVE_PROFILE=constructor` passed without `unknown_profile`, and a
  call naming that profile passed as configured and was signed with the
  default credentials. `profileOf` and the loader's active-profile lookup now
  read own keys only.
- **CC-761** A profile named `__proto__` is kept, and its API token is
  registered with the redactor. The profile name pattern admits it, and
  assigning that key re-parents the record instead of adding a profile, so
  the profile vanished and its token never reached the redactor. Profiles are
  now defined on the record, not assigned.
- **CC-762** An atomic write steps past a temp file name a killed run left
  behind. The temp name is the pid plus a per-process counter, and both
  repeat — a container's server is pid 1 on every start — so a run SIGKILLed
  between `open` and `rename` left `<target>.tmp-1-1`, and every later run's
  first write failed `EEXIST` until someone deleted it by hand; for the token
  store, a rotated refresh token was never saved. The writer now tries `-1`,
  `-2`, … (sixteen names) and leaves the leftover alone, since it may still be
  a live writer's.
- **CC-763** `JIRA_ACTIVE_PROFILE` under `JIRA_AUTH_MODE=pat` is a startup
  error (`profile_unsupported`). The PAT resolver refuses every profile, the
  active one included, so the server reported itself healthy and then failed
  every call it made.
- **CC-764** A `JIRA_TOKEN_EXPIRES` date-time without a zone is read as UTC,
  like a bare date. `Date.parse` read it in the host's local time, so
  `2027-01-31T12:00` named a different instant on each machine — the drift
  CC-142 closed for locale-shaped dates — and the expiry warning could land a
  day early or late.
- Leads checked and rejected: `T24:00` in `JIRA_TOKEN_EXPIRES` (ISO 8601's end
  of day, read as the next midnight); a whitespace-only per-call profile
  (refused as not configured); the `missing_credential` finding's `field`
  naming `JIRA_EMAIL` while the message names the profile variable (cosmetic);
  the env-lock refresh check-then-act window (an acknowledged residual).

## Thirty-fourth defect hunt — project and create-screen metadata (2026-10-16)

- **CC-820** A cascading select on the create screen keeps its child options.
  Jira sends a `cascadingselect` field's second-level options as
  `allowedValues[].children`, and the mapper kept only `id`, `value` and
  `name`, so `jira_get_create_meta` listed the parents and dropped every child
  id — a required cascading field could not be filled without guessing.
  Each allowed value now carries `children` (id, value, name) when Jira sends
  a non-empty list, on Cloud and Data Center alike; deeper nesting is ignored
  (Jira's cascades are two levels), and a non-array `children` is dropped.
- Leads checked and rejected: issue type descriptions in the create-screen
  listing are unbranded while `jira_get_project` brands them (CC-146) — the
  create-screen tool is metadata under TOOLS.md §Untrusted content and the
  descriptions are site-admin authored; the Data Center status-category
  lookup keyed by Jira's fixed `statusCategory.key`; the untrimmed `project`
  echo on the create-screen result (a label, never sent back); the Data
  Center 404 re-aim on a missing issue type, which stays scoped to that path.

## Thirty-fifth defect hunt — user search and mention resolution (2026-10-16)

- **CC-840** A mention lookup that never reached Jira is reported as what
  it is. When the caller had cancelled, or the call budget had run out,
  before a name's one search page was sent, the page loop returned an empty
  result. `resolveMentionNames` then refused the write with "No user matched
  the mention @[name]", which sends the model off to fix a spelling. It is
  now a non-retryable `transport` cancel or a `budget_exceeded` error, and
  both say that nothing was written. A full page that was read just as the
  budget ran out is still judged on its rows: a unique exact display-name
  match resolves.
- **CC-841** Mention searches run inside the tool call's budget. The write
  tools passed `resolveMentionNames` only the abort signal, so each of up to
  twenty user searches started its own `JIRA_CALL_BUDGET_MS` from
  `core/http.ts`. A slow directory could hold the call far past its budget
  before the write itself was even attempted. The call's `deadlineAt` and
  clock now reach every search, on Cloud and on Data Center.
- Leads checked and rejected:
  - A blank-only `issue` or `project` on `jira_search_users` falls back to
    the plain scope. The answer's `scope: "query"` says so.
  - The tool echoes the untrimmed `query`. This is cosmetic.
  - The `max_pages` note on an assignable search says more users exist. The
    window rule behind it is CC-201's, by design.
  - Empty `@[ ]` tokens never reach the resolver: `extractMentions` keeps
    them literal.

## Thirty-sixth defect hunt — Data Center wiki reader and OAuth (2026-10-16)

- **CC-740** A line past the inline cap still reads as text. `wikiToText`
  skips inline processing on a line longer than `MAX_INLINE_LINE_CHARS`, so
  the pairing regexes cannot go quadratic — but it skipped the linear steps
  too, and the writer's own spelling came back visible: a 10 000-character
  JSON line written by `wikiFromText` read back as `\{"a":\[1\]…` with `&#35;`
  for every line-leading `#`. Past the cap the reader now still undoes
  backslash escapes, `\\` line breaks and numeric references; only the mark
  pairing is skipped.
- **CC-741** A code block names its language wherever `language=` sits.
  Data Center accepts `{code:title=Bar.java|language=java}` as readily as
  `{code:language=java|title=Bar.java}`, but the reader only looked at the
  first parameter, so a title-first block lost its language. `languageOf`
  now takes a bare first parameter or a `language=` parameter at any
  position; a bare value after the first stays ignored, as Jira ignores it.
- **CC-742** A site name quoted in an OAuth refusal loses its C1 controls
  too. `safeLabel` said it treated untrusted text the way `env-lock.ts` does,
  but it dropped only C0 and DEL; U+0080–U+009F passed, and U+009B is a
  one-character CSI, so a site name from the accessible-resources response
  could still drive a terminal that honours 8-bit controls when `login`
  printed the candidate list. It now drops C1 as well, as `stripControl` in
  `login.ts` already did (CC-144).
- **CC-743** A request target the loopback listener cannot parse is refused,
  not fatal. The callback handler built `new URL(req.url, base)` unguarded;
  an absolute-form target is legal HTTP, and one whose host will not parse
  (`GET http://[/callback HTTP/1.1`) made it throw inside the request
  listener — an uncaught exception that killed `login` mid-flow. Any local
  process could end a login the operator was completing in the browser,
  the very thing CC-104 and CC-246 keep stray requests from doing. The
  listener now answers 400 and keeps waiting.
- Leads checked and rejected: a 200 000-run writer→reader round-trip fuzz
  over `wikiFromText`/`wikiToText` found no mismatch beyond CC-740/CC-741;
  `{anchor:x}` left visible and a list continuation after `\\` losing its
  indent are cosmetic; a huge `login --timeout` cannot overflow the timer
  (the clock clamps delays to 2^31−1 ms, only the printed duration is off);
  `dedupeSites` not normalizing a trailing slash is speculative (Atlassian
  site URLs carry none); `safeLabel` splitting a surrogate pair at its length
  cap is cosmetic; the token store keeps `__proto__`-named profiles as own
  data properties through parse, spread and rewrite (CC-170 holds).

## Thirty-seventh defect hunt — issue reads (2026-10-16)

- **CC-900** A classic list under an issue is cut to the window the caller
  asked for when the server ignores `startAt`/`maxResults`. Data Center's
  worklog route answers every worklog from offset 0, so `jira_get_worklogs`
  with `startAt: 20` returned the first rows again under the later offset,
  and a default read returned the whole list beside `maxResults: 20`. When the
  echoed `startAt` is below the one asked for, or more rows arrive than the
  page size, the rows are now sliced to `[startAt, startAt + maxResults)`, the
  server's `isLast` and `maxResults` are set aside, and `partial` /
  `nextStartAt` page through the rest as on Cloud. Comments and the Cloud
  changelog take the same path; Cloud honours the window, so nothing changes
  there. UNVERIFIED on a live Data Center host.
- Leads checked and rejected: `jira_get_transitions` returning the transition
  screen's `fields` unshaped (the tool never asks for them — only the
  transition write's CC-21 lookup does); a Cloud worklog whose `comment` is
  `null` coming back as an empty string (no information lost); issue
  `properties` passed through unshaped (app-written JSON, already under the
  untrusted brand); the Data Center changelog window arithmetic when `startAt`
  falls before or past the embedded block (D114, covered by its tests).

## Thirty-eighth defect hunt — the irreversible surface (2026-10-16)

Scope: `src/tools/issues-delete.ts` and the delete section (§13) of
`src/api/issues.ts`.

- **CC-860** A before-state excerpt never cuts through a surrogate pair.
  `excerpt` sliced comment bodies, worklog comments, component and version
  descriptions and sprint goals at 500 UTF-16 units. When an emoji or any
  other astral character straddled the cap, the plan put a lone high
  surrogate in front of the human approving the delete. JSON escapes it
  (`\ud83d`), but a client that re-encodes the text as strict UTF-8 refuses
  it, and that plan is the one response that must render. The cut now steps
  back one unit when it would land between the two halves, as
  `truncateName` already does for file names (CC-150). The `…` marker and
  `truncated: true` are unchanged.
- **CC-861** A restricted comment or worklog states its audience in the
  plan. The snapshot carried `jsdPublic` for a JSM internal comment, but
  dropped `visibility`. A comment visible only to the Administrators role
  therefore planned exactly like a public one, and the receipt, which is
  the only record left after a delete the changelog does not record, could
  not say who had been able to read it. Both snapshots now carry
  `visibility: {type, value}` when Jira reports a restriction. By
  construction the group `identifier` is not echoed, and a half-named
  restriction is omitted rather than guessed.
- Leads checked and rejected:
  - The `commentIdSegment` remediation says "the comment to edit" on the
    read and delete paths too. That is cosmetic.
  - A self-targeted `moveIssuesTo` or swap target is refused by `notSelf`
    only after the two before-state GETs. Nothing is written, so it costs
    reads only.
  - `subtaskCount: 0` when `fields.subtasks` is absent is documented
    (CC-87).
  - A worklog id that belongs to another issue is speculative. Its
    `issueId` cannot be compared with a caller key without another read, and
    there is no tenant evidence that Cloud serves it.
  - A plan with `deleteSubtasks: false` on an issue that has subtasks is
    certain to be refused at apply. The snapshot already shows both numbers,
    and Jira refuses before anything is lost.

## Thirty-ninth defect hunt — MCP registry and server (2026-10-16)

- **CC-880** A tool the deployment adapter cannot serve is excluded as
  `deployment_unsupported` even when its package is disabled. Package
  selection checked the adapter only inside an enabled package, so under
  `JIRA_DEPLOYMENT=datacenter` with `JIRA_TOOL_PACKAGES=core` a Data Center
  gap such as `jira_delete_version` was reported as `package_disabled`:
  `jira_capabilities` listed the wrong reason, and a call answered "enable the
  package in JIRA_TOOL_PACKAGES" — advice that could never bring the tool
  back. The backend reason now wins in a disabled package too, as D106 says it
  does everywhere; served tools there stay `package_disabled`.
- Leads checked and rejected: the journal's `issueKey` falling back to
  `result.data.key` for any write, not only a create (no write tool other
  than `jira_create_issue` returns a top-level `key`; deletes nest theirs
  under `before`); the plan notice prefixed onto an envelope whose render fell
  back to `ok: false` (still true — nothing was sent — and a plan's data is
  parsed JSON that cannot trip the fallback); a thrown `JiraError` in
  `recordingGate` (it carries `kind` and `httpStatus`, so CC-221 holds); the
  `reader` profile stripping writes from a package named beside it (the
  documented fail-safe direction).

## Fortieth defect hunt — stdio pipes, logger, clock and telemetry (2026-10-16)

- **CC-920** A closed stderr pipe no longer crashes the server. The logger
  wrapped `process.stderr.write` in `try`/`catch`, but a write to a pipe whose
  reader is gone does not throw: the `EPIPE` arrives as an `error` event, and
  with no listener that is an uncaught exception — exit 1 while stdout was
  still serving. The logger now attaches one no-op `error` listener to stderr
  before its first write; the line is lost, as the module always promised.
- **CC-921** A client that stops reading stdout is a `fatal` shutdown, not an
  uncaught `EPIPE`. The SDK's stdio transport listens for errors on stdin only,
  so a response written after the client closed its read end crashed the
  process with a non-JSON stack on stderr and no `shutdown` line. The stdio
  wiring now closes the server with reason `fatal` on a stdout `error`, and
  keeps that listener after the close, since a write queued before it can
  still fail.
- Leads checked and rejected: stdin ending while `connect` is still pending
  (the EOF listener is attached after `connect`, but with the SDK's real
  `connect` stdin's `end` cannot land in between — a real server on an empty
  stdin logs `stdin_eof` and exits 0); a `__proto__` error kind in the
  telemetry snapshot (kinds come from the closed `JiraErrorKind` set or
  `unknown`); the logger's fallback line skipping cid redaction (cids are
  minted internally); timer delays above 2^31−1 ms (already clamped);
  `newCorrelationId` widening on an out-of-contract rng (already clamped).

## Forty-first defect hunt — doctor (2026-10-16)

- **CC-960** The `doctor` token-expiry probe checks the date the way the
  loader does (`isIsoDate`), not with a bare `Date.parse`. That accepted a
  rolled-over `2027-02-30` (as 2027-03-02) or a US-order `01/02/2027` that the
  loader refuses (CC-142, CC-415), so the report printed an `[ ok ]` countdown
  directly above the `[FAIL]` for the same value.
- **CC-961** `doctor --save` with a blank expiry removes every
  `JIRA_TOKEN_EXPIRES` assignment in the target file. The answer is optional,
  so a blank one wrote no key and left the replaced token's date in place: the
  next `doctor` warned that the token just created had expired, or counted down
  to a date that belonged to another token.
- **CC-962** `doctor --save` refuses a `JIRA_SITE`, `JIRA_EMAIL` or
  `JIRA_API_TOKEN` that is set non-blank in the environment, does not come
  from the env file the run loaded, and differs from the new answer. The
  loader never overwrites a variable already present, so a token exported in
  the shell kept winning over the one just saved: "Saved." was printed and
  the next `doctor` still failed with the old token. A value equal to the
  answer, or one the loaded file set itself, is no conflict.
- **CC-963** With `JIRA_ENV_FILE` pointing at a missing file, the `doctor`
  env-file probe says it looked there only and that no other location is tried
  while the variable is set. It listed every candidate, the XDG and project
  `.env` too, although the loader never falls through from a missing explicit
  path; and with an injected environment it resolved the file itself, fell
  through, and reported an XDG file as "found" that no run would load.
- **CC-964** The `enqueued` hint of the bulk delete and edit tools names all
  four terminal statuses of a bulk task (COMPLETE, FAILED, CANCELLED, DEAD) and
  points at `failedCount`. It said to poll "until the task reports COMPLETE (or
  FAILED)", so a client that followed it looped forever on a task cancelled in
  the UI or marked DEAD, and read COMPLETE as "every issue succeeded" —
  `jira_get_bulk_status`'s own description says it does not.

## Forty-second defect hunt — issue writes (2026-10-16)

Scope: the eight issue write tools (`src/tools/issues-write.ts`) and their
builders, executors, time helpers and shapers in `src/api/issues.ts`.

- **CC-922** `utcOffsetMinutesForZone` reads years 0000–0099 as themselves.
  It handed the Intl wall-clock year to `Date.UTC`, which maps 0–99 to
  1900–1999, and Intl counts `0000` as `1 BC`. A `jira_add_worklog` with a
  `started` in such a year got an offset of decades and failed with
  "utcOffsetMinutes must be … within ±14 hours", naming an argument the caller
  never passed.
- Leads checked and rejected: the unbounded `said.join('; ')` in the stale
  transition reason (the same pattern as the agile and meta refusals, and
  `jiraMessages` carries the text anyway); the Data Center update refusing
  `assignee: null` (deliberate; the remediation names `{name}` and
  `jira_assign_issue`); label and extra-field key conflicts (already refused,
  CC-162/CC-492); `resolveTransitionId` matching an id before a name (ids are
  numeric, names are not); field errors missing from `jiraMessages` (`http.ts`
  keeps `field: value`); a link whose inward and outward issue are the same
  (Jira's own answer, passed through).

## Forty-third defect hunt — host resolution and error construction (2026-10-16)

- **CC-980** `resolveHost` and `isCanonicalCloudHost` refuse a DNS label
  longer than 63 characters (`site_malformed`), as the request-time
  `CANONICAL_JIRA_HOST` does. Their patterns had no length bound, so a
  64-character site name passed startup and doctor as a canonical Cloud host
  and then every call was refused with "not a Jira Cloud site and is not in
  the allowed-host list" — the CC-231 split between the startup and the
  request-time check, on the canonical path.
- **CC-981** An exact `JIRA_ALLOWED_HOSTS` entry, and the hostname
  `isAllowedHost` checks, lose one trailing FQDN dot, as `normalizeHost` does
  at request time. `compileAllowlist` refused `jira.example.com.` as "not a
  valid host name"; and in oauth mode a `JIRA_OAUTH_GATEWAY_ORIGIN` or
  `JIRA_OAUTH_AUTH_ORIGIN` written with the dot was appended to the effective
  allowlist as-is, so startup failed with an error blaming a
  `JIRA_ALLOWED_HOSTS` entry the operator never wrote.
- **CC-982** `bound()` in `core/errors.ts` cuts on a code-point boundary, as
  CC-860 does for delete excerpts. A Jira error message (≥ 300 chars), a
  non-JSON body snippet (≥ 200) or a wrapped native message with an emoji
  across the cut kept its lone high surrogate in `message` or `detail`, which
  strict JSON decoders in MCP clients refuse.
- Leads checked and rejected: regex allowlist entries matching
  case-insensitively while exact entries compare lowercase (every caller
  lowercases the hostname first, so both agree); a gateway origin with an
  explicit `:443` (`url.origin` drops it, so the origin compares equal to the
  one `buildRequestUrl` recomputes); `JIRA_SITE` with a trailing dot still
  refused as `site_malformed` (fails closed at startup with a clear message,
  never at a call); `errorFromResponse` not falling back to the HTTP status
  text (the reason always carries the status code); `isJiraError`'s
  structural branch for a cross-realm error (it demands a real `Error`, a
  catalog kind and a boolean `retryable`).

## Forty-fourth defect hunt — write gate (2026-10-16)

- **CC-1000** Applying a `plan_id` that the 64-plan bound
  (`MAX_OUTSTANDING_PLANS`) evicted is refused as `evicted`, with a
  `write_gated` message that names the bound and says nothing was sent. The
  store forgot an evicted id completely, so the apply was refused as
  `unknown` — "issued by an earlier process, already used, or never issued" —
  which sent an agent that planned a batch of more than 64 writes looking for
  a restart that never happened. The store keeps the evicted ids only (no
  binding), capped at `MAX_EVICTED_TOMBSTONES` = 256, and reports each one
  once; the next try is `unknown`, like any other spent id.
- Leads checked and rejected: `safe: true` requests passing the plan-mode
  seam as reads (only the search POSTs and doctor set it); a handler
  rewrapping `PlanCaptured` into a tool error (every api rewrapper passes a
  non-`JiraError` through); the profile changing between plan and apply (it
  is fixed per process); the fingerprint over zod-parsed args differing on
  defaults (both calls parse through the same schema); a plan showing only
  part of a multi-mutation tool (each api write issues a single mutation, and
  the seam captures the first); a large plan envelope truncated by the
  result ladder (the default budget fits a 1000-key bulk delete, rung 2 names
  the field it cut, the bulk before-state is capped at 20, and a dropped
  `plan_id` fails safe as `unknown`); `-0` against `0` in the fingerprint
  (canonicalized to the same JSON); a non-finite `maxOutstanding` (only
  injectable in tests); no import-time assertion that an irreversible tool is
  `destructiveHint` (all eight comply).

## Forty-fifth defect hunt — write gate, registry and ADF (2026-10-14)

- **CC-550** Under `JIRA_WRITE_MODE=plan` (the default) the `plan` hint no
  longer tells the model to re-invoke with `apply: true` and the `plan_id`.
  That call can never apply in plan mode — it only minted another plan with
  the same advice, an endless loop with nothing sent. The hint now says that an
  operator has to restart the server with `JIRA_WRITE_MODE=apply`, and that the
  tool must then be planned again, because the `plan_id` dies with the process.
  Under `apply` the hint still names the exact re-invocation.
- **CC-552** The plan fingerprint is taken before the handler runs, as the
  apply fingerprint always was. A handler that normalised its arguments in
  place (say, sorting an id list) used to make plan fingerprint the sorted
  list and apply the caller's order, so an apply with identical arguments was
  refused as drifted and burned its `plan_id`. No shipped handler does this
  today; the gate no longer depends on that.
- **CC-553** The plan fingerprint trims and lowercases `profile`, as
  `credentials.ts` does when it picks the tenant. A plan made with
  `profile: "EU"` and applied with `"eu"` targets the same site, yet was refused
  as drifted and burned its `plan_id`. Omitting the profile at plan and naming
  the active one at apply still counts as a change — that stays fail-safe.

## Forty-sixth defect hunt — users, meta and the result envelope (2026-10-14)

- **CC-560** A whitespace-only `issue` or `project` on `jira_search_users` is
  refused at the schema. The api layer trimmed it to "no scope", so a lookup
  the model meant to narrow to assignable users went to the plain
  `/user/search` and returned everyone matching the name — the CC-430
  widening, with only `scope: "query"` to say so. The api fallback stays for
  internal callers.
- **CC-561** `query` on `jira_search_users` is trimmed at the schema. The
  request already sent the trimmed text, but the result echoed the padded one.
- **CC-562** `project` on `jira_get_project` and `jira_get_create_meta`, and
  `issueTypeId` on the latter, are trimmed at the schema. The path was built
  from the trimmed segment, but the result echoed `" ABC "` — the CC-493
  echo, on the meta reads.
- **CC-563** The common string cap in the envelope's last truncation rung cuts
  at a code point, not a UTF-16 unit. One cap rarely lands on a character
  boundary in every leaf, so an emoji-heavy summary could be cut between the
  halves of a surrogate pair, and the lone high surrogate serialized as
  `\ud83d` — JSON that a strict UTF-8 client refuses to decode.
- **CC-564** The redactor masks a value by the key it sits under. The shape
  pass only recognized `name=value` and header lines in free text, so
  `{ "password": "…" }`, `{ "x-api-key": "…" }` or `{ "Authorization":
  "Token …" }` in a tool result or a plan preview kept the credential; only a
  log line was masked, by the second pass over its serialized JSON. A
  credential-named key (the parameter list, anchored) masks a non-empty string
  whole; a header key scrubs its value as the header line, so the scheme and
  prose under `cookie` survive. `nextPageToken` and `tokenFile` stay.
- **CC-565** URL userinfo is masked whole. The password stopped at its first
  `@`, so `https://bob:p@ss@host` kept `ss` in the line, and a token used as
  the whole userinfo (`https://<token>@host`, no colon) was not masked at all.
  The password now runs to the last `@` before the host; a colon-less userinfo
  of 16+ characters with a digit or an inner case change goes, while
  `ssh://git@github.com`, a plain service-account name and an `@` in a query
  stay.
- **CC-566** A credential parameter percent-encoded inside another parameter's
  value is masked — a login redirect's `os_destination=%2Fx%3Ftoken%3D…` or
  a `returnUrl` carrying `%23access_token%3D…`. The raw pass saw one harmless
  parameter. Only an encoded `?`, `&` or `#` starts a nested parameter, so an
  encoded JQL clause (`jql=project%3DPROJ`) stays.

## Forty-seventh defect hunt — HTTP transport (2026-10-16)

- **CC-1060** A POST body that starts with a UTF-8 byte order mark is read
  as the SDK reads it. The transport's own capped body read (CC-139) decoded
  with `Buffer#toString`, which keeps the BOM, so `JSON.parse` refused a body
  the SDK's reader — the one CC-139 replaced — accepted, and a client that
  writes one got a 400 parse error. The read now decodes with a
  `TextDecoder`, which drops it.
- **CC-1061** An initialize POST leaves the in-flight count (CC-234) as its
  session registers, not when its answer is out. While a registered session
  was still answering its initialize it counted twice — once in the session
  map, once in flight — so with 31 sessions registered, one of them still
  answering, the 32nd initialize got a 503 the cap did not call for.
  Leaving the count is idempotent, so the `finally` still covers an
  initialize that never registers.
- Leads checked and rejected: the body is read and parsed before the SDK's
  415 Content-Type check, so a `text/plain` body of invalid JSON gets a 400
  instead of a 415 (a refusal either way); a `charset` parameter other than
  UTF-8 (the SDK decodes UTF-8 regardless); an absolute-form request URL (the
  path gate sees the pathname); a trailing-dot `Host` or `Origin` (refused,
  the safe direction); a `null` `Origin` (refused); the sweeper deleting
  entries while it iterates the session map (safe for a `Map`); a session
  transport closed twice on DELETE (idempotent); a PUT without a session
  answered 400 instead of 405 (cosmetic); a hung handler keeping its session
  past the idle timeout (a busy session is connected, by design); `localhost`
  resolving to `::1` while the server binds `127.0.0.1` only (clients fall
  back to IPv4).

## Forty-eighth defect hunt — startup wiring and tool plumbing (2026-10-16)

- **CC-1020** `jira_capabilities` reports the host every request goes to as
  `site`: the resolved origin, with a Data Center context path. It reported
  the raw `JIRA_SITE`, so with `JIRA_ACTIVE_PROFILE` naming a profile that
  sets its own site it named the default site while every call went to the
  profile's — and named no site at all when only the profile set one. The
  composition root now hands the report `loadSettings().host`, the value
  `server_start` already logged.
- Leads checked and rejected: `fetchAll` has no guard against a server that
  echoes a `startAt` that does not advance, but `maxPages` bounds the loop and
  no Jira endpoint is known to do it; `guarded` and `rethrowUnexpected` keep a
  programming error a protocol error and a `JiraError` a tool result, as
  designed; `defineTool` and the core tools validate before they reach the
  network.

## Forty-ninth defect hunt — the OAuth login CLI (2026-10-16)

- **CC-1160** `login --cloud-id` that names a different site than
  `JIRA_OAUTH_CLOUD_ID` is refused with exit 2 before the listener starts or
  the browser opens. At call time the pin is checked against the stored
  cloudId (CC-165), so the flow used to report success and store a grant that
  the server then refused on every call. A `--cloud-id` that repeats the pin
  (after trimming) is still accepted.
- **CC-1161** `login --timeout` is capped at 2147483 seconds (about 24 days).
  Above that the system clock clamps the sleep to 2^31−1 ms, so the wait
  ended up to weeks before the requested length while the abandon message
  still named that length. This reverses the thirty-sixth hunt's "only the
  printed duration is off" rejection: the wait itself was shorter too.
- Leads checked and rejected:
  - Blank or padded `--profile` values normalize the same way in `profileKey`,
    `profileOf` and the token store.
  - `--site` alone under a pin needs no fix: `selectSite` filters by the pin
    first, so a contradicting site is already refused before anything is
    stored.
  - Usage errors under `--json` print prose to stderr with an empty stdout.
    This follows the usage-error convention, and exit 2 still says so.
  - `Number()` accepting `0x10` or `1e3` for `--timeout` is harmless.
  - A repeated option with the last value winning is the usual CLI behaviour.
  - `describeDuration` showing 89.5 minutes as "2 hours" is rounding.
  - `logout` normalizes profiles exactly as `login` stores them.

## Fiftieth defect hunt — the Gate C live driver (2026-10-16)

- **CC-1120** Every tool call `scripts/verify-live.mjs` makes hands the SDK
  its own ceiling as the request timeout, and that ceiling (130 s) sits above
  the server's default call budget (`JIRA_CALL_BUDGET_MS`, 120 s, retry waits
  included). The driver raced the call against a 90 s timer but passed the
  SDK no options, so the SDK's 60 s default fired first: under 429 backoff
  or a slow tenant an apply was cancelled on the server mid-flight, the claim
  failed as a "timeout" its own timer never raised, and an issue whose POST
  had already landed was not recorded for the delete phase.
- **CC-1121** `--purge` records a refused issue delete and carries on. The
  issue loop called `planAndApply`, which throws on an error envelope, so one
  issue the tenant would not delete (no delete permission, already gone)
  failed C33, skipped the sprint, component, version and media purges after
  it, and left the residue table listing issues deleted before the throw —
  a residue report as wrong as a clean one (CC-85). Issues now go through
  the same refuse-and-keep path as the other classes; a summary the gate did
  not write still throws before any delete (CC-84).
- Leads checked and rejected: `--confirm-site` does not expand a dot-less
  site to `.atlassian.net` as the server does, but both sides go through the
  same `siteHost`, so a mismatch refuses (the safe direction); every argument
  the driver sends matches `manifest.snapshot.json`; `readAllPages` reads the
  `paging` shape the list tools return; plan and apply always share one
  child (D14); the residue search passes no `reconcileIssues`, so an issue
  created seconds earlier could in principle lag the search index — not
  reproducible offline and not observed in the two live runs, left as is.

## Fifty-first defect hunt — the Gate C rehearsal and fixture recorder (2026-10-16)

- **CC-1100** `scripts/record-fixture.mjs` redacted people in bodies but not
  in percent-encoded URLs: a `user-search` capture wrote
  `query=<email>%40…` and a `self` link with `accountId=712020%3A…` to the
  fixture verbatim. Path segments and query values are now decoded, run
  through the same redaction as text, and re-encoded, so a URL carries the
  same placeholder as the body.
- **CC-1101** The recorder's leak check (`assertClean`) only knew the raw
  spelling of each secret, which is why CC-1100 went unseen. A string that is
  clean as written is checked again percent-decoded, and the refusal names
  the path with "(percent-decoded)".
- **CC-1102** `scripts/rehearse-live.mjs --pass A --pass Z` dropped the
  unknown `Z`, ran A, and reported green for a pass nobody ran. An unknown
  id now exits 2 before any pass starts, naming the valid ids.
- **CC-1103** Passes B, C and D judged a claim only when it was present
  (`c17 !== undefined && …`), so a missing claim read as a good one. That
  matters most in D, which expects exit 1: a driver that died before the
  create also exits 1. Pass G likewise ignored zero or two gate sprints. A
  missing claim, or the wrong sprint count, is now a failure. The script's
  entry point is guarded so the suite can judge each check directly.
- **CC-1104** The recorder's entry guard compared `argv[1]` to the module
  path verbatim. Node runs a symlinked script under its real path, so
  `node ./link.mjs` did nothing and exited 0. It now compares through
  realpath, as `rehearse-datacenter.mjs` does (CC-217).
- **CC-1105** The rehearsal read a driver killed by a signal as exit 1
  (`code ?? 1`), the very code pass D expects. A driver that timed out
  rejected instead, and `main()` reported the whole run as a set-up error
  (exit 2) with every later pass unrun. Both now resolve with an exit
  "code" that matches no expectation, so the pass fails and the run goes on.
  A timeout settles at once, without waiting for pipes a grandchild may hold.
- **CC-1106** The rehearsal's recording audit looked for the literal token,
  email, host and accountIds only. It now also catches their percent-encoded
  spellings and the base64 Basic credential.
- Leads checked and rejected:
  - The recorder's leak check matches project labels as substrings, but the
    redactor matches them on word boundaries. The check can refuse a
    recording the redactor would pass; that is the safe direction.
  - `assertClean` quotes the leaked value in its refusal. That output goes
    only to the operator's own terminal, and naming the value is how they
    find it.
  - The display-name sweep is case-sensitive. Jira echoes a name back with
    the case it was stored in, and no route here re-cases it.
  - A timed-out driver's server grandchild is not killed by name. It exits
    when its stdin closes with the driver.

## Fifty-second defect hunt — sprint and project-admin creates (2026-10-22)

- **CC-1220** A `jira_create_component` or `jira_create_version` answered 2xx
  with an echo that cannot be read — no body, a body that is not an object,
  or an object without `id` or `name` — is `ambiguous_write`. The record was
  most likely created and the request was not retried, so the remediation
  says to check `jira_list_components` or `jira_list_versions` before creating
  it again. It used to be `unexpected_shape` with the module's shared "Re-run
  the call" remediation, which reports an applied write as failed and asks
  for a second create — the CC-521 class on the project-admin writes. The
  reason still names the field that could not be read. Updates keep
  `unexpected_shape`: a partial PUT replays the same values.
- **CC-1221** A `jira_create_sprint` answered 2xx with an unreadable echo is
  `ambiguous_write` too, with a remediation naming `jira_list_sprints`. It
  was `unexpected_shape`, "report it. Retrying will not help." That said
  nothing about the sprint existing, and sprint names are not unique, so a
  caller who resent a corrected request got a second sprint on the board.
  The lenient echo of a start or close was already right: those writes are
  applied, so their echo is optional.
- Leads checked and rejected:
  - `jira_start_sprint` brands its result untrusted only when the echo
    carries a goal. A sprint name is a short label written by a board admin,
    the same policy CC-176 set for every echo.
  - The bulk issue list drops exact repeats but not key-versus-id or case
    aliases. Only Jira knows those (CC-243).
  - The sprint receipt converts the id with `Number()`. `agileId` accepts
    only digit strings, and the tools take ids past 2^53 out at the schema
    (CC-195).
  - The bulk edit wire shapes (labels, priority, assignee, fix versions,
    `selectedActions`) match the documented request.
  - Component, version and sprint deletes refuse a swap target equal to the
    record being deleted (CC-163), send `removeAndSwap` rather than the
    deprecated version `DELETE` (CC-122), and build their receipts from the
    validated inputs. The plan snapshots read the record and its counts in
    parallel, as documented.
  - `jira_update_component` and `jira_update_version` keep "Re-run the call"
    on an unreadable echo. Re-sending a partial PUT changes nothing more.

## Fifty-third defect hunt — the Data Center rehearsal and the fake's set-up (2026-10-22)

- **CC-1500** `scripts/fake-jira.mjs` reused any key and certificate already
  in its cert directory. The default directory is a fixed path under the OS
  temp dir, so it outlives the two-day certificate, and two days after the
  first run every handshake to the standalone fake failed on an expired
  certificate. A truncated certificate was reused the same way. A pair is
  now reused only while the certificate parses and has at least an hour
  left; otherwise it is regenerated.
- **CC-1501** `scripts/rehearse-datacenter.mjs` made its workdir before the
  `try` whose `finally` removes it. A set-up failure (no `openssl`) left a
  `jira-mcp-rehearse-dc-*` directory in the temp dir on every run. The set-up
  now runs inside the `try`.
- **CC-1502** In the same rehearsal, a server that would not start, a call
  that hung, or a result without `structuredContent` threw out of the run.
  `main()` reported that as a set-up error (exit 2) and dropped every
  finding gathered before it. A failure past set-up is now a
  `rehearsal aborted: …` finding, reported with the others, and exits 1.
  Exit 2 is left to what the header promises: no build, no `openssl`.
- **CC-1503** The fake read any media mode other than `always` or `auto` as
  `never`. A mistyped `mediaMode: 'Always'` in a rehearsal pass meant to
  prove the 303 hop would pass without taking it. `startFakeJira` and
  `setMediaMode` now refuse an unknown mode, like an unknown deployment
  (CC-294).
- Leads checked and rejected:
  - A request target starting with `//` is parsed by the fake as a
    host-relative URL, so its path is mis-recorded. It still matches no
    route, so it is flagged as unmatched: the verdict is right, only the
    recorded path is wrong.
  - `--port ''` starts the standalone fake on a random port. The origin it
    prints is the one to use, so nothing is misdirected.
  - The rehearsal runs no step check on the second search page. Page 2 is
    still checked for leaks, emptiness and overlap, and `jira_search` has
    no Data Center-specific promise beyond those.
  - The wrong-PAT phase does not audit the wire. It makes one call, and that
    call's auth failure is checked request by request.

## Fifty-fourth defect hunt — the redactor (2026-10-22)

- **CC-1300** A secret holding a lone UTF-16 surrogate registers. A token
  parsed from `"\udc00"` in a JSON response is a string `encodeURIComponent`
  throws on, and the throw came from rebuilding the needle list after the
  value was already recorded. So every later `addSecret` threw as well, and
  no secret registered after it was masked: a refresh token stored after a
  poisoned access token reached the log in the clear. The percent-encoded
  variants now encode the lone half as U+FFFD, the way `URLSearchParams`
  writes it; the raw and JSON-escaped variants are unchanged.
- **CC-1301** The walk marks an object it cannot read as `[UNREADABLE]`
  instead of throwing. Property getters were already guarded, but an array
  index getter, a proxy whose `ownKeys` or `getPrototypeOf` trap throws, a
  revoked proxy, and a `Date.prototype` object that is not a date all threw
  out of `redact`. The module promises never to throw, and the logger's
  fallback dropped every field of the line, not only the bad one. Now only
  that subtree is replaced and its siblings are redacted as usual.
- Leads checked and rejected:
  - An `Error`'s `cause` is not walked. It is non-enumerable, and the error
    model keeps the cause chain off every sink on purpose (`core/errors.ts`).
  - `token: abc123`, `"token":"abc123"` and `X-Api-Key: …` in free text keep
    their value. The shape pass covers what this server sends (the
    `Authorization` and cookie headers) and URL parameters; a parsed body is
    masked by key (CC-564), and journal lines carry metadata only.
  - camelCase keys such as `jiraApiToken` or `bearerToken` are not masked by
    key. The name must start the key or follow a `_`/`-` separator so that
    `nextPageToken` survives (CC-564); a registered value is still masked.
  - A numeric value under a credential key (`{ password: 12345678 }`) is
    kept. No credential Atlassian issues is a JSON number.
  - Two registered secrets overlapping in the text leave the tail of the
    second unmatched. That needs a line that already concatenates two
    credentials.
  - Keys that redact to the same placeholder collapse into one property.
    That loses data, never a secret.

## `jira_get_my_permissions` (D122, 2026-10-22)

One GET, `/rest/api/3/mypermissions`, so a model can ask "what may I do here?"
before a write. Four things the wire would get wrong are settled around it:

- **CC-1400** — the keys are validated before the wire: a blank key, a
  comma-joined list in one entry (`"BROWSE_PROJECTS,EDIT_ISSUES"`), an empty
  list, more than 50 keys, or a blank `issue`/`project` is refused with
  `validation` and no request is made. One key Jira does not know fails the
  whole call with 400, so a comma-joined entry would otherwise have surfaced as
  an unknown key; the remediation says "one key per array entry".
- **CC-1401** — a key Jira did not answer is listed under `unanswered`, never
  reported as `granted: false`. A missing answer is not a denial, and a model
  that read it as one would hold back a write the account may perform.
- **CC-1402** — keys Jira volunteers beyond the asked ones are dropped and the
  asked order is kept. Older Data Center builds ignore the key filter and
  answer the whole catalog; the adapter sees only what it asked for either way.
- **CC-1403** — `issue` wins over `project`, and only the most specific scope
  is sent: Jira resolves the pair itself, but a stale or mismatched project
  beside an issue would otherwise be an avoidable 404. A numeric reference
  goes as `issueId`/`projectId`, a key as `issueKey`/`projectKey`, and the
  result's `context` names the scope that was checked.

## Metadata cache (D123, 2026-10-22)

- **CC-1404** — the cache key carries the profile, so a `prod` fetch never
  answers a `staging` ask and a per-call profile gets its own entries. The
  registry applies the cache UNDER the profile wrapper for exactly this
  reason: the key sees `req.profile` as the handler sent it.
- **CC-1405** — an entry expires at exactly `ttlMs` after its fetch STARTED,
  not after it answered: a slow upstream must not stretch the window, and the
  expiry instant itself is a miss. The refreshed entry replaces the stale one
  rather than sitting beside it.
- **CC-1406** — a failed fetch is never stored. The error propagates and the
  next ask reaches the host, so a transient 5xx or a timeout cannot be
  replayed for five minutes.
- **CC-1407** — a hit is a deep copy of the stored body (and of the headers).
  The create-meta paging loops splice rows out of `values`; without the copy
  the second caller would see a shorter catalogue than the first.
- **CC-1408** — the whitelist is by path template, never by prefix:
  `/issue/{key}/transitions` depends on the issue's state, `/project/…` on
  the caller's visibility, `/myself` and `/mypermissions` on the credential,
  `/field/{id}/context` on a field's configuration — none is ever answered
  from memory. The create-meta routes match on `pathTemplate`, which the api
  ring always sets for them; the literal path alone does not match.
- **CC-1409** — `JIRA_META_CACHE_TTL_S=0` is the documented off switch and a
  legal value (the loader's range starts at 0, unlike `JIRA_MAX_PAGES`). With
  TTL 0 `wrap` returns the seam itself: no wrapper, no store, nothing per
  call.
- **CC-1410** — the store is bounded (64 entries) and evicts the oldest first;
  a refresh moves its key to the back. A model paging through every project's
  create meta cannot grow the process without limit.
- **CC-1411** — the query is canonicalised into the key: sorted keys,
  `undefined` dropped (the client omits it from the wire too), values
  stringified. `{maxResults: 200, startAt: 0}` and `{startAt: 0,
  maxResults: 200}` are one entry; the next page is another.
- **CC-1412** — only a bodiless `GET` qualifies. `POST /field` creates a custom
  field and `POST /statuses` creates statuses; a method check by path alone
  would have cached their answers. A `GET` carrying a body, multipart or
  `accept: 'binary'` is forwarded untouched as well.
- **CC-1413** — a request whose signal is already aborted bypasses the cache
  and reaches the seam, which raises the caller's own `aborted` error. A hit
  would otherwise answer a call the client has already given up on.
- **CC-1414** — the cache sits under the gate seams. A plan-mode write that
  reads the catalogue before its first mutation warms the cache through the
  plan capture, and the apply call (or a later read tool) is answered from
  memory; a payload-guarded apply reads from memory the same way.
- **CC-1415** — the API root is part of the key: the Data Center `GET
  /rest/api/2/status` and the Cloud `GET /rest/api/3/status` are different
  catalogues and never alias.
- **CC-1416** — the schema a client lists is trimmed: `$schema` and the
  `±(2^53 − 1)` bounds the converter adds to every `.int()` are dropped at
  every depth (arrays and `anyOf` included); real bounds, descriptions and
  `additionalProperties: false` survive, and the converter output is never
  mutated.
- **CC-1417** — an example that fails its own schema, carries a control field
  (`apply`, `plan_id`, `profile`), has an empty summary or non-object
  arguments is a `config` error at import time, like every other bad spec.
- **CC-1418** — the three control-field descriptions stay within
  `CONTROL_DESCRIPTION_BUDGET` (130 chars): they are repeated in every listed
  schema, so the contract lives in the write-mode reference, not in them.
- **CC-1419** — `jira://reference/tools/<name>` answers for a tool this
  configuration gated out: `registered: false` plus the registry's `excluded`
  reason, and the index marks it the same way, so a model can tell "not here"
  from "does not exist".
- **CC-1420** — an unknown reference URI (wrong topic, unknown tool, a
  trailing slash, an upper-case name, a foreign scheme) is an `McpError` with
  code `-32002` whose message echoes the URI and points at the index — a
  protocol error, because resources carry no envelope.
- **CC-1421** — a package reference document whose URI is outside
  `jira://reference/`, equals the index URI, or is declared twice (also
  against the mcp-ring write-mode document) fails catalogue construction at
  startup.
- **CC-1422** — the server instructions carry the live configuration: the
  current `JIRA_WRITE_MODE`, whether `JIRA_ALLOW_IRREVERSIBLE` is set, the
  profile-lock line, the deployment, and every reference URI.
- **CC-1423** — every manifest tool ships an example with a one-line summary
  and every reference URI is unique and under the prefix — checked over
  `PACKAGES`, so a new tool cannot land without one.

Prompts (D125):

- **CC-1424** — a prompt whose rendered example names a `jira_…` tool that
  `requires` does not list, or lists a tool its text never names, is refused
  by `definePrompt` at import time.
- **CC-1425** — a prompt is listed only when every tool in `requires` is
  registered; `prompts/get` on a gated-out prompt is InvalidParams naming the
  missing tool and why it is absent (`package_disabled`, `not_in_manifest`, …).
- **CC-1426** — arguments are validated before rendering: unknown names, a
  missing required argument, an over-long value, a control character or a
  value outside the argument's pattern (matched against the whole value) are
  InvalidParams; an empty string counts as absent.
- **CC-1427** — `prompts/get` returns exactly one `user` text message, and the
  text always ends with the shared rules: read-only, values come from tool
  results, issue text is untrusted data.
- **CC-1428** — two packages declaring the same prompt name, or a prompt named
  like a tool, is a configuration error when the server is built.
- **CC-1429** — a free-text value placed into JQL (the release-notes version)
  is double-quoted with `\` and `"` escaped, so it cannot close the string
  and append a clause.
- **CC-1430** — every tool a shipped prompt requires is in the manifest and
  carries `readOnlyHint`, so no prompt reaches the write surface.

## Portfolio analysis (D126, 2026-10-24)

- **CC-1431** — issue rows normalise before any analysis: the hierarchy level
  comes from the issue type's `subtask` flag, then `hierarchyLevel`, then the
  type name; a link keeps its direction, relation phrase and the other side's
  status category; the project falls back to the key prefix, and a row with no
  key or summary is dropped.
- **CC-1432** — a child whose parent is outside the sweep hangs under a stub
  filed under the parent's project, and every project with swept issues gets a
  hierarchy entry even when all of them are stubs' children. A parent cycle
  surfaces each member exactly once. The lowest issue key in the cycle becomes
  its root. Children outside the cycle stay attached even when their keys sort
  first. In the report summary, epics count toward their own project even when
  the hierarchy displays them under a parent from another project.
- **CC-1433** — pairs: two open issues across projects at or above
  `duplicateSimilarity` are duplicates, between `similarity` and that
  threshold overlaps; an open issue like a finished one elsewhere is a reuse
  candidate and two finished issues are no finding. Same-project pairs only
  with `includeSameProject`; an epic never pairs with a story; an existing
  Duplicate link is reported as `linkedAs`. A summary under `MIN_TOKENS`
  terms is never paired. Pure numbers in any script and single Unicode code
  points do not count as terms. Mixed words such as `OAuth2` still count.
  The duplicate threshold is clamped to never sit below the loose one.
- **CC-1434** — a cross-project block is reported once, from the waiting side.
  A finished blocker still appears with `blockerDone: true` when only its
  outward link names the open issue. Same-project blocks and blocks whose
  waiting issue is done are excluded. The swept row's status category takes
  precedence on each side. If missing, use the category on the mirrored link
  regardless of which issue sorts first.
- **CC-1435** — hotspots are case-folded (`Payments` and `payments` are one),
  counted on open work only, and need two projects; the name shown is the first
  spelling in key order.
- **CC-1436** — each pair list stops at `MAX_PAIR_FINDINGS` and says so with
  `findingsCapped`; a term on more than a quarter of a sweep of 20 or more
  issues is ignored for pairing. A short summary contributes to that frequency
  even though it cannot form a pair. Row order and repeated rows do not change
  the result.
- **CC-1437** — tenant text cannot break the report: a summary with quotes,
  brackets, pipes, backticks or newlines stays inside its Mermaid label or table
  cell, and the code fences stay balanced.
- **CC-1438** — every section renders, an empty finding list says
  "_None found._", an incomplete sweep is flagged at the top, and a hierarchy
  diagram stops at `MAX_DIAGRAM_NODES` with a note naming how many issues are
  only in the outline. The findings map shares that limit. With one slot left
  it skips a pair of new issues but can still draw a link to a visible issue.
  The map limit does not remove findings from the tables.
- **CC-1439** — scope is validated before the wire: neither `projects` nor
  `jql`, both, or `updatedWithinDays` with `jql` is a `validation` error with
  nothing sent; project keys are upper-cased, de-duplicated and quoted.
- **CC-1440** — the sweep honours `maxIssues` and the page cap. Either cut sets
  `scope.partial: true`. The note in the result and the Markdown report counts
  the distinct issues analysed (`scope.issuesRead`), even when a page is short,
  empty or repeats issue keys. If the last page also needs trimming when the
  search is cancelled or runs out of time, the note and `scope.stopReason`
  preserve the interruption.
- **CC-1441** — a board lookup answered `permission` or `not_found` becomes a
  note and the sweep goes on; `unsupported` stops the lookups after the first
  project; any other failure (such as `auth`) fails the call.
- **CC-1442** — `jira_portfolio_analyze` sweeps once, looks boards up once per
  project, and brands its result untrusted.
- **CC-1443** — without `JIRA_REPORT_DIR` the report tool is refused as
  `config` before any Jira call (a bad scope still answers `validation`
  first); with it, the file name comes from the clock and the result carries
  the path and counts, never the document or Jira text.
- **CC-1444** — the report store never overwrites (a clash gets `-1`, `-2`,
  …), writes `0600`, and a missing directory is a `config` error.

## Rate-limit reasons (D127, 2026-10-24)

- **CC-1445** — `parseRateLimit` keeps only the four documented
  `RateLimit-Reason` values (case- and space-insensitive), marks the two quota
  reasons as `quota`, drops an unknown value, and answers
  `{ quota: false, nearLimit: false }` for no headers.
- **CC-1446** — `X-RateLimit-NearLimit: true` sets `nearLimit`; `Retry-After`
  wins over `X-RateLimit-Reset`; an ISO reset in the past is clamped to now;
  a numeric or junk reset is ignored.
- **CC-1447** — a quota 429 sends exactly one request, logs no `http_retry`,
  logs `rate_limited` with the reason and `waitS: 0`, and fails as
  `rate_limited` naming the reason and the reset instant.
- **CC-1448** — a burst 429 retries under the normal policy and logs its
  reason; a per-issue 429 that outlives the retry budget names the reason and
  tells the model to slow down on that issue.
- **CC-1449** — an unknown `RateLimit-Reason` reaches neither the error
  message nor the log.

## Rate-limit headroom (D128, 2026-10-24)

- **CC-1450** — a response that is neither a 429 nor near the limit leaves
  `Counters.rateLimit` absent.
- **CC-1451** — `nearLimit` follows the latest response; the last 429's
  instant, reason and reset survive the successful responses after it, and a
  later 429 replaces them whole.
- **CC-1452** — `core/http.ts` feeds every response to the headroom: a burst
  429 followed by a near-limit success reports both.
- **CC-1453** — the doctor summary line names "near the rate limit" and the
  last 429 with its reason and reset.

## Identity cache (D129, 2026-10-24)

- **CC-1454** — a repeat `GET /user/search` with the same query is answered
  from memory; a different query is its own entry; assignable-user search is
  never cached.
- **CC-1455** — an identity entry lives `min(JIRA_META_CACHE_TTL_S, 300 s)`:
  a day-long knob still expires it at five minutes while the catalogues keep
  their day, and a knob below the ceiling applies as it is.

## Claude Code hints (D130, 2026-10-24)

- **CC-1456** — only an irreversible-tier tool declares
  `anthropic/requiresUserInteraction: true`; standard writes and reads carry no
  hint.
- **CC-1457** — at the default `JIRA_MAX_RESULT_CHARS` (and anywhere up to
  45 904, where budget plus slack meets 50 000) no size hint is emitted.
- **CC-1458** — a raised budget declares `anthropic/maxResultSizeChars` =
  budget + 4 096 on every tool, irreversible ones keeping their prompt hint.
- **CC-1459** — the size hint never exceeds Claude Code's 500 000 ceiling.
- **CC-1460** — over the protocol, the delete fixture lists with the prompt
  hint and every other entry has no `_meta` at the default budget.

## Output schema (D131, 2026-10-24)

- **CC-1461** — every envelope shape the renderer emits validates against the
  advertised schema: success, failure, untrusted either way, budget and
  item-too-large truncation, the floor without `data`, and `null` data.
- **CC-1462** — the schema still rejects a non-envelope: no `ok`, a non-boolean
  `ok`, `_untrusted: false`, `hints` that is not an array.
- **CC-1463** — the schema stays a frozen, shallow object of at most 256
  serialized bytes, since every listed tool repeats it.
- **CC-1464** — over the protocol, every listed tool carries the schema, and
  the SDK client's per-call validation passes for a success and a failure.

## Plan diff and stale plans (D132, 2026-10-24)

- **CC-1465** — a plan for a tool with a plan context carries `data.diff`, is
  `_untrusted`, and only the context read leaves the process.
- **CC-1466** — an apply against an unchanged `updated` stamp writes once.
- **CC-1467** — a stamp that moved between plan and apply is refused as
  `write_gated`, sends no write, and spends the plan_id.
- **CC-1468** — a failed context read in plan mode still issues the plan,
  without a diff or taint; in apply mode the same failure is returned and the
  plan_id stays outstanding.
- **CC-1469** — a plan bound to no version applies without a stale check.
- **CC-1470** — a plan context that issues a mutation is refused by the
  read-only seam before the network; the plan is issued without a diff.
- **CC-1471** — a handler that refuses locally costs no context read.
- **CC-1472** — `compactValue` keeps scalars and turns absent values into null.
- **CC-1473** — long text is cut at 200 characters, lists at 20 entries with a
  "… N more" marker.
- **CC-1474** — users compact to `{ accountId, displayName }`, options and
  priorities to their name, issues to their key, ADF to its words.
- **CC-1475** — `jira_update_issue` reports one row per touched system or
  custom field and binds the `updated` stamp, in a single read.
- **CC-1476** — `labelsAdd`/`labelsRemove` show the label list the apply would
  leave.
- **CC-1477** — `jira_transition_issue` names the target status, not the
  transition id.
- **CC-1478** — an unresolvable transition is described as the caller wrote it;
  the handler still owns the refusal.
- **CC-1479** — `jira_assign_issue` diffs the live assignee for both assign and
  unassign.

## Board configuration (D133, 2026-10-27)

- **CC-1480** — a Scrum project board narrows to its filter id, project key and
  id, columns with their status ids and limits, constraint, estimation field and
  rank field.
- **CC-1481** — a Kanban board on a user location keeps no project key or id;
  a numeric filter id is returned as a string.
- **CC-1482** — a configuration with a missing, mismatched or unsafe board id
  is `unexpected_shape` naming `board.id`. An invalid `boardId` is refused
  before any request.
- **CC-1483** — an unknown or invisible board stays `not_found`.
- **CC-1484** — `jira_get_board_config` returns `{ board }` without the
  untrusted brand.

## Board backlog (D134, 2026-10-27)

- **CC-1485** — the backlog read sends the CC-03 default fields when none were
  named, and the caller's fields, JQL and offset trimmed but otherwise
  unchanged.
- **CC-1486** — a `boardId` that is not a Jira id is refused before any
  request.
- **CC-1487** — a backlog refusal (a kanban board without a backlog, 400)
  passes through as `validation`.
- **CC-1488** — `jira_get_backlog` returns the search-shaped rows with the
  board echo and the paging block, branded untrusted, and raises
  `fields_defaulted` when it chose the fields.

## Sprint edit (D135, 2026-10-27)

- **CC-1489** — `updateSprint` sends only the named fields, trimmed, as a
  partial `POST` with no `safe` flag; an empty goal is sent as `""` and clears
  it.
- **CC-1490** — an edit naming no field, an empty name, an empty date or a
  sprint id that is not one is refused before any request.
- **CC-1491** — Jira's 400 on a closed sprint passes through as `validation`;
  an applied edit whose echo is unreadable still succeeds, without `sprint`.
- **CC-1492** — `jira_update_sprint` is an idempotent `standard` write whose
  schema has no `state`, and a goal-bearing echo is branded untrusted.

## Rank (D136, 2026-10-27)

- **CC-1493** — `rankIssues` sends `PUT /issue/rank` with the trimmed issues in
  their given order, one anchor and the optional rank field id, with no `safe`
  flag; a 204 is `outcome: all`.
- **CC-1494** — no anchor, both anchors, an anchor inside the batch, or more
  than 50 issues is refused before any request ("Nothing was sent.").
- **CC-1495** — a 207 returns its non-2xx entries in `failed` (an entry with no
  status counts as failed, keyed by id when it has no key), `outcome: partial`,
  after exactly one request.
- **CC-1496** — a 207 with no readable `entries` is `outcome: unknown`; a 207
  whose entries are all 2xx is `outcome: all`.
- **CC-1497** — `jira_rank_issues` is an idempotent `standard` write; a failure
  entry carrying Jira's error text brands the result untrusted, a clean 204
  does not.

## Estimate (D137, 2026-10-27)

- **CC-1498** — `setEstimate` sends `PUT /issue/{key}/estimation` with the
  board id in the query and the value as a string (`5` → `"5"`), no `safe`
  flag, and returns Jira's `{fieldId, value}` echo.
- **CC-1499** — an empty issue, a negative number, an empty string or a
  non-numeric board id is refused before any request ("Nothing was sent.").
- **CC-1504** — a duration such as `1d 4h` is sent trimmed and verbatim; a
  bodiless answer still succeeds, without `fieldId` or `value`.
- **CC-1505** — `jira_set_estimate` is an idempotent `standard` write; its
  schema refuses a negative or missing value, and the echo is not branded
  untrusted.

## Priorities, resolutions and issue types (D138, 2026-10-27)

- **CC-1506** — `listPriorities` walks `GET /priority/search` page by page
  until `isLast`, normalising numeric ids and keeping `statusColor` and
  `isDefault`.
- **CC-1507** — `listResolutions` reads `GET /resolution/search` at the
  default page size of 50; a page without a `values` array is
  `unexpected_shape`, never an empty list.
- **CC-1508** — `listIssueTypes` keeps a team-managed type's project id as
  `scopeProjectId`, so two `Task` rows stay distinct; a body that is not an
  array is `unexpected_shape`.
- **CC-1509** — the metadata cache answers all three routes from memory, one
  entry per page of a paged catalogue.
- **CC-1510** — the three tools return their rows with `count` (and `paging`
  for the paged two), carry no hint and are never branded untrusted.

## Labels (D139, 2026-10-27)

- **CC-1511** — `listLabels` walks `GET /label` page by page; every entry
  must be a string, and a page holding anything else is `unexpected_shape`,
  never a silently shorter list.
- **CC-1512** — `filterLabels` trims the query and matches a substring
  case-insensitively; a blank query filters nothing (the tool schema refuses
  one before it gets here, CC-430).
- **CC-1513** — `jira_list_labels` returns the filtered `labels` with `count`,
  keeps the unfiltered `totalCount`, echoes the trimmed `query`, and is never
  branded untrusted.

## Time tracking settings (D140, 2026-10-27)

- **CC-1514** — `getTimeTrackingConfig` reads `GET /configuration` and derives
  `secondsPerDay` (hours × 3600) and `secondsPerWeek` (× days), so a 7.5-hour
  day is 27000 s; with time tracking off only `enabled: false` comes back.
- **CC-1515** — a body that is not an object, or whose `timeTrackingEnabled`
  is not a boolean, is `unexpected_shape`, never a guessed `false`.
- **CC-1516** — the metadata cache answers `/configuration` from memory; the
  admin-only `/configuration/timetracking` route is not on the list.
- **CC-1517** — `jira_get_timetracking_config` returns the settings as read and
  is never branded untrusted.

## Remote links (D141, 2026-10-27)

- **CC-1518** — `listRemoteLinks` projects each link of the bare array and
  drops the icon URLs; a body that is not an array, or a row without a
  numeric `id`, is `unexpected_shape`, never a silently shorter list.
- **CC-1519** — `addRemoteLink` sends the trimmed link object with empty
  optionals omitted, reports `created: true` on 201 and `created: false` on
  200 (a matching `globalId` replaced the link), and refuses any `url` that is
  not an absolute `http`/`https` URL before anything is sent.
- **CC-1520** — `jira_get_remote_links` is a content-bearing read and is
  branded untrusted.
- **CC-1521** — `jira_add_remote_link` echoes what was sent, unbranded; a
  refused `url` is a `validation` error with no request made.

## Worklog edit (D142, 2026-10-27)

- **CC-1522** — `updateWorklogRequest` sends only the fields named: a
  duration (one form), `started` with an explicit offset, a comment as ADF.
  Nothing named is never sent as an empty PUT.
- **CC-1523** — an edit with no change, with both duration forms, with a
  start but no offset, or with a non-numeric id is a `validation` error raised
  before the stored entry is read.
- **CC-1524** — `updateWorklog` reads the entry first and resends its
  `visibility`, so an edit cannot widen who sees it; an unrestricted entry is
  edited without a `visibility` key. An answer without a string `id` is
  `unexpected_shape`.
- **CC-1525** — `jira_update_worklog` fetches `/myself` only when `started`
  is given, reads it as `jira_add_worklog` does, refuses an impossible
  calendar date before any write, and its schema refuses an edit that names
  nothing or both duration forms.

## Issue link delete (D143, 2026-10-27)

- **CC-1526** — `getIssueLink` shapes the link type and both ends; an answer
  without a string `id` or without either end is `unexpected_shape`.
- **CC-1527** — `deleteIssueLink` sends `DELETE /issueLink/{linkId}` and
  returns `{ linkId, deleted: true }`; a non-numeric id is a `validation`
  error and never reaches the URL.
- **CC-1528** — `jira_unlink_issues` plans with both ends named and their
  summaries excerpted, applies only under the irreversible ceremony, and
  sends no DELETE when the read fails (a 404 stays `not_found`) or the id is
  refused locally.

## Attachment delete (D144, 2026-10-27)

- **CC-1529** — `deleteAttachment` sends `DELETE /attachment/{id}` and returns
  `{ attachmentId, deleted: true }`; a non-numeric id is a `validation` error
  naming `jira_list_attachments` and never reaches the URL.
- **CC-1530** — `jira_delete_attachment` plans with the file's name, size,
  media type, author and creation time and never the signed content URL,
  sends no DELETE when the read fails (a 404 stays `not_found`), and its
  schema refuses a non-numeric id.

## Remote link delete (D145, 2026-10-27)

- **CC-1531** — `getRemoteLink` reads `GET /issue/{key}/remotelink/{linkId}`
  and shapes it like a `listRemoteLinks` row (icons dropped); a body without a
  numeric `id` is `unexpected_shape`.
- **CC-1532** — `deleteRemoteLink` sends `DELETE /issue/{key}/remotelink/{linkId}`
  and returns `{ issue, linkId, deleted: true }`; a non-numeric or unsafe id is
  a `validation` error naming `jira_get_remote_links` and never reaches the URL.
- **CC-1533** — `jira_delete_remote_link` plans with the link's title, target,
  relationship, application and `globalId`, sends no DELETE when the read
  fails (a 404 stays `not_found`), and its schema refuses a non-numeric id.

## JQL check (D146, 2026-10-27)

- **CC-1534** — `parseJql` sends `POST /jql/parse?validation=strict` with the
  trimmed queries, marked `safe`, with the call budget and abort signal, and
  returns one `{ query, valid, errors, warnings }` per query in the order sent.
- **CC-1535** — an empty list, more than 20 queries or a blank one is a
  `validation` error before the wire; an answer that is not a `queries` array,
  has a different length, or carries non-string messages is
  `unexpected_shape`; a Jira 400 propagates as built.
- **CC-1536** — `jira_parse_jql` reports `allValid`, brands the result
  untrusted, its schema takes only 1–20 non-blank queries, and a parser
  failure is an error envelope.

## Filter writes (D147, 2026-10-27)

- **CC-1537** — `createFilter` sends `POST /filter` with the trimmed name and
  JQL and a description only when non-blank — never `sharePermissions` or
  `editPermissions` — and maps the answer through the allowlist; a blank name
  or JQL is a `validation` error before the wire.
- **CC-1538** — `updateFilter` reads `GET /filter/{id}` and sends `PUT` with
  the named fields merged over the live name, JQL and description;
  `description: ""` is sent as an empty string and clears it.
- **CC-1539** — an update naming no field, a blank name or JQL, or a
  non-numeric id is a `validation` error with nothing sent.
- **CC-1540** — `jira_create_filter` is a non-idempotent `standard` write,
  `jira_update_filter` an idempotent one; both take `apply`/`plan_id`, their
  schemas refuse blanks and an update with no field, and results are branded
  untrusted with no share data in them.
- **CC-1541** — `jira_update_filter` plans a diff of only the named fields
  and binds the name/JQL/description trio as its version, so a filter edited
  between plan and apply is refused as stale.
- **CC-3000** — doctor's `network` probe warns when `HTTPS_PROXY`/`HTTP_PROXY`
  is set without `NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, because `fetch`
  then goes direct; with either it reports the proxy as ok. Proxy credentials
  are stripped before the URL is printed.
- **CC-3001** — the probe says "upgrade Node" instead when this Node cannot
  honour the env proxy, and reports info, not a warning, when `NO_PROXY`
  exempts the site host.
- **CC-3002** — an unreadable `NODE_EXTRA_CA_CERTS` fails the probe (exit 1);
  a readable file with no `-----BEGIN CERTIFICATE-----` warns that Node
  ignores it.
- **CC-3003** — `NODE_TLS_REJECT_UNAUTHORIZED=0` warns and points at
  `NODE_EXTRA_CA_CERTS`.
- **CC-3004** — with `JIRA_CLOUD_ID` in basic mode, the top-level site (and
  a profile that only swaps email or token) is signed to
  `<gateway>/ex/jira/<cloudId>`, and the gateway host is the only one added
  to the allowlist.
- **CC-3005** — a malformed `JIRA_CLOUD_ID` is a startup error and never
  reaches `Settings`; under `oauth`, `pat` or Data Center it warns
  `cloud_id_ignored` (doctor shows it under the host probe).
- **CC-3006** — a profile with its own site goes direct, never through the
  gateway of the top-level site's cloud id.
- **CC-3007** — doctor's identity probe: a 401 on a canonical site without
  `JIRA_CLOUD_ID` names the variable and `<site>/_edge/tenant_info`; through
  the gateway a 401 says "classic token, unset it" and a 403 names the
  missing scope.
- **CC-3008** — `JIRA_OAUTH_GRANT=client_credentials` mints once with
  `grant_type=client_credentials`, holds the token in memory (no file is
  written) and reuses it until the refresh skew; without
  `JIRA_OAUTH_CLOUD_ID` startup fails `missing_cloud_id`.
- **CC-3009** — concurrent calls with no usable client-credentials token
  share one mint.
- **CC-3010** — a failed mint is not cached: 401/400 is a terminal `auth`
  error naming the client id and secret, 429 `rate_limited`, 5xx
  `transport`; `oauth_token_mint_failed` carries status and code only.
- **CC-3011** — the client-credentials grant has no profiles:
  `JIRA_ACTIVE_PROFILE` is a startup error and a per-call profile is refused
  before any request.
- **CC-3012** — `login` refuses the client-credentials grant before it
  opens a socket; doctor reads no token store for it and reports no expiry
  horizon.
- **CC-3013** — Under `JIRA_IRREVERSIBLE_CONFIRM=elicit` an irreversible
  apply asks exactly once, after the stale check, and the question quotes the
  tool, method, path and the plan's before-state; `accept` with
  `confirm: true` runs the call (D303).
- **CC-3014** — A declined or cancelled confirmation answers `declined` and
  spends the plan: a retry with the same `plan_id` is unknown and nobody is
  asked again.
- **CC-3015** — A client that does not declare form elicitation, or a gate
  with no confirmer at all, is refused as `confirm_unavailable` before any
  network read, and the plan stays outstanding.
- **CC-3016** — A confirmation that throws (the client errors or the
  question cannot be delivered) counts as a decline: the call does not run
  and the plan is spent.
- **CC-3017** — Nobody is asked for a standard write, under `off`, on a
  `plan_id` mismatch, or while the irreversible tier is locked.

## Version issue counts (D148, 2026-10-27)

- **CC-1542** — `issueCounts: true` on `jira_list_versions` adds
  `expand=issuesstatus` to the one page request and maps
  `issuesStatusForFixVersion` to `issueStatus` with only `toDo`,
  `inProgress`, `done` and `unmapped`; without the flag no `expand` is sent
  and no row carries `issueStatus`.
- **CC-1543** — the Data Center adapter refuses `issueCounts` as a
  `validation` error with nothing sent, rather than answering rows without
  counts that would read as "no issues".

## Bulk issue read (D149, 2026-10-27)

- **CC-1544** — `issues: [...]` on `jira_get_issue` sends one
  `POST /issue/bulkfetch` with the trimmed, de-duplicated refs and the
  `fields`/`expand` lists as arrays, and shapes every returned issue exactly
  as `getIssue` would; `raw`, `fieldsRequested` and `expand` are echoed once.
- **CC-1545** — zero refs, more than 1000 distinct refs (more than 100 for
  a request shape that does not qualify, D533), or a blank ref is a
  `validation` error with nothing sent; duplicates collapse before the cap.
- **CC-1546** — a ref is matched by current key (any case) or id; one no
  returned issue answers to is listed in `unmatched` — including a moved
  issue that came back under its new key. `issueErrors` entries keep only
  status, failed element number and message strings.
- **CC-1547** — the schema takes exactly one of `issue` or `issues` (1–1000
  entries since D533); neither or both is refused before the handler runs.
- **CC-1548** — the Data Center adapter refuses `issues` as a `validation`
  error with nothing sent.

## Bulk changelog read (D150, 2026-10-27)

- **CC-1549** — `jira_get_changelogs_bulk` sends one
  `POST /changelog/bulkfetch` with the trimmed, de-duplicated refs and
  `fieldIds`; every history is shaped exactly as `listChangelog` shapes it
  (no email). A numeric `issueId` is restated as an exact decimal string.
  A requested key echoed as `issueId` stays a key. The public page omits
  blocks with a missing or null id.
- **CC-1550** — zero refs, more than 1000 distinct refs, a blank ref, or a
  `maxResults` outside 1–1000 (or not whole) is a `validation` error with
  nothing sent; duplicates collapse before the cap.
- **CC-1551** — `nextPageToken` is forwarded trimmed; an empty token in the
  response is the end — the result has no `nextPageToken` and
  `hasMore: false`.
- **CC-1552** — the tool returns one page branded `_untrusted`; the schema
  refuses an empty or oversize `issues` and a blank cursor. A `maxResults`
  over 1000 is clamped to 1000 with a `clamped` hint since D508 (CC-5057).
- **CC-1557** — under `JIRA_PROJECTS` (D400) both bulk-fetch reads
  (`/issue/bulkfetch`, `/changelog/bulkfetch`) are refused with nothing sent
  when any named issue has an out-of-scope prefix or none is named, and go
  out after one confirming search when all are in scope.

## Progress notifications (D151, 2026-10-27)

- **CC-1553** — the sink sends the first update at once, holds later ones
  back for 250 ms, sends a completing update (`progress >= total`) at once,
  and `flush()` sends the newest held update exactly once.
- **CC-1554** — progress never goes backwards: a value equal to or below
  the last, or not finite, is dropped; an empty message is left out; a send
  that rejects or throws never reaches the call.
- **CC-1555** — `countRequests` reports one step per settled request,
  answered or failed, and passes the response or the error through unchanged.
- **CC-1556** — over the protocol, a call with a `progressToken` that issues
  one GET receives exactly one notification; the same call without a token
  receives none.

## File output (D152, 2026-10-27)

- **CC-1558** — an export is named `jira-export-<tool>-<UTC stamp>-<8 hex>.jsonl`
  from the injected Clock and Rng; the read pattern accepts that name and its
  `-N` collision variant and nothing else (a path, another extension, a
  foreign file).
- **CC-1559** — JSONL is one row per line, newline-terminated; an empty page
  is an empty file; the inline preview is cut at 2000 characters and flagged.
- **CC-1560** — the rows are redacted before the write; `data[rows]` is
  replaced by the descriptor while cursors, `hasMore` and the untrusted mark
  stay; a failed result passes through; a tool that declares a row key it
  does not return is a bug and throws.
- **CC-1561** — the `resource_link` appears only for a successful envelope
  carrying an export; `jira://exports/` reads only pattern-matching names
  that exist, and answers not-found without a media directory.
- **CC-1562** — `defineTool` refuses `fileOutput` on a write tool, without
  the `output` argument, or with an empty row key, and refuses `output`
  without `fileOutput`.
- **CC-1563** — `output: "file"` without `JIRA_MEDIA_DIR` is a `config` error
  and no request is sent.
- **CC-1564** — the handler never sees `output`; `output: "inline"` behaves
  as before; `output: "file"` writes the redacted rows to the store.
- **CC-1565** — over the protocol the export arrives as a `resource_link`
  content block and reads back through `resources/read`; the
  `jira://exports/{name}` template is listed only with a media directory.

## Prompts, second set (D153, 2026-10-27)

- **CC-1566** — `issue` (`jira_issue_brief`) and `epic` (`jira_epic_progress`)
  must be whole issue keys; a lowercase key, a bare project key, a zero
  number or a JQL tail is refused as `-32602` naming the argument.
- **CC-1567** — `jira_bulk_preflight` passes the caller's JQL through as one
  JSON string, samples at most 20 issues, checks the permission its `action`
  needs together with `BULK_CHANGE`, warns that a delete cannot be undone,
  refuses an unknown action, and never names a write tool.
- **CC-1568** — `jira_worklog_summary` looks back `-1w` unless told otherwise;
  `jira_my_work` without a project has no project clause.

## Completions, stage A (D154, 2026-10-27)

- **CC-1569** — `definePrompt` refuses argument `values` that are empty,
  repeated, empty strings, longer than the argument allows or outside its
  pattern; a valid set loads.
- **CC-1570** — a prompt argument with `values` completes to them by
  case-insensitive prefix in declared order; a free-text argument completes
  to nothing; an undeclared argument or an unknown prompt is `-32602`.
- **CC-1571** — the tool reference template completes `name` to the sorted,
  de-duplicated manifest tool names; another argument and the export template
  complete to nothing; an unknown template is `-32602`.
- **CC-1572** — more than 100 matches are cut to 100 with the full `total`
  and `hasMore: true`.
- **CC-1573** — over the protocol the server advertises `completions: {}`,
  answers both kinds of ref, and refuses an unknown prompt.

## Project-key completions (D551, V3-66, 2026-11-08)

- **CC-5390** — one project read fills the cache; completions inside the TTL
  send nothing. The read runs on the default profile with its own 5 s budget.
- **CC-5391** — once the TTL has passed, the next completion reads again.
- **CC-5392** — completions arriving while a read runs share that read.
- **CC-5393** — a failed read completes to nothing and is not cached; for
  30 s no new read goes out, then one does and its success is cached.
- **CC-5394** — a read that throws before its first await does not leave the
  source stuck on a settled in-flight promise.
- **CC-5395** — under `JIRA_PROJECTS` the scope's keys, de-duplicated and
  sorted, are offered and Jira is never called.
- **CC-5396** — `JIRA_META_CACHE_TTL_S=0` without a scope turns project-key
  completions off.
- **CC-5397** — a `completion: 'projectKey'` argument completes by
  case-insensitive prefix to the keys its own pattern and length accept;
  another argument of the same prompt does not touch the source.
- **CC-5398** — with no source, a `projectKey` argument completes to nothing.
- **CC-5399** — two sessions of one factory complete project keys from one
  shared read over the protocol.

## Sprint summary (D155, 2026-10-28)

- **CC-1574** — a started sprint: counts and estimate sums by status category
  (`unestimated` counts issues without a value), completion ratios to three
  places, the issue whose Sprint field gained the sprint after `startDate`
  listed under `scopeChanges.added` and flagged on its row, and `committed` as
  all minus added. The changelog asks only for the Sprint field (found by its
  `gh-sprint` custom type), for every issue the sprint lists. If the sprint
  read returns a different id or an unsafe integer, the summary stops with
  `unexpected_shape` before reading the board or any issues.
- **CC-1575** — a future sprint, a missing or invalid `startDate`, or
  `scopeChanges: false` skips the field catalog and changelog. A start needs
  a real calendar date and an explicit zone. `scopeChanges.checked` is false
  with the reason and `committed` is absent. Issue totals stay available.
- **CC-1576** — a board that does not estimate with a field yields counts only
  (no `estimates`, no estimate ratio) and a note; a sprint with no board and
  no `boardId` skips the configuration read and says to pass one. An explicit
  `boardId` takes precedence over the sprint's origin board. The configuration
  must identify the selected board before the summary reads issues (CC-1482).
- **CC-1577** — a sprint past the issue cap is `partial: true` with an
  `INCOMPLETE: only the first N issues` note (naming the total only when Jira
  reports one, CC-5002), and `committed` is absent. A repeated issue id or
  key also makes the summary partial. Only the first accepted occurrence
  contributes to counts, estimates and history lookup. A discarded row
  cannot reserve a different id or key for later rows.
- **CC-1578** — "added after start" is the LAST Sprint-field change after
  `startDate` whose `to` ids hold the sprint and whose `from` ids do not; a
  change before the start, an undated history, another field, or staying in
  the sprint while another is added never counts. When two instants share
  a millisecond, compare all remaining fractional digits for the start
  boundary, the latest return and the order of the additions. Equal
  instants with different offsets or trailing zeroes tie, including long
  fractions with leading zeroes (`.0100000000Z` equals `.010Z`). A gain of this sprint
  without a usable timestamp makes the scope partial and suppresses
  `committed`. A nonempty changelog block with no issue id also makes the
  scope partial, even on an earlier page. A block without an id and with
  an empty history does not. Malformed history blocks, entries or change
  items discarded by the public page also make the scope partial, even
  if the next page is intact. An empty array of changes is valid.
  A possible gain with neither a usable field name nor a catalog identity
  makes scope partial without attributing an addition to the issue.
  Sprint `from` and `to` list positive decimal ids with no leading zeroes,
  separated by commas. A trailing comma is valid. Missing, null and
  empty sides mean no sprints. A malformed side (including a JSON
  number) that leaves a possible gain undecidable makes the scope partial
  and suppresses `committed`.
  Dated additions matched by numeric id or requested key remain visible.
- **CC-1579** — the tool is a read in `agile` and is not on the Data Center
  allowlist.

## Project scope guard (D400, 2026-10-27)

Placeholder ids — renumber once the parallel wave that owns the next free range lands.

- **CC-4000** — `JIRA_PROJECTS` is split on commas, trimmed, upper-cased and
  de-duplicated; a key not matching `^[A-Z][A-Z0-9_]*$` is an
  `invalid_project_key` finding and is dropped. Unset or empty means no scope.
- **CC-4001** — search JQL becomes `project in ("A", "B") AND (<jql>)`; a
  top-level `ORDER BY` stays outside the parentheses, an empty query becomes
  the clause alone, and unbalanced quotes or parentheses are a `validation`
  error with nothing sent.
- **CC-4002** — an issue key whose prefix is outside the list is refused
  without a read; any other issue, board, sprint, component, version or link
  reference is resolved with one memoised read per call and refused with a
  `permission` error when its project is outside the list.
- **CC-4003** — a plan-mode write that the guard refuses returns the
  `permission` error and no `plan_id`; nothing is sent and no plan is stored.
- **CC-4004** — bulk edit/delete/move resolve their issue lists with one
  `issuekey in (…)` search per 100 refs; a ref that does not come back, or
  comes back in another project, refuses the whole call.
- **CC-4005** — project and board lists are filtered to the scope (their
  `total` is left as Jira sent it); filters, fields, statuses, priorities and
  other global metadata are not scoped.
- **CC-4006** — unknown routes, attachments by id and the `secure` root fail
  closed under a scope; a response still carrying an out-of-scope issue is
  refused.

## Agile issue reads on `/rest/software/1.0` (D500–D504, 2026-10-28)

- **CC-5000** — the Cloud sprint-issue and backlog reads go to the `software`
  root, send `maxResults` and `fields` (plus `jql` and `nextPageToken` when
  given), follow `nextPageToken` until `isLast` or a missing/`null` token, and
  hand back the unspent token as `paging.nextPageToken` on a partial read.
- **CC-5001** — a Cloud `startAt` above 0 is sent to the `/rest/agile/1.0`
  twin (D525); when that route refuses it (403/404/410) the read is a
  `validation` error whose remedy names `nextPageToken`, and nothing goes to
  the software root. `startAt: 0` is accepted and not sent.
- **CC-5002** — the root reports no `total`: paging carries none, and the
  sprint summary's partial note says the sprint size is unknown instead of
  naming one.
- **CC-5003** — a string `startAt` is the deprecated alias of `nextPageToken`;
  the same token named twice is fine, two different tokens are a `validation`
  error with nothing sent.
- **CC-5004** — the Data Center sprint-issue twin stays on `/rest/agile/1.0`
  with `startAt`/`total` paging and refuses a `nextPageToken` before the wire.
- **CC-5005** — a 403/404 from the software root, when the agile fallback
  (D525) refuses too, keeps its kind and gains the CC-34 "the Agile API itself
  may be unavailable" remediation.
- **CC-5006** — a software page without an `issues` array is
  `unexpected_shape`. On Cloud software and JQL issue pages a non-null
  `nextPageToken` of the wrong type also yields `unexpected_shape` unless
  `isLast: true` explicitly finishes the read. A page marked `isLast: false`
  must supply a nonblank token. A broken cursor must not turn a partial
  result into a complete report.
- **CC-5007** — under `JIRA_PROJECTS` the software root admits only the
  sprint-issue and board backlog/issue GETs, adds the project clause to their
  JQL like the agile routes, and refuses an out-of-scope board and any other
  route.

## Agile-root fallback for the software reads (D525, 2026-10-30)

- **CC-5130** — a 403 from the software root on a first-page sprint read is
  retried once on `/rest/agile/1.0/sprint/{id}/issue` with the CC-03 field
  default; the result carries `total` and `rootFallback: true`.
- **CC-5131** — a 404 from the software backlog read falls back to
  `/rest/agile/1.0/board/{id}/backlog` the same way.
- **CC-5132** — a `startAt` above 0 goes straight to the agile route; the
  software root is not called.
- **CC-5133** — a `nextPageToken` resume never falls back: the software error
  surfaces as itself.
- **CC-5134** — a 403 the client already classified as `auth` does not fall
  back.
- **CC-5135** — a transport failure on the agile leg surfaces as `transport`,
  not as the software root's refusal.
- **CC-5136** — the sprint-issue and backlog tools add the `root_fallback`
  hint and hand back no `nextPageToken` on a fallback read.

## Rate-limit headers with and without `Beta-` (D505, 2026-10-29)

- **CC-5020** — `RateLimit-Reason` is read from `Beta-RateLimit-Reason` when
  the unprefixed header is absent; the unprefixed one wins when both are sent,
  and an unknown value is dropped either way.
- **CC-5021** — `RateLimit` and `RateLimit-Policy` are read with or without
  the prefix (also mixed) and paired by member name into `remaining`, `limit`
  and `windowS`; the unprefixed header wins.
- **CC-5022** — with several windows the one with the fewest points left is
  reported, together with its own policy and reset.
- **CC-5023** — `nearLimit` is set when `remaining` is under 20 % of the
  paired quota; with no paired policy or a zero quota nothing is flagged.
- **CC-5024** — the tightest window's `t` is the reset instant only when
  neither `Retry-After` nor an ISO `X-RateLimit-Reset` parses.
- **CC-5025** — malformed members (no number, negative, fractional,
  exponent, over 15 digits) are skipped, and only the first 16 members of a
  list are read.

## Additive envelope fields (D506–D507, 2026-10-29)

- **CC-5030** — an applied write whose mutation came back from Jira returns
  `data.executed: true`, as the first key of `data`; its plan still says
  `executed: false`.
- **CC-5031** — an apply whose handler sent no mutation is not stamped.
- **CC-5032** — a mutation that threw is not stamped, even when the handler
  swallowed the error and reported `ok`.
- **CC-5033** — a refused apply stays an error envelope with no `executed`.
- **CC-5034** — `markExecuted` leaves an error envelope, an array or scalar
  `data`, and a `data` that already has `executed` untouched, and keeps hints
  and the `_untrusted` brand.
- **CC-5040** — `reason` is the cause sentence alone; `message` keeps cause
  then remedy.
- **CC-5041** — an error built without a separate cause (or with an empty one)
  reports its `message` as `reason`.
- **CC-5042** — a non-`JiraError` throw carries the fixed unexpected-error text
  as `reason` and nothing from the throw.
- **CC-5043** — every envelope from `errorResult` and `errorResultOf` has a
  `reason`.

## Call-time enforcement of the tool surface (V3-06, 2026-10-29)

Hiding a tool from `tools/list` is not the guarantee; refusing the call is.
Proven over the real MCP protocol in `src/mcp/call-time-guard.test.ts`. A
refusal here means an `ok: false` envelope with `isError`, the handler never
run, no request sent and nothing journaled.

- **CC-5070** — a tool in a package `JIRA_TOOL_PACKAGES` did not select is
  unlisted, and calling it by name is a `config` refusal, a write with
  `apply: true` and a `plan_id` included.
- **CC-5071** — `JIRA_PACKAGES_DENY` wins over the selection: the denied
  package's tools are unlisted and refused as `config`.
- **CC-5072** — the package refusal names `JIRA_TOOL_PACKAGES` and
  `JIRA_PACKAGES_DENY` and is not retryable.
- **CC-5073** — denying `core` does not remove it: it stays listed and
  callable.
- **CC-5074** — a name the manifest never declared is `not_found` with nothing
  sent.
- **CC-5075** — a write in a `JIRA_PACKAGES_READONLY` package is unlisted and
  refused as `write_gated`, as a plan request and as an apply.
- **CC-5076** — `JIRA_PACKAGES_READONLY` strips only the writes of the
  packages it names; their reads and other packages' writes stay callable.
- **CC-5077** — the `reader` profile refuses the writes of the packages it
  selects as `write_gated`, and the writes of packages outside it as `config`.
- **CC-5078** — the read-only refusal says nothing was sent and names
  `JIRA_PACKAGES_READONLY` in its remedy.
- **CC-5079** — across a sweep of gating configurations, every unlisted tool
  is refused with a gating kind before its handler runs, and every listed tool
  runs.
- **CC-5080** — under `JIRA_PROJECTS` every tool stays listed: the scope is
  enforced per call, not on the surface.
- **CC-5081** — a read naming an out-of-scope issue is a `permission` refusal
  naming `JIRA_PROJECTS`, with nothing sent.
- **CC-5082** — an out-of-scope write is refused at plan time: no plan is
  minted and nothing is sent or journaled.
- **CC-5083** — an apply quoting a plan id it never got, for an out-of-scope
  write, sends nothing.
- **CC-5084** — an in-scope call under `JIRA_PROJECTS` reaches Jira, touching
  only the issue it names.
- **CC-5085** — under `JIRA_WRITE_MODE=plan` every write stays listed, and a
  call returns a plan (`executed: false`, a `plan_id`) with nothing sent.
- **CC-5086** — under `JIRA_WRITE_MODE=plan` an apply quoting a real plan id
  is planned again, never executed or journaled.
- **CC-5087** — under `JIRA_WRITE_MODE=plan` the plan hint names
  `JIRA_WRITE_MODE`, so the caller learns that apply is off on this server.
- **CC-5088** — `JIRA_WRITE_MODE=plan` lets reads through unchanged.
- **CC-5089** — the gates compose: a read-only package's write under plan-only
  mode and `JIRA_PROJECTS` is refused as `write_gated` before the scope guard
  or the planner sees it.

## One page-size behaviour: clamp with a hint (D508, 2026-10-30)

Every tool that takes `maxResults` uses the shared argument and clamp in
`src/mcp/tool-helpers.ts`. Proven in `src/mcp/tool-helpers.test.ts`, the
package tests and `src/tools/page-size.test.ts`.

- **CC-5050** — an omitted `maxResults` stays omitted (the api ring owns the
  default); a value at or under the cap is sent unchanged with no hint.
- **CC-5051** — a value above the cap is sent as the cap, with exactly one
  `clamped` hint.
- **CC-5052** — the hint names the value asked for, the cap and the cursor to
  page on with (`startAt` or `nextPageToken`).
- **CC-5053** — the schema accepts any positive integer; 0, negatives,
  fractions and strings are still refused as `validation`.
- **CC-5054** — `jira_list_boards` (and `jira_list_sprints`) clamp to the
  Agile cap of 50 instead of refusing.
- **CC-5055** — `jira_get_sprint_issues` and `jira_get_backlog` clamp to 50
  and point at `nextPageToken`; the `clamped` hint comes before
  `fields_defaulted` and `root_fallback`.
- **CC-5056** — `jira_list_components` and `jira_list_versions` clamp to 50
  instead of refusing.
- **CC-5057** — `jira_get_changelogs_bulk` clamps to 1000 instead of refusing,
  and points at `nextPageToken`.
- **CC-5058** — no tool's `maxResults` schema carries a maximum, so a package
  that hand-rolls `.max()` again fails the surface test.

## Startup cost: schema probes in the gate, schemas converted once (D519, 2026-10-30)

`defineTool` runs no parse at import time; the probes are `checkToolSchema`
in `src/mcp/define.ts`, and `toInputSchema` in `src/mcp/schema.ts` memoises.
Proven in `src/tools/schema-probes.test.ts` and `src/mcp/define.test.ts`.

- **CC-5120** — every tool in the unbound manifest passes `checkToolSchema`.
- **CC-5121** — the manifest `main()` binds (report source, media and report
  dirs) lists the same tools in the same order, and every one passes.
- **CC-5122** — `toInputSchema` returns the same frozen tree on a second call
  for the same spec.
- **CC-5123** — `defineTool` accepts a schema that only the probes reject;
  `checkToolSchema` rejects it.

## Threat-model drift test (V3-31, 2026-10-30)

- **CC-5140** — the `irreversible` list in THREAT-MODEL §Write safety equals
  the manifest's irreversible tier; a missing, extra or repeated name fails.
- **CC-5141** — the `standard` list equals the manifest's standard tier the
  same way.
- **CC-5142** — each sink row of THREAT-MODEL §Local filesystem names exactly
  the tools that write into it, derived from the definitions: `fileOutput` is
  an export, a read-only tool naming `JIRA_MEDIA_DIR` or `JIRA_REPORT_DIR` in
  its description writes there.
- **CC-5143** — every file-creating call site under `src/` (outside tests and
  fakes) maps to a sink row or to a credential/operator file; an unmapped new
  call site, or a mapped file that no longer creates one, fails.
- **CC-5144** — every `jira_*` tool name the document mentions is on the
  manifest.

## Client registration snippets (V3-32, 2026-10-30)

- **CC-5150** — every Cursor and VS Code install link in README.md, the Pages
  site and CONFIGURATION.md decodes to `npx -y` plus the pin CONFIGURATION.md
  states, and carries no credential variable; each of those docs has both links.
- **CC-5151** — no registration snippet in README.md, the Pages site,
  CONFIGURATION.md or AUTH.md sets `JIRA_API_TOKEN`, neither as a JSON env
  entry nor as a `claude mcp add -e` flag.
- **CC-5152** — README.md and the site link CONFIGURATION.md §Registering with
  a client, which exists.
- **CC-5153** — README.md and the site no longer restate the PATH fix or the
  client log locations; CONFIGURATION.md owns them.

## Project-scope matrix over the catalogue (V3-33, 2026-10-30)

V3-32 took CC-5150–5153 from this item's reserved range, so it starts at
CC-5154. Project ABC is in scope, XYZ is not.

- **CC-5154** — every tool in `PACKAGES` has exactly one entry across the
  matrix rows, the confined list, the always-refused list and the reasoned
  exemptions; a new tool without one, or an entry for a removed tool, fails.
- **CC-5155** — the only exempt writes are the site-wide filter writes; every
  other write has an in-scope, an out-of-scope and an unresolved case.
- **CC-5156** — with every reference in ABC, a write plans, applies and sends
  its mutation; a scoped read answers `ok`.
- **CC-5157** — one reference outside ABC (an XYZ key, an XYZ id, or an ABC key
  whose issue moved to XYZ; also parents, link ends, rank anchors,
  `moveIssuesTo`, `moveFixIssuesTo`/`moveAffectedIssuesTo`, `originBoardId`
  and `boardId`) is refused as `permission` with no mutation sent, and the
  refusal names the reference and its project.
- **CC-5158** — a reference that resolves to no project (an issue without a
  project field, a board without a location, a sprint without a board, a
  component or version without a project, a link without ends, a project id
  without a key) is refused the same way, naming the reference.
- **CC-5159** — `jira_search`, `jira_count`, `jira_list_projects`,
  `jira_list_boards` and the portfolio tools send only JQL that starts with the
  project clause and return nothing from XYZ.
- **CC-5160** — `jira_delete_attachment` and `jira_download_attachment` are
  refused before any mutation: attachment metadata names no issue.
- **CC-5161** — an issue refused by its key prefix is named with its project:
  `Issue "XYZ-1" (project XYZ) is outside the project scope …`.
- **CC-5162** — unknown `/search/*` and `/bulk/*` sub-routes are refused before
  any request.
- **CC-5163** — a sprint update whose `originBoardId` names an out-of-scope
  board is refused, naming the board and its project.

## Release notes and registry entry (V3-34, 2026-10-30)

- **CC-5164** — pending CHANGELOG notes with a `### Breaking` section carry
  `### Highlights`, `### Breaking` and `### Upgrading from <version>` in that
  order, ahead of Added/Changed/Fixed.
- **CC-5165** — decision, corner-case and work-package ids in the pending notes
  sit only on trailing `Decisions:` / `Corner cases:` lines, never in user text.
- **CC-5166** — every `server.json` variable that no released CHANGELOG section
  names is named in the pending Upgrading block; `JIRA_LOG_LEVEL` is exempt as
  older than the notes, and the exemption fails once server.json drops it.
- **CC-5167** — the `server.json` description is 1–100 characters, the
  registry schema's limit.

## Description hygiene (V3-36, 2026-10-30)

- **CC-5170** — no tool description or input-schema string in `tools/list`
  carries an internal tracker id (`CC-31`, `D124`, `V3-07`, a review item):
  a model cannot resolve one and may search for it as an issue or a tool.
- **CC-5171** — the tracker pattern catches the dashed and undashed decision
  forms and review ids, and leaves issue keys (`PROJ-123`, `SAN-1204`) and
  standards (`UTF-8`, `ISO-8601`) alone.
- **CC-5172** — every tool description is keyword-first: an imperative verb
  from the allowed list opens it (an optional `Permanently` may precede it),
  and one of the nouns of the tool's name appears in its first 80 characters.
- **CC-5173** — the rule rejects a context-first opening ("THE discovery tool
  …"), a third-person verb ("Lists …") and a noun outside the window.
- **CC-5174** — a name's nouns are its tokens after `jira_` minus the leading
  verb and fillers (`my`, `to`), stemmed; `jira_count` and `jira_get_myself`
  name theirs explicitly.
- **CC-5175** — every explicit noun override names a tool that exists.

## Read confinement (V3-40, 2026-10-30)

- **CC-5180** — a read tool whose handler sends a PUT, POST or DELETE gets the
  internal-error envelope and nothing reaches Jira, in `apply` and in `plan`
  mode (D527).
- **CC-5181** — the refusal is the fixed unexpected-error envelope
  (`unexpected_shape`), not retryable, with no detail: the violation message
  names the method and is never shown to the caller.
- **CC-5182** — a GET and a `safe: true` POST pass the seam unchanged.
- **CC-5183** — a mutation after a read is refused; the read already sent is
  the only request recorded.
- **CC-5184** — the fixture table covers exactly the read tools of the
  manifest: a read tool without fixture arguments and a fixture naming no
  read tool both fail the test.
- **CC-5185** — every read tool answers ok against the recording world, sends
  only GET or `safe` requests, and (except the local `jira_capabilities`)
  sends at least one, so a fixture cannot pass by never reaching the client.
- **CC-5186** — `POST /issue/bulkfetch`, `POST /changelog/bulkfetch` and
  `POST /search/jql` are recorded as `safe`.
- **CC-5187** — read tools answer the same in `plan` mode as in `apply` mode.

## Server-wide plan store (V3-09, 2026-10-30)

- **CC-5090** — a plan id is `plan_` plus 32 hex digits: 128 bits from the
  injected byte source, the CSPRNG in production (D511); `createSecureRandom`
  returns exactly the bytes asked for.
- **CC-5091** — with no source injected the store's ids come from the CSPRNG
  and 200 of them do not repeat.
- **CC-5092** — a byte source that returns too few bytes still yields a
  32-digit id (missing bytes read as zero).
- **CC-5093** — another session's claim is refused as `foreign`, whatever the
  arguments, and does not consume the plan; the owner then applies it (D512).
- **CC-5094** — the same session with another credential is refused as
  `foreign`; owners compare by value.
- **CC-5095** — `credentialFingerprint` is a `sha256:` digest, never contains
  the secret, and tells two secrets apart.
- **CC-5096** — a plan older than the TTL is refused as `expired` once, then
  `unknown` (D514).
- **CC-5097** — an expired plan is swept when the session plans again, so it
  holds no quota slot and is reported as `expired`, not `evicted`.
- **CC-5098** — a store without a clock has no TTL: stdio is unchanged.
- **CC-5099** — a session over its quota evicts only its own oldest plan;
  another session's plan survives.
- **CC-5100** — the store-wide backstop evicts the globally oldest plan.
- **CC-5101** — `dropSession` forgets one session's plans, with no tombstone,
  and no other session's.
- **CC-5102** — through the gate, a foreign apply is `write_gated` with its own
  message ("another session or credential", "NOT consumed"), nothing reaches
  Jira, and the owner still applies the plan.
- **CC-5103** — through the gate, an expired apply is `write_gated` naming the
  60-minute limit, and nothing reaches Jira.
- **CC-5104** — over HTTP, with one store shared by all sessions, session B
  cannot apply session A's live plan and does not burn it; A then applies it
  and exactly one request reaches Jira.
- **CC-5105** — the server takes a plan's owner from the request's session id
  and `authInfo.token`; without them (stdio) the owner is `local/local`.

## Catalogue safety tests (V3-41, 2026-10-30)

`src/api/safe-allowlist.test.ts` freezes which request specs may carry
`safe: true`. `src/tools/catalogue-wire.test.ts` runs the real catalogue over
the wire under four configurations: default, reader, read-only and plan.

- **CC-5190** — every `safe` request literal in `src/` (TypeScript source
  scan) is on the frozen allowlist, and every allowlist entry still matches
  one. A spec with `safe: true` that is not on the list fails the gate. The
  message gives the spec's `file:line`, its enclosing function and its
  method and path.
- **CC-5191** — every allowlist entry gives the reason the request is a pure
  read.
- **CC-5192** — `safe: true` added to a write spec (a `createIssue` POST)
  fails, and the message names that spec.
- **CC-5193** — a `safe` that is not the literal `true` fails even when the
  request is allowlisted. That covers a variable, a shorthand and `false`.
- **CC-5194** — a stale allowlist entry fails. So does an ambiguous key, where
  two requests share one name.
- **CC-5195** — the expectation comes from `manifest.snapshot.json`, and the
  reader package list is written out separately. The running `PACKAGES` holds
  exactly the snapshot's tools in the same packages. A write moved into
  another package fails here.
- **CC-5196** — for each configuration, `tools/list` over InMemoryTransport
  returns exactly the expected names. Reader and read-only strip every write,
  and reader drops the packages it does not select. Each listed tool's
  annotations match the snapshot, and `readOnlyHint` is true exactly when the
  tool has no write tier.
- **CC-5197** — for each configuration, every tool it does not list is refused
  when called. A stripped write gets `write_gated` and a tool from a package
  that is not selected gets `config`. Nothing reaches Jira and nothing is
  journaled.
- **CC-5198** — default (apply mode, irreversible tier off): `jira_add_comment`
  and `jira_delete_issue` with `apply: true` and no plan both get
  `write_gated`. The irreversible refusal names `JIRA_ALLOW_IRREVERSIBLE`.
  Nothing is sent.
- **CC-5199** — plan mode: both tiers return `executed: false` with a
  `plan_id`. Only GET or `safe` requests reach Jira, and nothing is journaled.

## Frozen 1.x legacy surface (V3-45, 2026-10-30)

`test/legacy-surface-1.x.json` is a copy of `manifest.snapshot.json` (82
tools: 42 reads, 29 standard writes, 11 irreversible) taken before the 2.0
renames (V3-24). `src/tools/legacy-surface.test.ts` calls every 1.x name over
InMemoryTransport with the real `PACKAGES`, using the old name only, so the
checks hold whatever alias mechanism V3-24 picks. Arguments are built from
the frozen 1.x input schema; a short frozen table covers the either-or rules
JSON Schema cannot express.

- **CC-5200** — the frozen file matches its pinned sha256 (over the parsed
  JSON, so reformatting is allowed). It holds 82 unique names with the 1.x
  tier counts, and `readOnlyHint` agrees with each tier. Every override in
  the test names a 1.x tool.
- **CC-5201** — in plan mode, every 1.x name called with its required 1.x
  arguments is neither `not_found` nor refused by the schema. Nothing is
  written or journaled.
- **CC-5202** — every 1.x name accepts all its 1.x fields at once, and still
  refuses an unknown key with the schema refusal.
- **CC-5203** — a 1.x name that `tools/list` shows carries its 1.x
  annotations. A 1.x name the list does not show is a hidden alias. There are
  never more hidden 1.x names than new listed names.
- **CC-5204** — with `JIRA_PACKAGES_READONLY=all`, every 1.x write is
  refused as `write_gated` and every 1.x read is served.
- **CC-5205** — apply mode with the irreversible tier off: every 1.x write
  with `apply: true` and no plan gets `write_gated`, and the remediation names
  `JIRA_ALLOW_IRREVERSIBLE` exactly for the 1.x irreversible tier.
- **CC-5206** — for each 1.x package, `JIRA_PACKAGES_DENY=<package>` refuses
  exactly that package's 1.x names as "package is not enabled". `core` stays
  on.
- **CC-5207** — for each 1.x package, `JIRA_TOOL_PACKAGES=<package>` serves
  exactly its 1.x names plus `core`, and `JIRA_PACKAGES_READONLY=<package>`
  gates exactly its 1.x writes.
- **CC-5208** — the reader profile serves the 1.x reads of its six 1.x
  packages, gates their writes and refuses every other 1.x name.
- **CC-5209** — with `JIRA_PROJECTS=ABC`, every 1.x name that requires an
  `issue` is refused as `permission` for an issue in XYZ, and the refusal
  names XYZ. `jira_upload_attachment` is refused earlier, because the harness
  has no `JIRA_MEDIA_DIR`. Nothing is written.

## Tool-selection eval (V3-46, 2026-10-30)

`test/agent-evals/tasks.json` holds 48 golden tasks: the task text, the
expected first tool and its key arguments. `src/tools/agent-eval.test.ts`
replays them against a simulated keyword search over the emitted
`tools/list` and pins the hit counts to the recorded baseline (D528).
`scripts/agent-eval-model.mjs` is the model tier; the owner runs it by hand.

- **CC-5210** — every task id is unique, every expected tool is in
  `tools/list` with all packages on, and the set holds at least 40 tasks.
- **CC-5211** — every golden argument is a property of the expected tool's
  input schema, and every `required` property is present. A renamed or newly
  required parameter fails the test instead of rotting the golden set.
- **CC-5212** — the baseline task count equals the golden set size; a task
  added or removed without a re-baseline fails with the re-baseline command.
- **CC-5213** — a top-1 or top-3 hit count below the baseline fails and lists
  the tasks outside the top 3.
- **CC-5214** — a hit count above the baseline fails too, asking for a
  re-baseline (`UPDATE_AGENT_EVAL_BASELINE=1`), so an improvement is locked in.
- **CC-5215** — ties rank pessimistically: every other tool with the same
  score ranks ahead of the expected one. A tool that scores 0 has rank
  infinity, never a lucky position.
- **CC-5216** — only the tool name and the first 160 description characters
  count; a word past the prefix does not.
- **CC-5217** — tokenizing drops stopwords (including `jira`, which every tool
  name carries), pure numbers and one-letter tokens, and strips plural and
  `-ed`/`-ing` suffixes without stemming `class` to `clas`.
- **CC-5218** — the model tier refuses to run when `CI` is set or
  `ANTHROPIC_API_KEY` is missing; the key is read from the environment only.
- **CC-5219** — the model tier refuses an unknown flag and a `--only` that
  selects no task, before it loads the tools or sends a request.

The model tier's live behaviour is not tested offline: it sends
`tool_choice: auto` (current models refuse a forced tool choice) and records a
task with no `tool_use` block as a miss with its `stop_reason`, so a refusal
shows up in the report instead of crashing the run.

## Export separation, media quota and store hardening (V3-43, 2026-10-30)

Exports no longer share the directory uploads read from, each output
directory has a byte quota, and the media store reads bounded and writes
whole (D531). The store cases run against a real `mkdtemp` directory; the
short-write and growing-file cases drive `writeAll` and `readBounded` through
fake handles, and the download peak is measured on the byte sink.

- **CC-5250** — `jira_upload_attachment` refuses an export-shaped name
  (`jira-export-<tool>-<stamp>-<hex>.jsonl`) with `validation` before reading
  the file or calling Jira, even when a real file of that name exists.
- **CC-5251** — a file this process downloaded is refused by the upload
  (`validation`, "written by this server"); a copy of it under a new name is
  a new inode and is uploaded.
- **CC-5252** — a store without `refuseOwnWrites` (the export store) reads its
  own files back, so `jira://exports/{name}` keeps working.
- **CC-5253** — a write that would take the directory past
  `JIRA_MEDIA_MAX_BYTES` is refused with `config` and leaves no file; files
  already there count toward the quota.
- **CC-5254** — quota `0` is off; files in subdirectories (the default export
  directory) do not count toward the media directory's quota.
- **CC-5255** — two concurrent writes that each fit but together pass the
  quota: the first lands, the second is refused, and a later write still runs.
- **CC-5256** — a download over the quota is `config` through the tool, with
  the media directory left empty.
- **CC-5257** — `createDir` creates the derived export directory `0700` on
  the first write, not at construction, and a second write reuses it.
- **CC-5258** — `createDir` does not create a missing parent; the failure
  names the configured setting (`JIRA_EXPORT_DIR`).
- **CC-5259** — `writeAll` continues after short writes, each at the offset
  the last one stopped, until every byte has landed.
- **CC-5260** — a write that lands zero bytes is reported through the
  "filesystem full" error with the count that did land.
- **CC-5261** — `readBounded` refuses a file that grew past its `fstat` size
  (`validation`, "grew") and never reads more than size + 1 bytes.
- **CC-5262** — a file that shrank after the stat comes back as the bytes it
  holds.
- **CC-5263** — a file served in short reads is assembled byte-exact.
- **CC-5264** — with a declared length the byte sink holds exactly the file:
  peak = file + one chunk, and `finish` returns the preallocated buffer
  without a copy.
- **CC-5265** — a body that runs past its declared length falls back to
  chunks and comes back byte-exact.
- **CC-5266** — a body shorter than declared comes back as the prefix it
  filled.
- **CC-5267** — without a declared length the chunks are joined at the end;
  an empty body is zero bytes.
- **CC-5268** — only a plain decimal `Content-Length` within the attachment
  cap is used; negative, exponent, list, hex and over-cap values are ignored.
- **CC-5269** — a download through the HTTP client comes back byte-exact
  whether its `Content-Length` is right, too short or too long.

### HTTP token floor, session binding, bind address (V3-44, D532)

- **CC-5270** — the transport itself refuses a `JIRA_HTTP_TOKEN` under 32
  characters with `config` (message names the floor, never the value), and
  nothing binds.
- **CC-5271** — `sessionCredentialMatches` is true only for the digest the
  session was opened with; a different digest or a different length is a
  mismatch, never a throw.
- **CC-5272** — a live session id sent with another bearer is refused (401,
  the id not echoed), DELETE included, and the owner's session keeps
  working.
- **CC-5273** — `JIRA_HTTP_BIND` is the address the listener binds; a bind
  failure names that address and the port.
- **CC-5274** — under `http`, settings refuse a token under 32 characters
  (`http_token_too_short`, field `JIRA_HTTP_TOKEN`, an `openssl` hint, no
  value); exactly 32 passes; length counts characters, so 31 astral
  characters still fail.
- **CC-5275** — under `stdio` a short `JIRA_HTTP_TOKEN` is not reported:
  nothing serves it.
- **CC-5276** — `JIRA_HTTP_BIND` defaults to `127.0.0.1`; a hostname is
  `http_bind_invalid` and the default is substituted.
- **CC-5277** — a non-loopback bind under `http` is the warning
  `http_bind_not_loopback`; 127/8 and `::1` are silent, and so is any bind
  under `stdio`. `::ffff:127.0.0.1` counts as non-loopback.
- **CC-5278** — `doctor` reports a non-loopback bind as `warn` with the
  `-p 127.0.0.1:<port>:<port>` hint, next to the settings warning.
- **CC-5279** — the credential a session is bound to is a digest, never the
  bearer itself, and a bearer that differs only by case or a trailing space
  does not match it. A mismatch is answered 404 "Session not found", like an
  unknown id; with one accepted token that path is pinned at the
  `sessionCredentialMatches` seam.

## Bulk issue read cap (D533, 2026-10-30)

- **CC-5280** — 1000 distinct refs with `fields` naming single-value fields
  and no restricted `expand` are sent in one `POST /issue/bulkfetch`.
- **CC-5281** — 1001 distinct refs are a `validation` error with nothing
  sent, whatever the request shape.
- **CC-5282** — 100 distinct refs are sent with any shape, `fields` absent
  included; 101 without `fields` are refused with nothing sent.
- **CC-5283** — over 100 refs with only exclusions in `fields` (`-description`)
  are refused: exclusions alone do not qualify.
- **CC-5284** — over 100 refs with a `*all` or `*navigable` include are
  refused, naming the wildcard.
- **CC-5285** — over 100 refs with more than 100 included fields are refused;
  exactly 100 qualify, and exclusions do not count toward the 100.
- **CC-5286** — over 100 refs including `comment`, `worklog` or `attachment`
  (any case) are refused, naming the field.
- **CC-5287** — over 100 refs with `changelog`, `editmeta`, `operations`,
  `renderedFields`, `transitions` or `versionedRepresentations` in `expand`
  (any case) are refused; `names` and `schema` qualify.
- **CC-5288** — a 400 Jira returns for an over-100 batch this server let
  through (a multi-value custom field) surfaces as `validation` with Jira's
  message, in one request.
- **CC-5289** — the `jira_get_issue` schema accepts 1000 entries in `issues`
  and refuses 1001; the description states both caps and the conditions.

## Retry alignment (D534, 2026-10-31)

- **CC-5290** — a GET answered 503 with `Retry-After: 3` waits 3 s, then
  retries; no `rate_limited` event, since a 503 is not a 429.
- **CC-5291** — a 503 with `Retry-After: 0`, an unparseable value or no header
  waits the plain backoff (500 ms, then 1 s).
- **CC-5292** — a 503 with a day-long `Retry-After` waits at most 60 s plus
  20 % jitter.
- **CC-5293** — a 503 `Retry-After` in HTTP-date form is honoured.
- **CC-5294** — `Retry-After` on a 502 or 504 is not read; the backoff applies.
- **CC-5295** — an unsafe POST answered 503 with `Retry-After` is still an
  `ambiguous_write` after one request.
- **CC-5296** — after a quota 429 with a reset instant, the next call to the
  same host is `rate_limited` with nothing sent, no `httpStatus`, the reset
  instant in the message and a `rate_limited` event.
- **CC-5297** — the hold refuses a call one millisecond before the reset
  instant and sends the call made at it.
- **CC-5298** — a hold on one host does not refuse a call to another.
- **CC-5299** — a quota 429 with no reset instant opens no hold.
- **CC-5300** — a reset instant ten days out holds for one hour only.
- **CC-5301** — a burst or per-issue 429 opens no hold.
- **CC-5302** — the hold takes its instant from `X-RateLimit-Reset` when
  `Retry-After` is absent.
- **CC-5303** — an unsafe write during a hold is refused with nothing sent.
- **CC-5304** — of two quota 429s, the later reset instant wins; a shorter one
  does not shrink the hold.
- **CC-5305** — a POST answered 429 without `Retry-After` is replayed after
  the backoff with the same body (the JIR-05 pin).
- **CC-5306** — a POST answered with a per-issue 429 is replayed after its
  `Retry-After`.

## Software-route correctness (D535, 2026-10-31)

- **CC-5310** — `JIRA_RECONCILE_WRITES` parses as a boolean, defaults to
  `true`, and is documented in `.env.example`, `server.json` and
  CONFIGURATION.md (env-docs sync).
- **CC-5311** — a recorded id expires 60 s after its write, by the clock
  reading the snapshot is given.
- **CC-5312** — re-recording an id restarts its 60 s.
- **CC-5313** — a snapshot without a clock reading expires nothing.
- **CC-5314** — an applied write is stamped with the server's injected clock
  and gone from the ring once that clock passes 60 s.
- **CC-5315** — `JIRA_RECONCILE_WRITES=false`: an applied write records
  nothing.
- **CC-5316** — recent-write ids reach the software root as the canonical,
  de-duplicated `reconcileIssues` CSV on every page; an empty ring sends no
  parameter.
- **CC-5317** — an issue key in `reconcileIssues` is refused before the wire.
- **CC-5318** — the fake's software routes embed 20 comments per issue and keep
  the real `total`.
- **CC-5319** — the agile fallback leg never carries `reconcileIssues`.
- **CC-5320** — a software read lists issues whose comment page is shorter than
  its `total` or exactly 20 in `commentsCapped`.
- **CC-5321** — a read with no short comment page carries no `commentsCapped`.
- **CC-5322** — off the software root only a `total` above the page counts.
- **CC-5323** — `jira_get_sprint_issues` raises `comments_capped` naming the key
  and `jira_get_comments`, and lists it in `data.commentsCapped`.
- **CC-5324** — a read with complete comments raises no hint and no field.
- **CC-5325** — both software tools send the session ring as `reconcileIssues`.
- **CC-5326** — an expired ring sends no `reconcileIssues`.

## Rich-content loss on a description replace (V3-53, 2026-10-31)

- **CC-5330** — `richTextLoss` names the node and mark types outside the
  writable subset (doc, paragraph, text, hardBreak, heading, bullet and
  ordered lists, listItem, codeBlock, mention; marks strong, em, code, link),
  deduplicated in document order. Implied children (tableRow, tableHeader,
  tableCell, media, taskItem, decisionItem) are not listed; their container
  is. A value that is not an ADF document measures as no loss. Each list is
  capped at 20 entries and the walk stops at the node-depth cap, so a cyclic
  or hostile document ends.
- **CC-5331** — `jira_update_issue` with a string `description` reads the live
  description (raw) first; if it holds anything a string cannot carry, the
  call is refused as `validation` naming the loss (marks as `<type> mark`) and
  nothing is planned or written. Same in plan and apply mode.
- **CC-5332** — with `acceptLoss: true` the update goes through and the plan's
  `diff` row for `description` carries `lost: [...]`.
- **CC-5333** — a lossless replace carries no `lost` key.
- **CC-5334** — a raw ADF document or `null` is not measured: no read precedes
  the write.
- **CC-5335** — `acceptLoss` without a string `description` is refused by the
  schema at path `acceptLoss`.
- **CC-5336** — Data Center stores wiki markup, so nothing is measured and no
  read is spent.
- **CC-5337** — a failed read of the live description fails the call; a loss
  that cannot be measured is not assumed to be none.

## Cancellation bound in the registry (V3-58, 2026-11-07)

- **CC-5350** — every registered tool, called with an already-aborted signal in
  apply mode with every gate open, sends zero requests to the wire; a tool
  that needs Jira answers `kind=transport` "cancelled by the caller", or — a
  paged read — `paging.stopReason: "aborted"` with `partial: true`. A write is
  planned with a live signal first, so the cancel lands on its apply path. The
  contract test names every tool's arguments, so a new tool fails it until it
  has an entry (`src/tools/abort-contract.test.ts`).
- **CC-5351** — the registry binds the call's `signal` and `deadlineAt` onto
  every request of the call, below the profile, project-scope and gate seams.
  A request that names its own `signal` or `deadlineAt` keeps it; an api
  helper that forgets the spread no longer loses cancellation or the budget.
- **CC-5352** — `jira_search` cancelled before its first page answers
  `kind=transport` "cancelled by the caller" instead of `issues: []` with
  `hasMore: false`, which read as a complete, empty result.

## Paging documentation (V3-64, 2026-11-07)

- **CC-5360** — every tool that takes `maxResults` has an entry in the paging
  documentation table (`src/tools/paging-doc.test.ts`); a new paged tool fails
  the test until its cap and continuation are written down.
- **CC-5361** — a capped paged description says "One page per call, max N
  rows", and N equals the cap in its `maxResults` argument (`1…N`, D508), the
  value the handler clamps to. The prose is built from the same constant.
- **CC-5362** — `jira_list_filters` has no cap of its own: its description
  says "50 rows by default (Jira sets the max)" and its argument says Jira may
  send fewer, instead of naming a cap the server does not enforce.
- **CC-5363** — every paged description names the field to continue with
  (`data.nextPageToken`, `data.nextStartAt`, `paging.nextStartAt`,
  `paging.nextPageToken`) and the flag that says more rows exist, where the
  tool has one (`data.partial`, `data.hasMore`, `paging.partial`).

## Write confirmation for every write (V3-42, 2026-11-08)

`JIRA_WRITE_CONFIRM` (D529) and the confirm-prompt layout (D530). Tests:
`src/mcp/write-mode.confirm.test.ts`, `src/mcp/server.test.ts`,
`src/core/settings.test.ts`.

- **CC-5230** — under `elicit` a standard write asks once before Jira is
  touched; the question's first line is the server's action line and the
  body it sends follows on one fenced line.
- **CC-5231** — under `elicit` an irreversible write is asked too, even with
  `JIRA_IRREVERSIBLE_CONFIRM=off`, and the request says it is irreversible.
- **CC-5232** — a declined write sends no unsafe request and spends the plan.
- **CC-5233** — a client without form elicitation, or no confirmer at all, is
  refused with `JIRA_WRITE_CONFIRM` named in message and remediation, the
  plan kept, nobody asked.
- **CC-5234** — under `off`, and with the knob absent, nobody is asked, even
  after a tainted read.
- **CC-5235** — under `tainted` nobody is asked until a gate result branded
  `_untrusted` passed; an unbranded read does not taint; the latch then stays
  for the session.
- **CC-5236** — under `tainted` a plan carrying a before-state taints its own
  apply.
- **CC-5237** — under `tainted` a tainted session with no confirmer is refused,
  never allowed.
- **CC-5238** — `confirmQuote` flattens to one line, drops control, bidi and
  line-separator characters and the fence marks, and clips at 200 characters.
- **CC-5239** — quoted text can neither lead the prompt nor add a line: a
  planted fake action line stays inside the fence.
- **CC-5240** — `JIRA_WRITE_CONFIRM` parses `off|elicit|tainted`, defaults to
  `off`, and any other value is a startup error.
- **CC-5241** — end to end over MCP, a standard write under `elicit` asks the
  client with a field labelled for a write, not a destruction, and honours
  the answer.
