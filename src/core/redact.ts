// The single secret-stripping choke point (ARCHITECTURE.md §Cross-cutting seams,
// THREAT-MODEL.md §Credentials). Everything that leaves the process — log lines,
// `JiraError` messages, plan-mode request captures, journal lines — passes
// through a {@link Redactor} before serialization, so a token cannot surface
// even through a bug at the call site.
//
// Two layers, in this order:
//
//  1. **Registered values** — the API token, the HTTP transport token and every
//     profile token are registered at startup (AUTH.md: exhaustive registration
//     is a requirement, not an optimisation). Each is matched not only raw but
//     also in its JSON-escaped and percent-encoded forms, because the sink that
//     matters is a JSON line and a URL query string: a secret containing a quote
//     or a `+` reaches stderr escaped, and a literal-only match would sail past
//     it.
//  2. **Credential shapes** — `Authorization` echoes, bare `Basic`/`Bearer`
//     credentials and token-bearing query parameters (`os_authType`, `token`,
//     `api_token`, …) are masked by SHAPE, with no registration at all. This is
//     the backstop for the credential nobody remembered to register.
//
// Scope is SECRETS, not PII: accountIds, display names and issue text are
// workspace data the model needs (THREAT-MODEL.md §Redaction scope). Minimising
// those is the shaping contract in TOOLS.md, a different concern with a
// different owner.
//
// The module never throws: it is the last thing that runs before bytes hit a
// sink, and a redactor that can fail is a redactor that gets bypassed.

import type { Redactor, RedactorConfig } from './types.js';

/** Default stand-in written over anything redacted. */
export const DEFAULT_PLACEHOLDER = '[REDACTED]';

/** Marker for a value already visited on the current path. */
const CIRCULAR = '[CIRCULAR]';

/** Marker for a structure deeper than {@link MAX_DEPTH}. */
const TOO_DEEP = '[MAX_DEPTH]';

/**
 * Structures deeper than this are denied wholesale rather than walked.
 *
 * The cap exists for STACK safety on hostile input — cycles are already caught
 * by the visited set, and total size is bounded elsewhere (`JIRA_MAX_RESULT_CHARS`
 * for results, the field set for logs). It must not be tuned as if this walker
 * only saw log fields: `mcp/result.ts` runs the redactor over every tool RESULT
 * and every planned body, where replacing a subtree with a marker is not
 * defence, it is data corruption. The deepest thing this server legitimately
 * carries is an ADF document (`api/adf.ts` §MAX_NODE_DEPTH = 64) nested under a
 * result envelope, so the bound is twice that and still far below any recursion
 * limit.
 */
export const MAX_DEPTH = 128;

/**
 * `Authorization: Basic …` / `"authorization": "Bearer …"` / `Cookie: …`
 * echoes. The header name and the auth scheme survive — knowing that a request
 * carried Basic auth is diagnostic, the credential after it never is. Any
 * scheme word counts, not only the three this server sends: a proxy page
 * quoting `Negotiate <ticket>` or `Token <key>` took the scheme for the value,
 * found no credential in it and left the ticket behind (CC-405).
 */
const AUTH_HEADER_RE =
  /\b(authorization|proxy-authorization)(["']?\s*[:=]\s*["']?)(?:([A-Za-z][\w-]*)(\s+))?([^\s"',;]+)/gi;

/**
 * `Cookie: a=1; b=2` — every pair is a session credential, so the whole value
 * to the end of the line goes, not just the first pair (CC-159).
 */
const COOKIE_HEADER_RE = /\b(cookie|set-cookie)(["']?\s*[:=]\s*["']?)([^\r\n"']+)/gi;

/**
 * `https://user:password@host` — the user survives, the password does not. The
 * password runs to the last `@` before the host: a raw `@` inside it ended the
 * match early and left its tail in the line (CC-565).
 */
const URL_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s/?#]+)@/gi;

/**
 * `https://<token>@host` — a token used as the whole userinfo, no colon. Only a
 * long word shaped like a credential goes; `ssh://git@github.com` and a plain
 * user name stay (CC-565).
 */
const URL_TOKEN_USERINFO_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@?#]{16,})@/gi;

/** A bare `Basic <blob>` / `Bearer <token>` anywhere, header name or not. */
const AUTH_SCHEME_RE = /\b(basic|bearer)(\s+)([A-Za-z0-9\-._~+/=]{8,})/gi;

