import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_PLACEHOLDER,
  MAX_DEPTH,
  MIN_DISTINCTIVE_SECRET_LENGTH,
  createRedactor,
  redactionRisk,
  stripCredentialShapes,
} from './redact.js';

const TOKEN = 'ATATT3xFfGF0-super-secret-token-value';

/** The shape and length of a token the API-token page actually hands out. */
const REALISTIC_TOKEN =
  `ATATT${'3xFfGF0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'.repeat(5)}`.slice(0, 192);

describe('createRedactor — registered secrets', () => {
  it('masks a registered secret in free text', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const output = redactor.redactString(`request failed with token ${TOKEN} attached`);

    assert.ok(!output.includes(TOKEN));
    assert.ok(output.includes(DEFAULT_PLACEHOLDER));
  });

  it('masks a registered secret inside a URL query string', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const output = redactor.redactString(
      `https://example.atlassian.net/rest/api/3/myself?api_token=${TOKEN}&expand=groups`,
    );

    assert.ok(!output.includes(TOKEN));
    assert.ok(output.includes('expand=groups'), 'non-secret query data was destroyed');
  });

  it('masks a percent-encoded secret', () => {
    const secret = 'tok en/with+chars';
    const redactor = createRedactor({ secrets: [secret] });
    const output = redactor.redactString(`?t=${encodeURIComponent(secret)}`);

    assert.ok(!output.includes(encodeURIComponent(secret)));
    assert.ok(output.includes(DEFAULT_PLACEHOLDER));
  });

  it('[CC-406] masks a secret percent-encoded with lowercase hex or as a form', () => {
    const secret = 'ATATT3xFfGF0abc+def/ghi=JKL (x)';
    const redactor = createRedactor({ secrets: [secret] });
    for (const spelled of [
      'ATATT3xFfGF0abc%2bdef%2fghi%3dJKL%20(x)',
      'ATATT3xFfGF0abc%2Bdef%2Fghi%3DJKL+%28x%29',
      'ATATT3xFfGF0abc%2bdef%2fghi%3dJKL+%28x%29',
    ]) {
      assert.equal(
        redactor.redactString(`?t=${spelled}&a=1`),
        `?t=${DEFAULT_PLACEHOLDER}&a=1`,
      );
    }
  });

  it('[CC-1300] registers a lone-surrogate secret and every secret after it', () => {
    const poisoned = 'access\uDC00token123';
    const later = 'refreshTokenABC987';
    const redactor = createRedactor({ secrets: [poisoned] });

    assert.doesNotThrow(() => redactor.addSecret(later));
    assert.equal(
      redactor.redactString(`a=${poisoned} b=${later} c=access%EF%BF%BDtoken123`),
      `a=${DEFAULT_PLACEHOLDER} b=${DEFAULT_PLACEHOLDER} c=${DEFAULT_PLACEHOLDER}`,
    );
    assert.equal(
      redactor.redactString(JSON.stringify(poisoned)),
      `"${DEFAULT_PLACEHOLDER}"`,
    );
  });

  it('masks a registered secret inside a serialized JSON blob', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const blob = JSON.stringify({ auth: { headers: { token: TOKEN } }, ok: false });
    const output = redactor.redactString(blob);

    assert.ok(!output.includes(TOKEN));
    assert.equal((JSON.parse(output) as { ok: boolean }).ok, false);
  });

  it('is not defeated by JSON escaping', () => {
    // A token carrying a quote and a backslash reaches a log line ESCAPED. A
    // literal-only match would sail straight past it.
    const secret = 'pa"ss\\word\ttab';
    const redactor = createRedactor({ secrets: [secret] });
    const line = JSON.stringify({ fields: { detail: `auth=${secret}` } });

    assert.ok(
      line.includes('pa\\"ss'),
      'precondition: the secret is escaped in the line',
    );

    const output = redactor.redactString(line);
    assert.ok(!output.includes(secret), 'raw form survived');
    assert.ok(
      !output.includes(JSON.stringify(secret).slice(1, -1)),
      'escaped form survived',
    );
  });

  it('registers secrets discovered later via addSecret', () => {
    const redactor = createRedactor();
    assert.ok(redactor.redactString(TOKEN).includes(TOKEN));

    redactor.addSecret(TOKEN);
    assert.equal(redactor.redactString(TOKEN), DEFAULT_PLACEHOLDER);
  });

  it('ignores an empty secret rather than blanking every line', () => {
    const redactor = createRedactor({ secrets: [''] });
    redactor.addSecret('');
    assert.equal(redactor.redactString('issue PROJ-1 updated'), 'issue PROJ-1 updated');
  });

  it('prefers the longest match when one secret prefixes another', () => {
    const redactor = createRedactor({ secrets: ['abc', 'abcdef'] });
    assert.equal(redactor.redactString('abcdef'), DEFAULT_PLACEHOLDER);
  });

  it('treats a secret full of regex metacharacters literally', () => {
    const secret = '.*+?[](){}|^$';
    const redactor = createRedactor({ secrets: [secret] });

    assert.equal(redactor.redactString(`x${secret}y`), `x${DEFAULT_PLACEHOLDER}y`);
    assert.equal(redactor.redactString('anything else'), 'anything else');
  });

  it('honours a custom placeholder', () => {
    const redactor = createRedactor({ secrets: [TOKEN], placeholder: '***' });
    assert.equal(redactor.redactString(TOKEN), '***');
  });

  it('keeps replacement patterns literal in custom placeholders', () => {
    const placeholder = "[$& $$ $` $']";
    const redactor = createRedactor({ secrets: ['<sample>'], placeholder });
    const text = 'left <sample> and <sample> right';
    const expected = `left ${placeholder} and ${placeholder} right`;

    assert.equal(redactor.redactString(text), expected);
    assert.deepEqual(redactor.redact({ text }), { text: expected });
  });

  it('is idempotent', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const once = redactor.redactString(`Authorization: Basic ${TOKEN}`);
    assert.equal(redactor.redactString(once), once);
  });
});