/**
 * Query/form parameters whose value is a credential wherever it appears.
 * `os_authType`/`os_username`/`os_password` are Atlassian's own URL-auth
 * parameters, named explicitly in ARCHITECTURE.md. Jira's `key`/`id`/`jql`
 * parameters are deliberately absent: they are workspace data, not secrets.
 * A backslash ends the value too: the redactor also runs over serialized JSON,
 * where swallowing the `\` of an escaped quote left a line that no longer
 * parsed (CC-197). A name may carry a `_`/`-` separated prefix (`auth_token`,
 * `x-api-token`, `db_password`), and a `#` fragment starts a parameter too —
 * OAuth's implicit flow puts `access_token` there (CC-404).
 */
const SENSITIVE_NAME =
  '(?:[a-z0-9]+[_-])*(?:os_authtype|os_username|os_password|api[_-]?token|api[_-]?key|(?:access|refresh|id|auth|oauth|session)[_-]?token|client[_-]?secret|password|passwd|pwd|token|secret|jwt|jsessionid)';
const SENSITIVE_PARAM_RE = new RegExp(
  `(^|[?&;#\\s])(${SENSITIVE_NAME})(=)([^&\\s"'#\\\\]*)`,
  'gi',
);

/**
 * The same parameters nested percent-encoded in another parameter's value —
 * `os_destination=%2Fx%3Ftoken%3Dabc`, a login redirect's `returnUrl`. The raw
 * pass saw one `os_destination` parameter and kept the token (CC-566). Only an
 * encoded `?`/`&`/`#` starts one, so `jql=project%3DPROJ` stays.
 */
const ENCODED_PARAM_RE = new RegExp(
  `(%3F|%26|%23)(${SENSITIVE_NAME})(%3D)((?:(?!%26|%23)[^&\\s"'#\\\\])*)`,
  'gi',
);

/**
 * An object key that names a credential the way a parameter would
 * (`password`, `x-api-key`, `refresh_token`). The free-text pass only sees
 * `name=value`, so `{ password: "…" }` in a result or a plan preview kept
 * its value; only the log line was masked, by a second pass over the
 * serialized JSON (CC-564). `nextPageToken` stays: the name must start the key
 * or follow a `_`/`-` separator.
 */
const SENSITIVE_KEY_RE = new RegExp(`^${SENSITIVE_NAME}$`, 'i');

/** An object key that is an auth or cookie header name (CC-564). */
const HEADER_KEY_RE = /^(?:authorization|proxy-authorization|cookie|set-cookie)$/i;

/**
 * Define `key` as an own data property. Plain assignment of `__proto__` sets
 * the prototype instead, and a tenant-named key silently vanished (CC-198).
 */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Own `Error` properties handled explicitly (or dropped, for `stack`). */
const ERROR_INTRINSIC_KEYS: ReadonlySet<string> = new Set(['name', 'message', 'stack']);

/** Stand-in for a property whose getter threw while it was being read. */
const UNREADABLE = '[UNREADABLE]';

/**
 * Own enumerable entries, where reading a property can never throw. A getter
 * that throws is a real shape (proxies, ORM models, lazily-parsed bodies) and
 * this module runs on the way to a sink, where an exception would take down the
 * caller rather than the log line.
 */
function safeEntries(object: object): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const key of Object.keys(object)) {
    try {
      out.push([key, (object as Record<string, unknown>)[key]]);
    } catch {
      out.push([key, UNREADABLE]);
    }
  }
  return out;
}

/** Read a string-ish property defensively; a throwing getter yields `''`. */
function safeString(object: object, key: string): string {
  try {
    const value: unknown = (object as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
  } catch {
    return UNREADABLE;
  }
}

/**
 * Whether a word after an auth header or scheme looks like a credential rather
 * than prose. The shape pass runs over every tool RESULT and planned body, not
 * only log lines, so "Fix basic navigation" or "Cookie: chocolate chip" in an
 * issue summary must survive (CC-155). Tokens, base64 blobs and JWTs carry a
 * digit, a token symbol or an internal case change; English words do not.
 */
function looksLikeCredential(word: string): boolean {
  return /\d/.test(word) || /[+/=._~-]/.test(word) || /[a-z][A-Z]/.test(word);
}

/**
 * Mask credential SHAPES in free text without any registered secret. Exported
 * because `core/errors.ts` needs a floor of protection for the case where no
 * redactor was injected — a missing seam must degrade to less redaction, never
 * to none.
 *
 * Idempotent: the placeholder is not itself a credential shape, so re-running
 * this over its own output changes nothing.
 */
export function stripCredentialShapes(
  text: string,
  placeholder: string = DEFAULT_PLACEHOLDER,
): string {
  return text
    .replace(
      AUTH_HEADER_RE,
      (
        match: string,
        name: string,
        separator: string,
        scheme: string | undefined,
        gap: string | undefined,
        value: string,
      ) => {
        if (looksLikeCredential(value)) {
          return `${name}${separator}${scheme ?? ''}${gap ?? ''}${placeholder}`;
        }
        // No scheme after all: the first word is the credential and the
        // second is prose (`Authorization: abc123 was rejected`).
        if (scheme !== undefined && looksLikeCredential(scheme)) {
          return `${name}${separator}${placeholder}${gap ?? ''}${value}`;
        }
        return match;
      },
    )
    .replace(
      COOKIE_HEADER_RE,
      (match: string, name: string, separator: string, value: string) =>
        looksLikeCredential(value) ? `${name}${separator}${placeholder}` : match,
    )
    .replace(
      URL_USERINFO_RE,
      (_match, scheme: string, user: string) => `${scheme}${user}:${placeholder}@`,
    )
    .replace(URL_TOKEN_USERINFO_RE, (match: string, scheme: string, user: string) =>
      /\d/.test(user) || /[a-z][A-Z]/.test(user) ? `${scheme}${placeholder}@` : match,
    )
    .replace(
      AUTH_SCHEME_RE,
      (match: string, scheme: string, gap: string, value: string) =>
        looksLikeCredential(value) ? `${scheme}${gap}${placeholder}` : match,
    )
    .replace(
      SENSITIVE_PARAM_RE,
      (_match, prefix: string, name: string, eq: string) =>
        `${prefix}${name}${eq}${placeholder}`,
    )
    .replace(
      ENCODED_PARAM_RE,
      (_match, prefix: string, name: string, eq: string) =>
        `${prefix}${name}${eq}${placeholder}`,
    );
}

/**
 * Every literal form a secret can take on the way to a sink: raw, JSON-escaped
 * (what `JSON.stringify` writes into a log line) and percent-encoded (what a
 * query string carries) — with upper- and lowercase hex, and form-encoded
 * (`+` for a space, `!'()~` escaped), since other encoders than ours write
 * those (CC-406). Duplicates are dropped, so an ASCII-only token costs
 * exactly one comparison.
 *
 * A lone UTF-16 surrogate (a token parsed from `"\udc00"` in a JSON response)
 * is percent-encoded as U+FFFD, the way `URLSearchParams` writes it.
 * `encodeURIComponent` throws on it instead, and the throw came from
 * `rebuild` after the value was already recorded, so every later `addSecret`
 * threw too and no secret registered after it was ever masked (CC-1300).
 */
function literalVariants(secret: string): string[] {
  const encoded = encodeURIComponent(toWellFormed(secret));
  const formEncoded = new URLSearchParams([['', secret]]).toString().slice(1);
  const candidates = [
    secret,
    JSON.stringify(secret).slice(1, -1),
    encoded,
    lowerHex(encoded),
    formEncoded,
    lowerHex(formEncoded),
  ];
  return [...new Set(candidates)];
}

/** Replace each lone surrogate with U+FFFD (`String#toWellFormed`, ES2024). */
function toWellFormed(text: string): string {
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '�',
  );
}