describe('redactionRisk — needles that shred the output they protect', () => {
  it('CC-76: flags a one-character token, which is still redacted', () => {
    // Reproduction: the installed CLI with JIRA_API_TOKEN=t printed
    // `se[REDACTED][REDACTED]ings: 5 JIRA_* variables presen[REDACTED]`.
    assert.equal(redactionRisk('t'), 'too_short');

    const redactor = createRedactor({ secrets: ['t'] });
    const output = redactor.redactString('settings: 5 JIRA_* variables present');
    assert.ok(
      !output.includes('t'),
      'safety is not traded away: the short secret is still scrubbed',
    );
  });

  it('CC-76: flags a token long enough to pass but printed by the server itself', () => {
    const secret = 'settings';
    assert.ok(
      secret.length >= MIN_DISTINCTIVE_SECRET_LENGTH,
      'precondition: long enough',
    );
    assert.equal(redactionRisk(secret), 'collides_with_own_output');

    const redactor = createRedactor({ secrets: [secret] });
    assert.equal(
      redactor.redactString('[ ok ] settings: 5 JIRA_* variables present'),
      `[ ok ] ${DEFAULT_PLACEHOLDER}: 5 JIRA_* variables present`,
    );
  });

  it('CC-76: leaves a realistic 192-character API token unflagged', () => {
    assert.equal(REALISTIC_TOKEN.length, 192);
    assert.equal(redactionRisk(REALISTIC_TOKEN), undefined);

    const redactor = createRedactor({ secrets: [REALISTIC_TOKEN] });
    assert.equal(
      redactor.redactString(`auth=${REALISTIC_TOKEN} sent`),
      `auth=${DEFAULT_PLACEHOLDER} sent`,
    );
  });

  it('measures blast radius, not credential shape', () => {
    // A short dummy is flagged whatever it spells; a long value that never
    // appears in this server's own output is not, however little it looks like
    // an Atlassian token — the space of valid credentials is not closed.
    assert.equal(redactionRisk('test'), 'too_short');
    assert.equal(
      redactionRisk('A'.repeat(MIN_DISTINCTIVE_SECRET_LENGTH - 1)),
      'too_short',
    );
    assert.equal(redactionRisk('A'.repeat(MIN_DISTINCTIVE_SECRET_LENGTH)), undefined);
    assert.equal(redactionRisk('correct horse battery staple'), undefined);
  });

  it('says nothing about the empty string, which registration drops anyway', () => {
    assert.equal(redactionRisk(''), undefined);
  });

  it('never refuses a registration: a flagged value is redacted like any other', () => {
    const redactor = createRedactor();
    redactor.addSecret('t');
    redactor.addSecret('settings');

    assert.equal(redactor.redactString('t'), DEFAULT_PLACEHOLDER);
    assert.equal(redactor.redactString('settings'), DEFAULT_PLACEHOLDER);
  });
});

describe('stripCredentialShapes', () => {
  it('masks an Authorization header value but keeps name and scheme', () => {
    const output = stripCredentialShapes('Authorization: Basic dXNlckB4LmNvbTp0b2tlbg==');

    assert.ok(output.startsWith('Authorization: Basic '));
    assert.ok(!output.includes('dXNlckB4LmNvbTp0b2tlbg=='));
  });

  it('masks a bearer token that was never registered', () => {
    const output = stripCredentialShapes(
      'sent Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig now',
    );

    assert.ok(!output.includes('eyJhbGciOiJIUzI1NiJ9.payload.sig'));
    assert.ok(output.includes('Bearer '));
  });

  it('masks Atlassian URL-auth and token-bearing query parameters', () => {
    const output = stripCredentialShapes(
      '/rest/api/3/myself?os_authType=basic&os_password=hunter2&jql=project%3DPROJ',
    );

    assert.ok(!output.includes('hunter2'));
    assert.ok(output.includes('jql=project%3DPROJ'), 'workspace data must survive');
  });

  it('masks a Cookie echo', () => {
    const output = stripCredentialShapes('cookie: JSESSIONID=8A1B2C3D4E5F');
    assert.ok(!output.includes('8A1B2C3D4E5F'));
  });

  it('[CC-155] leaves prose that merely follows an auth word intact', () => {
    // The shape pass runs over every tool result: an issue summary is not a header.
    for (const text of [
      'Fix basic navigation in settings',
      'Bearer instruments review',
      'Authorization: pending manager approval',
      'Cookie: chocolate chip',
    ]) {
      assert.equal(stripCredentialShapes(text), text);
    }
    assert.equal(
      stripCredentialShapes('Basic dXNlckBleC5jb20='),
      `Basic ${DEFAULT_PLACEHOLDER}`,
    );
    assert.equal(
      stripCredentialShapes('Bearer abcDEFghiJKL'),
      `Bearer ${DEFAULT_PLACEHOLDER}`,
    );
  });

  it('[CC-159] masks every cookie pair and the password in URL userinfo', () => {
    const cookies = stripCredentialShapes(
      'cookie: JSESSIONID=8A1B; atl.xsrf.token=abc|x; cloud.session.token=eyJhbGci',
    );
    assert.equal(cookies, `cookie: ${DEFAULT_PLACEHOLDER}`);

    const url = stripCredentialShapes('clone https://bob:hunter2@git.example/x now');
    assert.equal(url, `clone https://bob:${DEFAULT_PLACEHOLDER}@git.example/x now`);
    assert.equal(
      stripCredentialShapes('https://host:8080/path'),
      'https://host:8080/path',
    );
  });

  it('[CC-404] masks prefixed credential parameters and ones in a URL fragment', () => {
    for (const [text, kept] of [
      ['https://x/cb?id_token=eyJhbGciOiJIUzI1NiJ9.e30.sig', 'https://x/cb?id_token='],
      [
        'https://x/cb#access_token=eyJhbGciOiJIUzI1NiJ9.e30.sig',
        'https://x/cb#access_token=',
      ],
      ['auth_token=SuperSecret99', 'auth_token='],
      ['x-api-token=SuperSecret99', 'x-api-token='],
      ['?api_key=SuperSecret99&jql=x', '?api_key='],
      ['?apiKey=SuperSecret99', '?apiKey='],
      ['oauth_token=SuperSecret99', 'oauth_token='],
      ['sessionToken=SuperSecret99', 'sessionToken='],
      ['db_password=SuperSecret99', 'db_password='],
    ] as const) {
      const output = stripCredentialShapes(text);
      assert.ok(!output.includes('SuperSecret99') && !output.includes('e30.sig'), text);
      assert.ok(output.startsWith(`${kept}${DEFAULT_PLACEHOLDER}`), output);
    }
    assert.ok(stripCredentialShapes('?api_key=a&jql=x').endsWith('&jql=x'));
    // Workspace parameters and prose are not credentials.
    for (const text of [
      '?jql=project%3DPROJ&key=PROJ-1&id=10001&monkey=1',
      'token_type=bearer',
      'see #12 and token budget=5',
    ]) {
      assert.equal(stripCredentialShapes(text), text);
    }
  });

  it('[CC-405] masks the credential after any Authorization scheme', () => {
    assert.equal(
      stripCredentialShapes('Authorization: Negotiate YIIGhgYJKoZIhvcSAQICAQBuggZ1'),
      `Authorization: Negotiate ${DEFAULT_PLACEHOLDER}`,
    );
    assert.equal(
      stripCredentialShapes('proxy-authorization: Token abc123def456, retry'),
      `proxy-authorization: Token ${DEFAULT_PLACEHOLDER}, retry`,
    );
    // A scheme-less credential followed by prose still loses the credential.
    assert.equal(
      stripCredentialShapes('Authorization: abc123def456 was rejected'),
      `Authorization: ${DEFAULT_PLACEHOLDER} was rejected`,
    );
    assert.equal(
      stripCredentialShapes('Authorization: abc123def456'),
      `Authorization: ${DEFAULT_PLACEHOLDER}`,
    );
    assert.equal(
      stripCredentialShapes('Authorization: pending manager approval'),
      'Authorization: pending manager approval',
    );
  });

  it('leaves ordinary text alone', () => {
    const text = 'GET /rest/api/3/issue/{key} → 200 in 143 ms';
    assert.equal(stripCredentialShapes(text), text);
  });
});