/** `%2B` → `%2b`: the hex digits of a percent escape are case-insensitive. */
function lowerHex(encoded: string): string {
  return encoded.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// ---------------------------------------------------------------------------
// Needles that would shred the output they are meant to protect
// ---------------------------------------------------------------------------

/**
 * Below this many characters a registered value stops being a needle and
 * becomes a common substring: it matches inside base64 blobs, issue keys and
 * ordinary prose. That is not only a log problem — `mcp/result.ts` runs the
 * redactor over every tool RESULT, so the collateral is the tenant data the
 * model was supposed to read. Eight is far shorter than any credential
 * Atlassian issues, so a real secret cannot trip it.
 */
export const MIN_DISTINCTIVE_SECRET_LENGTH = 8;

/**
 * A sample of the text this server prints whatever it is talking to: log-line
 * keys and event names (OBSERVABILITY.md), result-envelope keys, and the labels
 * doctor writes on its report. A registered value that is a substring of THIS
 * blanks output the operator needs however long it is — `settings` is eight
 * characters and destroys doctor's own status lines.
 *
 * A heuristic, and deliberately not exhaustive: it only ever raises a warning,
 * never refuses a secret and never skips a replacement, so a miss costs an
 * unexplained wall of placeholders and never a leak.
 */
const OWN_OUTPUT_SPECIMEN = [
  // Log envelope, levels, and the events a run cannot avoid emitting.
  'ts level event cid fields debug info warn error',
  'server_start settings_report tool_call http_request http_response shutdown',
  // Result-envelope and error keys every tool answer carries.
  'ok data error hints kind message remediation',
  // Doctor's report: probe names and the words in its summary line.
  'settings env-file host identity deployment search agile journal token-expiry',
  'probe probes passed failed informational skipped skip fail',
  // Identifiers that appear in nearly every line of output.
  'jira-mcp-ai jira atlassian.net https rest api doctor issue project',
].join(' ');

/** Why a value is a bad literal needle. Not a claim about the value's shape. */
export type RedactionRisk = 'too_short' | 'collides_with_own_output';

/**
 * Would registering `secret` destroy the output it is supposed to protect?
 *
 * Registration is literal substring matching, so `t` — or a placeholder like
 * `settings`, a word this server prints on its own status line — matches
 * everywhere and turns diagnostics into a wall of placeholders. The failure is
 * safe (over-redaction, never under-redaction) but it is exactly what a
 * first-time operator produces by pasting a dummy token, and the output that
 * would have explained it is the output being shredded.
 *
 * The fix deliberately does NOT live in {@link createRedactor}, which goes on
 * registering whatever it is handed. A redactor that quietly declined a needle
 * would leave the operator believing a value is protected when it is not — a
 * usability problem traded for a disclosure one, which is never the right
 * trade here. So this is a PREDICATE, not a policy: `core/settings.ts` calls it
 * during startup validation and raises a warning-severity finding, which
 * doctor prints and which never blocks startup. Redaction stays maximal; the
 * operator just gets told why the output looks like that.
 *
 * Not a credential-shape test either. The space of valid Atlassian credentials
 * is not closed (current API tokens, older short ones, OAuth, PATs), so "this
 * does not look like a token" is a false-alarm generator. Both branches below
 * ask only about the blast radius of the needle itself.
 */
export function redactionRisk(secret: string): RedactionRisk | undefined {
  if (secret === '') return undefined; // registration already ignores it
  if (secret.length < MIN_DISTINCTIVE_SECRET_LENGTH) return 'too_short';
  if (OWN_OUTPUT_SPECIMEN.includes(secret)) return 'collides_with_own_output';
  return undefined;
}

/**
 * Create the redaction choke point.
 *
 * `secrets` are the values known at startup; `addSecret` registers the ones
 * discovered later (a profile token resolved on first use). An empty string is
 * ignored — it would match between every character and blank the output, which
 * is a broken log, not a safe one. Every other value is registered exactly as
 * given, however short or however much of the output it happens to match;
 * {@link redactionRisk} explains why complaining about such a value is startup
 * validation's job and not this function's.
 */
export function createRedactor(config: RedactorConfig = {}): Redactor {
  const placeholder = config.placeholder ?? DEFAULT_PLACEHOLDER;
  const registered = new Set<string>();
  /** Literal needles, longest first: a longer secret must win over its prefix. */
  let needles: string[] = [];

  const rebuild = (): void => {
    const all = new Set<string>();
    for (const secret of registered) {
      for (const variant of literalVariants(secret)) all.add(variant);
    }
    needles = [...all].sort((a, b) => b.length - a.length);
  };

  const addSecret = (value: string): void => {
    if (value === '' || registered.has(value)) return;
    registered.add(value);
    rebuild();
  };

  for (const secret of config.secrets ?? []) addSecret(secret);

  // `replaceAll` with a STRING pattern is a literal replace: no escaping, and a
  // secret full of regex metacharacters cannot turn into a pattern that eats the
  // rest of the line.
  const scrub = (text: string): string => {
    let out = text;
    // A replacement string would expand $& back to the matched secret.
    for (const needle of needles) out = out.replaceAll(needle, () => placeholder);
    return stripCredentialShapes(out, placeholder);
  };

  /**
   * A header value is scrubbed as the header line it was (`Cookie: sid=…`),
   * so the scheme survives and prose under a `cookie` key still does; a value
   * under a credential-named key goes whole (CC-564).
   */
  const maskHeader = (key: string, text: string): string => {
    const prefix = `${key}: `;
    const line = scrub(prefix + text);
    return line.startsWith(prefix) ? line.slice(prefix.length) : placeholder;
  };
  // An array is still the value of its containing key, even when some
  // entries are null or nested arrays. Object members supply their own keys.
  const walk = (
    value: unknown,
    depth: number,
    seen: Set<object>,
    field?: string,
  ): unknown => {
    if (value === null || value === undefined) return value;

    switch (typeof value) {
      case 'string':
        if (field !== undefined) {
          if (HEADER_KEY_RE.test(field)) return maskHeader(field, value);
          if (value !== '' && SENSITIVE_KEY_RE.test(field)) return placeholder;
        }
        return scrub(value);
      case 'boolean':
        return value;
      case 'number':
      case 'bigint':
        // A numeric credential can arrive as a JSON number instead of text.
        if (
          field !== undefined &&
          (SENSITIVE_KEY_RE.test(field) || HEADER_KEY_RE.test(field))
        )
          return placeholder;
        // JSON.stringify cannot represent an ordinary bigint.
        return typeof value === 'bigint' ? value.toString() : value;
      case 'object':
        break;
      case 'undefined':
      case 'function':
      case 'symbol':
        // `undefined` returned above; function / symbol — never serializable,
        // never useful in a log line.
        return placeholder;
    }

    const object: object = value;
    if (depth >= MAX_DEPTH) return TOO_DEEP;
    if (seen.has(object)) return CIRCULAR;

    seen.add(object);
    // Reading an object can throw beyond a property getter: an array index
    // getter, a proxy's `ownKeys` or `getPrototypeOf` trap, a revoked proxy,
    // a `Date.prototype` object that is not a date. That subtree becomes a
    // marker; the throw used to escape, and the logger dropped every field of
    // the line with it (CC-1301).
    try {
      if (object instanceof Date) return new Date(object.getTime());

      if (Array.isArray(object)) {
        // Input-defined map and species constructors must not control the redacted copy.
        const items = object as unknown[];
        const out: unknown[] = [];
        out.length = items.length;
        for (let index = 0; index < out.length; index++) {
          if (index in items) out[index] = walk(items[index], depth + 1, seen, field);
        }
        return out;
      }

      if (object instanceof Error) {
        const out: Record<string, unknown> = {
          name: scrub(safeString(object, 'name')),
          message: scrub(safeString(object, 'message')),
        };
        // Own enumerable extras carry the `JiraError` fields (kind, httpStatus,
        // remediation…). `stack` is dropped on purpose: it is file paths and
        // internals, and log events are metadata-only (OBSERVABILITY.md).
        for (const [key, item] of safeEntries(object)) {
          if (ERROR_INTRINSIC_KEYS.has(key)) continue;
          setOwn(out, scrub(key), walk(item, depth + 1, seen, key));
        }
        return out;
      }

      if (!isPlainObject(object)) {
        // Maps, Sets, buffers, streams, class instances: not guaranteed
        // serializable and not guaranteed free of credentials. Denied whole.
        return placeholder;
      }

      const out: Record<string, unknown> = {};
      for (const [key, item] of safeEntries(object)) {
        // The KEY is scrubbed too — a secret used as a property name leaks
        // exactly as loudly as one used as a value.
        setOwn(out, scrub(key), walk(item, depth + 1, seen, key));
      }
      return out;
    } catch {
      return UNREADABLE;
    } finally {
      seen.delete(object);
    }
  };

  return {
    redact: (value: unknown): unknown => walk(value, 0, new Set<object>()),
    redactString: (text: string): string => scrub(text),
    addSecret,
  };
}