describe('createRedactor — deep values', () => {
  it('walks nested objects and arrays', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const output = redactor.redact({
      profile: { name: 'default', token: TOKEN },
      history: [{ token: TOKEN }, 'clean'],
    });

    assert.ok(!JSON.stringify(output).includes(TOKEN));
    assert.equal(JSON.stringify(output).includes('"name":"default"'), true);
  });

  it('scrubs object keys as well as values', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const output = redactor.redact({ [TOKEN]: 'value' }) as Record<string, unknown>;

    assert.deepEqual(Object.keys(output), [DEFAULT_PLACEHOLDER]);
  });

  it('passes numbers and booleans through and stringifies bigint', () => {
    const redactor = createRedactor();
    assert.deepEqual(redactor.redact({ n: 42, b: true, big: 9_007_199_254_740_993n }), {
      n: 42,
      b: true,
      big: '9007199254740993',
    });
  });

  it('preserves null and undefined', () => {
    const redactor = createRedactor();
    assert.deepEqual(redactor.redact({ a: null, b: undefined }), {
      a: null,
      b: undefined,
    });
  });

  it('copies Date values', () => {
    const redactor = createRedactor();
    const output = redactor.redact({ at: new Date(1_700_000_000_000) }) as { at: Date };

    assert.ok(output.at instanceof Date);
    assert.equal(output.at.getTime(), 1_700_000_000_000);
  });

  it('denies non-plain objects wholesale', () => {
    const redactor = createRedactor();
    const output = redactor.redact({
      map: new Map([['token', TOKEN]]),
      set: new Set([TOKEN]),
    });

    assert.deepEqual(output, { map: DEFAULT_PLACEHOLDER, set: DEFAULT_PLACEHOLDER });
    assert.ok(!JSON.stringify(output).includes(TOKEN));
  });

  it('replaces functions and symbols with the placeholder', () => {
    const redactor = createRedactor();
    assert.deepEqual(redactor.redact({ fn: () => TOKEN, sym: Symbol('s') }), {
      fn: DEFAULT_PLACEHOLDER,
      sym: DEFAULT_PLACEHOLDER,
    });
  });

  it('marks cycles instead of recursing forever', () => {
    const redactor = createRedactor();
    const node: Record<string, unknown> = { name: 'root' };
    node.self = node;

    const output = redactor.redact(node) as Record<string, unknown>;
    assert.equal(output.self, '[CIRCULAR]');
  });

  it('denies structures deeper than the depth cap', () => {
    const redactor = createRedactor();
    let deep: Record<string, unknown> = { token: TOKEN };
    for (let i = 0; i < MAX_DEPTH + 8; i += 1) deep = { next: deep };

    const serialized = JSON.stringify(redactor.redact(deep));
    assert.ok(serialized.includes('[MAX_DEPTH]'));
    assert.ok(!serialized.includes(TOKEN));
  });

  it('carries a nested ADF document through unchanged', () => {
    // The redactor is not only a log filter: `mcp/result.ts` runs it over
    // every tool RESULT, so a depth cap tuned for log fields would silently
    // amputate real data. This is what `jira_get_issue({ raw: true })` returns
    // for a description holding a nested bulleted list with a link — twelve
    // levels below the envelope root. // synthetic
    const redactor = createRedactor({ secrets: [TOKEN] });
    const text = (value: string, marks?: unknown[]): unknown =>
      marks ? { type: 'text', text: value, marks } : { type: 'text', text: value };
    const paragraph = (child: unknown): unknown => ({
      type: 'paragraph',
      content: [child],
    });
    const list = (child: unknown): unknown => ({
      type: 'bulletList',
      content: [{ type: 'listItem', content: [child] }],
    });
    const envelope = {
      ok: true,
      data: {
        key: 'ABC-1',
        fields: {
          description: {
            type: 'doc',
            version: 1,
            content: [
              list(
                list(
                  paragraph(
                    text('spec', [
                      {
                        type: 'link',
                        attrs: { href: 'https://example.atlassian.net/wiki/x' },
                      },
                    ]),
                  ),
                ),
              ),
            ],
          },
        },
      },
    };

    assert.deepEqual(redactor.redact(envelope), envelope);
    assert.ok(!JSON.stringify(redactor.redact(envelope)).includes('[MAX_DEPTH]'));
  });

  it('projects an Error without its stack and keeps own fields', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const error = Object.assign(new Error(`bad token ${TOKEN}`), {
      kind: 'auth',
      httpStatus: 401,
    });

    const output = redactor.redact(error) as Record<string, unknown>;

    assert.equal(output.name, 'Error');
    assert.equal(typeof output.message, 'string');
    assert.ok(!(output.message as string).includes(TOKEN));
    assert.equal(output.kind, 'auth');
    assert.equal(output.httpStatus, 401);
    assert.equal(output.stack, undefined, 'the stack must never reach a sink');
  });

  it('never throws on a property whose getter throws', () => {
    const redactor = createRedactor();
    const hostile = {
      get boom(): string {
        throw new Error('nope');
      },
      safe: 'kept',
    };

    const output = redactor.redact(hostile) as Record<string, unknown>;
    assert.equal(output.boom, '[UNREADABLE]');
    assert.equal(output.safe, 'kept');
  });

  it('[CC-1301] marks an object it cannot read and keeps its siblings', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    const getterArray: unknown[] = [];
    Object.defineProperty(getterArray, 0, {
      get(): never {
        throw new Error('nope');
      },
      enumerable: true,
    });
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();
    const keyless = new Proxy(
      {},
      {
        ownKeys(): never {
          throw new Error('nope');
        },
      },
    );

    let output: Record<string, unknown> = {};
    assert.doesNotThrow(() => {
      output = redactor.redact({
        getterArray,
        fakeDate: Object.create(Date.prototype) as unknown,
        revoked: revocable.proxy,
        keyless,
        nested: { list: [1, getterArray] },
        safe: `kept ${TOKEN}`,
      }) as Record<string, unknown>;
    });
    assert.deepEqual(output, {
      getterArray: '[UNREADABLE]',
      fakeDate: '[UNREADABLE]',
      revoked: '[UNREADABLE]',
      keyless: '[UNREADABLE]',
      nested: { list: [1, '[UNREADABLE]'] },
      safe: `kept ${DEFAULT_PLACEHOLDER}`,
    });
  });

  it('survives an Error whose name or message is not a string, or throws', () => {
    // `name` / `message` are read through the same defensive path as any
    // other property: a non-string becomes an empty string, a throwing getter
    // the unreadable marker — and the redactor itself never throws.
    const redactor = createRedactor({ secrets: [TOKEN] });

    const oddName = new Error(`with ${TOKEN}`);
    Object.defineProperty(oddName, 'name', { value: 42, enumerable: false });
    const oddOutput = redactor.redact(oddName) as Record<string, unknown>;
    assert.equal(oddOutput.name, '');
    assert.equal(oddOutput.message, `with ${DEFAULT_PLACEHOLDER}`);

    const hostile = new Error('irrelevant');
    Object.defineProperty(hostile, 'message', {
      get(): string {
        throw new Error('nope');
      },
      enumerable: false,
    });
    const hostileOutput = redactor.redact(hostile) as Record<string, unknown>;
    assert.equal(hostileOutput.name, 'Error');
    assert.equal(hostileOutput.message, '[UNREADABLE]');
  });

  it('redacts a bare string or leaves a primitive untouched', () => {
    const redactor = createRedactor({ secrets: [TOKEN] });
    assert.equal(redactor.redact(TOKEN), DEFAULT_PLACEHOLDER);
    assert.equal(redactor.redact(7), 7);
  });
});

describe('createRedactor — serialized JSON', () => {
  it('[CC-197] a credential parameter before an escaped quote leaves the line parseable', () => {
    const redactor = createRedactor();
    const line = JSON.stringify({ issueKey: 'ABC-1 token=x"', tool: 'x password=a"y' });

    const redacted = redactor.redactString(line);

    assert.deepEqual(JSON.parse(redacted), {
      issueKey: 'ABC-1 token=[REDACTED]"',
      tool: 'x password=[REDACTED]"y',
    });
  });

  it('[CC-198] a __proto__ key survives redaction as an own property', () => {
    const redactor = createRedactor();
    const data: unknown = JSON.parse(
      '{"properties":{"__proto__":{"note":"tenant value"},"other":1}}',
    );

    const redacted = redactor.redact(data);

    assert.equal(
      JSON.stringify(redacted),
      '{"properties":{"__proto__":{"note":"tenant value"},"other":1}}',
    );
  });
});

describe('createRedactor — credential-named keys', () => {
  it('[CC-564] masks a value under a header or credential-named key', () => {
    const redactor = createRedactor();

    const redacted = redactor.redact({
      Authorization: 'Token abc123def',
      'proxy-authorization': 'abc123def',
      'set-cookie': ['sid=abc123def', 'theme=dark1'],
      Cookie: 'chocolate chip',
      'x-api-key': 'abc123def',
      password: 'not-a-real-pass',
      refresh_token: 'r-abc123def',
      clientSecret: 'abc123def',
      nested: { db_password: 'fixture-pass' },
    });

    assert.deepEqual(redacted, {
      Authorization: `Token ${DEFAULT_PLACEHOLDER}`,
      'proxy-authorization': DEFAULT_PLACEHOLDER,
      'set-cookie': [DEFAULT_PLACEHOLDER, DEFAULT_PLACEHOLDER],
      Cookie: 'chocolate chip',
      'x-api-key': DEFAULT_PLACEHOLDER,
      password: DEFAULT_PLACEHOLDER,
      refresh_token: DEFAULT_PLACEHOLDER,
      clientSecret: DEFAULT_PLACEHOLDER,
      nested: { db_password: DEFAULT_PLACEHOLDER },
    });
  });

  it('applies the same masking rules to Error extras as to ordinary metadata', () => {
    const redactor = createRedactor();
    const extras = {
      clientSecret: '<sample>',
      'x-api-key': '<sample>',
      'set-cookie': ['sid=sample', 'theme=sample'],
      httpStatus: 403,
    };
    const error = Object.assign(new Error('Denied'), extras);
    const result = redactor.redact({ error });

    assert.deepEqual(result, {
      error: {
        name: 'Error',
        message: 'Denied',
        clientSecret: DEFAULT_PLACEHOLDER,
        'x-api-key': DEFAULT_PLACEHOLDER,
        'set-cookie': [DEFAULT_PLACEHOLDER, DEFAULT_PLACEHOLDER],
        httpStatus: 403,
      },
    });
    assert.equal(error.clientSecret, '<sample>');
    assert.deepEqual(error['set-cookie'], ['sid=sample', 'theme=sample']);
  });

  it('masks numeric credentials without changing counters or boolean flags', () => {
    const redactor = createRedactor({ placeholder: '<hidden>' });
    const input = {
      password: 0,
      clientSecret: [42, [42n], false],
      Authorization: 42n,
      nextPageToken: 42,
      count: 42n,
    };
    assert.deepEqual(redactor.redact(input), {
      password: '<hidden>',
      clientSecret: ['<hidden>', ['<hidden>'], false],
      Authorization: '<hidden>',
      nextPageToken: 42,
      count: '42',
    });
  });

  it('keeps the field name through mixed and nested arrays without masking unrelated data', () => {
    const input = {
      Cookie: ['sid=sample', null, ['theme=sample'], { label: 'primary' }],
      clientSecret: ['<sample>', false, ['<sample>'], { label: 'secondary' }],
      nextPageToken: ['page', null],
    };
    const before = structuredClone(input);
    const redactor = createRedactor();
    const expected = {
      Cookie: [DEFAULT_PLACEHOLDER, null, [DEFAULT_PLACEHOLDER], { label: 'primary' }],
      clientSecret: [
        DEFAULT_PLACEHOLDER,
        false,
        [DEFAULT_PLACEHOLDER],
        { label: 'secondary' },
      ],
      nextPageToken: ['page', null],
    };
    assert.deepEqual(redactor.redact(input), expected);
    assert.deepEqual(redactor.redact(Object.assign(new Error('Denied'), input)), {
      name: 'Error',
      message: 'Denied',
      ...expected,
    });
    assert.deepEqual(input, before);
  });

  it('projects arrays without delegating to their own map or constructor', () => {
    const values = ['<sample>'];
    values.length = 3;
    values[2] = '<sample>';
    let called = false;
    Object.defineProperty(values, 'map', {
      value: () => {
        called = true;
        return values;
      },
    });
    Object.defineProperty(values, 'constructor', {
      get() {
        throw new Error('unexpected constructor lookup');
      },
    });

    const result = createRedactor().redact({ clientSecret: values });
    const expected = [DEFAULT_PLACEHOLDER];
    expected.length = 3;
    expected[2] = DEFAULT_PLACEHOLDER;
    assert.deepEqual(result, { clientSecret: expected });
    assert.equal(called, false);
    assert.equal(values[0], '<sample>');
  });

  it('keeps cycle protection when redacting header arrays', () => {
    const values: unknown[] = ['sid=sample'];
    values.push(values);
    assert.deepEqual(createRedactor().redact({ Cookie: values }), {
      Cookie: [DEFAULT_PLACEHOLDER, '[CIRCULAR]'],
    });
  });

  it('redacts nested sensitive values in structured header metadata', () => {
    const redactor = createRedactor();
    const input = {
      headers: {
        Cookie: {
          count: 3,
          nested: {
            password: '<sample>',
          },
        },
        Authorization: [{ label: 'primary', clientSecret: '<sample>' }, null],
      },
    };
    const snapshot = structuredClone(input);
    const expected = {
      headers: {
        Cookie: {
          count: 3,
          nested: {
            password: DEFAULT_PLACEHOLDER,
          },
        },
        Authorization: [{ label: 'primary', clientSecret: DEFAULT_PLACEHOLDER }, null],
      },
    };

    assert.deepEqual(redactor.redact(input), expected);
    assert.deepEqual(input, snapshot);
  });

  it('[CC-564] leaves workspace keys that only contain a credential word', () => {
    const redactor = createRedactor();
    const data = {
      nextPageToken: 'CAEaAggD',
      tokenFile: '/home/me/.jira-token',
      token_expiry_warning: 'in 3 days',
      password: '',
      secret: false,
      token: { kind: 'plan' },
      key: 'PROJ-1',
    };

    assert.deepEqual(redactor.redact(data), data);
  });
});

describe('stripCredentialShapes — URL userinfo', () => {
  it('[CC-565] masks a password with an @ in it and a token used as the user', () => {
    assert.equal(
      stripCredentialShapes('clone https://bob:fixture@pass@git.example/x now'),
      `clone https://bob:${DEFAULT_PLACEHOLDER}@git.example/x now`,
    );
    assert.equal(
      stripCredentialShapes('GET https://ATATT3xFfGF0abc123@acme.atlassian.net/rest'),
      `GET https://${DEFAULT_PLACEHOLDER}@acme.atlassian.net/rest`,
    );
  });

  it('[CC-565] leaves a plain user name, a short user and a query @', () => {
    const text = [
      'ssh://git@github.com/x',
      'https://jira-service-account@host/x',
      'https://host/browse?mail=a@b.example',
      'https://host:8443/x?by=me@corp',
    ].join(' ');

    assert.equal(stripCredentialShapes(text), text);
  });
});

describe('stripCredentialShapes — percent-encoded parameters', () => {
  it('[CC-566] masks a credential parameter nested in an encoded redirect', () => {
    assert.equal(
      stripCredentialShapes(
        'GET /login?os_destination=%2Fx%3Ftoken%3Dabc123def%26page%3D2 302',
      ),
      `GET /login?os_destination=%2Fx%3Ftoken%3D${DEFAULT_PLACEHOLDER}%26page%3D2 302`,
    );
    assert.equal(
      stripCredentialShapes('returnUrl=https%3A%2F%2Fapp%2Fcb%23access_token%3DeyJabc'),
      `returnUrl=https%3A%2F%2Fapp%2Fcb%23access_token%3D${DEFAULT_PLACEHOLDER}`,
    );
  });

  it('[CC-566] leaves an encoded JQL clause and an encoded non-credential parameter', () => {
    const text = 'GET /search/jql?jql=project%3DPROJ%26x%3D1 and r=%2Fx%3Fpage%3D2';

    assert.equal(stripCredentialShapes(text), text);
  });
});
