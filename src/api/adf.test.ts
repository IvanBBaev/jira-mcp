// ADF unit suite (TESTING.md §Suites 1). Ported from servicenow-mcp's
// `test/jira-adf.test.js`, plus one named test per mandatory delta of
// JIRA-API.md §ADF — the donor never saw `table`, `codeBlock`, `panel`,
// `media`, `taskList`, `emoji`, `status` or `date`.
//
// Every ADF object below is a SYNTHETIC fixture: hand-built from the node
// shapes Atlassian documents, because the scratch site that would let
// `scripts/record-fixture.mjs` (WP-41) record real ones does not exist until
// Gate C. Blocks that mimic a recorded response carry a `synthetic: true`
// comment, matching the marker recorded fixtures use for hand-crafted entries
// (TESTING.md §Fixtures).
//
// Examples only: every generated case lives in `adf.property.test.ts`.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  adfFromMarkdown,
  adfFromText,
  adfToMarkdown,
  adfToText,
  DEPTH_LIMIT_MARKER,
  extractMentions,
  isAdfDoc,
  MAX_LIST_INDENT_DEPTH,
  MAX_LOSS_TYPES,
  renderAdfDocs,
  richTextLoss,
  toAdf,
  type AdfNode,
  type MentionTarget,
} from './adf.js';
import { JiraError } from '../core/types.js';

/** `{ type: 'paragraph', content: [{ type: 'text', text }] }`, for brevity. */
function para(text: string): AdfNode {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

function doc(...content: AdfNode[]): AdfNode {
  return { type: 'doc', version: 1, content };
}

// ---------------------------------------------------------------------------
// Donor parity
// ---------------------------------------------------------------------------

test('donor parity: text, hardBreak, strings, arrays and primitives', () => {
  assert.equal(adfToText({ type: 'text', text: 'hi' }), 'hi');
  assert.equal(adfToText('raw'), 'raw');
  assert.equal(
    adfToText([
      { type: 'text', text: 'x' },
      { type: 'text', text: 'y' },
    ]),
    'xy',
  );
  assert.equal(adfToText(42), '');
  assert.equal(adfToText(true), '');
  // A hardBreak alone is nothing but a line ending, and the delta below trims
  // trailing whitespace — the donor returned '\n' here.
  assert.equal(adfToText({ type: 'hardBreak' }), '');
  assert.equal(adfToText(doc(para('a'), para('b'))), 'a\nb');
});

test('CC-08 null, undefined and an empty doc flatten to an empty string', () => {
  assert.equal(adfToText(null), '');
  assert.equal(adfToText(undefined), '');
  assert.equal(adfToText({ type: 'doc', version: 1, content: [] }), '');
  assert.equal(adfToText({}), '[unknown]');
  // Never the string "undefined".
  assert.ok(!adfToText(null).includes('undefined'));
});

test('delta: the flattened document carries no trailing newline', () => {
  assert.equal(adfToText(doc(para('hello'))), 'hello');
  assert.equal(adfToText(adfFromText('hello')), 'hello');
});

// ---------------------------------------------------------------------------
// Inline node deltas
// ---------------------------------------------------------------------------

test('CC-07 mention falls back to the accountId when the display name is absent', () => {
  // synthetic: true — mention attrs as Jira Cloud emits them.
  assert.equal(
    adfToText({ type: 'mention', attrs: { id: 'x', text: '@Alice' } }),
    '@Alice',
  );
  assert.equal(
    adfToText({ type: 'mention', attrs: { id: '5b10a2844c20165700ede21g' } }),
    '@5b10a2844c20165700ede21g',
  );
  // A displayName-shaped attr without the leading @ still renders as a mention.
  assert.equal(adfToText({ type: 'mention', attrs: { displayName: 'Bob' } }), '@Bob');
  // Neither name nor id: nothing, rather than a stray '@'.
  assert.equal(adfToText({ type: 'mention' }), '');
  assert.equal(adfToText({ type: 'mention', attrs: { text: '' } }), '');
});

test('delta: emoji renders its shortName (the donor dropped it)', () => {
  assert.equal(
    adfToText({ type: 'emoji', attrs: { shortName: ':tada:', text: '🎉' } }),
    ':tada:',
  );
  // No shortName recorded — the rendered character is still better than nothing.
  assert.equal(adfToText({ type: 'emoji', attrs: { text: '🎉' } }), '🎉');
  assert.equal(adfToText({ type: 'emoji' }), '');
});

test('CC-07 blank labels do not hide readable mention and emoji fallbacks', () => {
  const source = doc(
    para2(
      { type: 'mention', attrs: { text: ' \t', displayName: 'Ada' } },
      { type: 'text', text: ' and ' },
      { type: 'mention', attrs: { id: ' ', accountId: 'user-2', text: '\u00a0' } },
      { type: 'text', text: ' ' },
      { type: 'emoji', attrs: { shortName: '\n', text: '🎉' } },
      { type: 'mention', attrs: { displayName: ' ', id: ' ' } },
    ),
  );
  for (const render of [adfToText, adfToMarkdown]) {
    assert.equal(render(source), '@Ada and @user-2 🎉');
  }
});

test('blank smart card labels fall through without trimming a resolved title', () => {
  const url = 'https://x.test/issue';
  const card = (attrs: Record<string, unknown>): AdfNode => ({
    type: 'inlineCard',
    attrs: { title: ' \t', url, ...attrs },
  });
  const resolved = doc(
    para2({ type: 'text', text: 'Read' }, card({ data: { name: ' the *guide* ' } }), {
      type: 'text',
      text: 'today',
    }),
  );
  assert.equal(adfToText(resolved), 'Read the *guide* today');
  assert.equal(adfToMarkdown(resolved), 'Read the \\*guide\\* today');
  for (const render of [adfToText, adfToMarkdown]) {
    assert.equal(
      render(card({ data: { name: ' ', url: 'https://x.test/resolved' } })),
      'https://x.test/resolved',
    );
    assert.equal(render(card({ data: { name: '\n', url: '\u00a0' } })), url);
  }
});

test('blank media labels retain the filename or id without exposing the URL', () => {
  const media = (attrs: Record<string, unknown>): AdfNode => ({
    type: 'mediaInline',
    attrs: { alt: ' ', id: 'abc-123', url: 'https://x.invalid/file', ...attrs },
  });
  const legacy = media({ __fileName: 'notes.txt' });
  const nested = media({ __fileName: '\t', file: { name: 'slides.pdf' } });
  const byId = media({ file: { name: '\u00a0' } });
  assert.equal(adfToText(legacy), '[media: notes.txt]');
  assert.equal(adfToText(nested), '[media: slides.pdf]');
  assert.equal(adfToText(byId), '[media: id=abc-123]');
  assert.equal(adfToMarkdown(byId), '\\[media: id=abc-123\\]');
});

test('delta: status renders its text (the donor dropped it)', () => {
  assert.equal(
    adfToText({ type: 'status', attrs: { text: 'In Progress', color: 'blue' } }),
    'In Progress',
  );
  assert.equal(adfToText({ type: 'status' }), '');
});

test('delta: date renders an ISO calendar date (the donor dropped it)', () => {
  // attrs.timestamp is epoch milliseconds, as a string.
  assert.equal(
    adfToText({ type: 'date', attrs: { timestamp: '1786233600000' } }),
    '2026-08-09',
  );
  assert.equal(
    adfToText({ type: 'date', attrs: { timestamp: 1786233600000 } }),
    '2026-08-09',
  );
  // Garbage never throws: the raw value survives, or nothing does.
  assert.equal(adfToText({ type: 'date', attrs: { timestamp: 'soon' } }), 'soon');
  assert.equal(adfToText({ type: 'date', attrs: { timestamp: 1e20 } }), '');
  assert.equal(adfToText({ type: 'date' }), '');
});

test('ADF dates distinguish a blank timestamp from an explicit Unix epoch', () => {
  const date = (timestamp: string | number): AdfNode => ({
    type: 'date',
    attrs: { timestamp },
  });
  const source = doc(
    para2({ type: 'text', text: 'Due: ' }, date(''), date(' \t '), {
      type: 'text',
      text: '(pending)',
    }),
  );
  for (const render of [adfToText, adfToMarkdown]) {
    assert.equal(render(source), 'Due: (pending)');
    assert.equal(render(date('0')), '1970-01-01');
    assert.equal(render(date(0)), '1970-01-01');
    assert.equal(render(date('-1')), '1969-12-31');
  }
});

test('a text node without text, or with marks that are not records, renders as plain text', () => {
  const odd = doc({
    type: 'paragraph',
    content: [
      { type: 'text', text: 't', marks: ['strong', { type: 'strong' }] },
      { type: 'text' },
      { type: 'text', text: 5 } as unknown as AdfNode,
    ],
  });
  // The string mark is skipped, the record one applies; the two textless
  // nodes contribute nothing rather than "undefined" or "5".
  assert.equal(adfToMarkdown(odd), '**t**');
  assert.equal(adfToText(odd), 't');
});

test('cards render the title when Jira resolved one, the URL otherwise', () => {
  const url = 'https://example.atlassian.net/browse/ABC-1';
  assert.equal(adfToText({ type: 'inlineCard', attrs: { url } }), url);
  assert.equal(
    adfToText({ type: 'inlineCard', attrs: { url, title: 'ABC-1: Login' } }),
    'ABC-1: Login',
  );
  assert.equal(adfToText({ type: 'blockCard', attrs: { url } }), url);
  assert.equal(
    adfToText({ type: 'inlineCard', attrs: { data: { name: 'Design doc' } } }),
    'Design doc',
  );
  // Resolved data without a name still has a URL of its own; an empty name is
  // no name, so the card's own URL is what is left.
  assert.equal(
    adfToText({ type: 'inlineCard', attrs: { data: { url: 'https://x.test/d' } } }),
    'https://x.test/d',
  );
  assert.equal(
    adfToText({
      type: 'inlineCard',
      attrs: { data: { name: '' }, url: 'https://x.test/u' },
    }),
    'https://x.test/u',
  );
  // A card with nothing resolvable contributes nothing rather than throwing.
  assert.equal(adfToText({ type: 'inlineCard' }), '');
  // A description whose only content is a smart link is not blank.
  assert.equal(
    adfToText(
      doc({ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url } }] }),
    ),
    url,
  );
});

// ---------------------------------------------------------------------------
// Block node deltas
// ---------------------------------------------------------------------------

test('delta: codeBlock is fenced and names its language', () => {
  const node: AdfNode = {
    type: 'codeBlock',
    attrs: { language: 'java' },
    content: [{ type: 'text', text: 'int x = 1;\nint y = 2;' }],
  };
  assert.equal(adfToText(node), '```java\nint x = 1;\nint y = 2;\n```');
  // No language attr: still fenced, so the boundary is unambiguous.
  assert.equal(
    adfToText({ type: 'codeBlock', content: [{ type: 'text', text: 'x' }] }),
    '```\nx\n```',
  );
});

test('delta: panel is labelled with its type', () => {
  const node: AdfNode = {
    type: 'panel',
    attrs: { panelType: 'warning' },
    content: [para('Do not deploy on Friday.')],
  };
  assert.equal(adfToText(node), '[panel:warning]\nDo not deploy on Friday.');
  // panelType is optional in old content; `info` is Jira's own default.
  assert.equal(
    adfToText({ type: 'panel', content: [para('note')] }),
    '[panel:info]\nnote',
  );
});

test('delta: table renders one line per row with |-joined cells', () => {
  // synthetic: true — table/tableRow/tableHeader/tableCell as Jira emits them.
  const table: AdfNode = {
    type: 'table',
    attrs: { isNumberColumnEnabled: false, layout: 'default' },
    content: [
      {
        type: 'tableRow',
        content: [
          { type: 'tableHeader', attrs: {}, content: [para('Env')] },
          { type: 'tableHeader', attrs: {}, content: [para('Status')] },
        ],
      },
      {
        type: 'tableRow',
        content: [
          { type: 'tableCell', attrs: {}, content: [para('prod')] },
          { type: 'tableCell', attrs: {}, content: [para('green')] },
        ],
      },
    ],
  };
  assert.equal(adfToText(table), 'Env | Status\nprod | green');
});

test('delta: a multi-paragraph table cell collapses onto its row line', () => {
  const table: AdfNode = {
    type: 'table',
    content: [
      {
        type: 'tableRow',
        content: [
          { type: 'tableCell', content: [para('one'), para('two')] },
          { type: 'tableCell', content: [para('three')] },
        ],
      },
    ],
  };
  assert.equal(adfToText(table), 'one two | three');
});

test('delta: media renders a filename placeholder and never a URL', () => {
  // synthetic: true — mediaSingle > media, the shape an inline screenshot takes.
  const media: AdfNode = {
    type: 'mediaSingle',
    attrs: { layout: 'center' },
    content: [
      {
        type: 'media',
        attrs: {
          id: '4f9a0111-2222-3333-4444-555566667777',
          type: 'file',
          collection: 'jira-project-10000',
          alt: 'login-error.png',
          url: 'https://media.example.invalid/file/4f9a0111?token=secret',
          width: 1024,
          height: 768,
        },
      },
    ],
  };
  const out = adfToText(media);
  assert.equal(out, '[media: login-error.png]');
  assert.ok(!out.includes('http'), 'a media URL must never reach the model');
  assert.ok(!out.includes('token'));

  // No filename anywhere: the id still correlates with jira_list_attachments.
  assert.equal(
    adfToText({
      type: 'media',
      attrs: { id: 'abc-123', type: 'file', url: 'https://x.invalid/y' },
    }),
    '[media: id=abc-123]',
  );
  assert.equal(adfToText({ type: 'media' }), '[media]');
  // Older payloads carry the name in __fileName; a mediaGroup holds several.
  assert.equal(
    adfToText({
      type: 'mediaGroup',
      content: [
        { type: 'media', attrs: { __fileName: 'a.pdf' } },
        { type: 'media', attrs: { file: { name: 'b.pdf' } } },
      ],
    }),
    '[media: a.pdf] [media: b.pdf]',
  );
});

test('delta: taskList renders checkboxes for TODO and DONE', () => {
  // synthetic: true — taskList/taskItem with localId + state.
  const tasks: AdfNode = {
    type: 'taskList',
    attrs: { localId: 'list-1' },
    content: [
      {
        type: 'taskItem',
        attrs: { localId: 't1', state: 'DONE' },
        content: [{ type: 'text', text: 'ship it' }],
      },
      {
        type: 'taskItem',
        attrs: { localId: 't2', state: 'TODO' },
        content: [{ type: 'text', text: 'write docs' }],
      },
      { type: 'taskItem', attrs: { localId: 't3' } },
    ],
  };
  assert.equal(adfToText(tasks), '[x] ship it\n[ ] write docs\n[ ]');
});

test('delta: a nested taskList indents under its parent item', () => {
  const tasks: AdfNode = {
    type: 'taskList',
    content: [
      {
        type: 'taskItem',
        attrs: { state: 'TODO' },
        content: [
          { type: 'text', text: 'release' },
          {
            type: 'taskList',
            content: [
              {
                type: 'taskItem',
                attrs: { state: 'DONE' },
                content: [{ type: 'text', text: 'tag' }],
              },
            ],
          },
        ],
      },
    ],
  };
  assert.equal(adfToText(tasks), '[ ] release\n  [x] tag');
});

test('blockquote does not add a blank line of its own (donor fix)', () => {
  assert.equal(
    adfToText({ type: 'blockquote', content: [para('quoted'), para('more')] }),
    'quoted\nmore',
  );
});

// ---------------------------------------------------------------------------
// Lists and the depth cap (CC-09)
// ---------------------------------------------------------------------------

test('delta: nested bullet and ordered lists indent two spaces per level', () => {
  // synthetic: true — bulletList > listItem > (paragraph, orderedList).
  const list: AdfNode = {
    type: 'bulletList',
    content: [
      {
        type: 'listItem',
        content: [
          para('one'),
          {
            type: 'orderedList',
            attrs: { order: 1 },
            content: [
              { type: 'listItem', content: [para('a')] },
              { type: 'listItem', content: [para('b')] },
            ],
          },
        ],
      },
      { type: 'listItem', content: [para('two')] },
    ],
  };
  assert.equal(adfToText(list), '- one\n  1. a\n  2. b\n- two');
});

test('orderedList honours its start attribute and multi-line items align', () => {
  const list: AdfNode = {
    type: 'orderedList',
    attrs: { order: 7 },
    content: [
      { type: 'listItem', content: [para('seven'), para('still seven')] },
      { type: 'listItem', content: [para('eight')] },
    ],
  };
  assert.equal(adfToText(list), '7. seven\n   still seven\n8. eight');
});

test('CC-09 list indentation stops growing at MAX_LIST_INDENT_DEPTH', () => {
  let node: AdfNode = {
    type: 'bulletList',
    content: [{ type: 'listItem', content: [para('leaf')] }],
  };
  for (let level = 1; level < 12; level += 1) {
    node = { type: 'bulletList', content: [{ type: 'listItem', content: [node] }] };
  }

  const lines = adfToText(node).split('\n');
  const widest = Math.max(...lines.map((line) => line.length - line.trimStart().length));
  assert.equal(widest, MAX_LIST_INDENT_DEPTH * 2);
  assert.equal(lines.at(-1), `${'  '.repeat(MAX_LIST_INDENT_DEPTH)}- leaf`);
});

test('CC-09 nesting past the depth cap degrades instead of overflowing the stack', () => {
  let node: AdfNode = para('buried');
  for (let level = 0; level < 5000; level += 1) {
    node = { type: 'blockquote', content: [node] };
  }
  const out = adfToText(node);
  assert.equal(typeof out, 'string');
  assert.equal(out, DEPTH_LIMIT_MARKER);
});

test('CC-09 a cyclic node tree terminates at the depth cap', () => {
  const cyclic: AdfNode = { type: 'paragraph', content: [] };
  cyclic.content?.push(cyclic);
  const out = adfToText(cyclic);
  assert.equal(typeof out, 'string');
  assert.ok(out.includes(DEPTH_LIMIT_MARKER));
});

// ---------------------------------------------------------------------------
// Unknown nodes (CC-06)
// ---------------------------------------------------------------------------

test('CC-06 an unknown container recurses so no text is dropped', () => {
  assert.equal(
    adfToText({ type: 'weirdCustomNode', content: [{ type: 'text', text: 'kept' }] }),
    'kept',
  );
  assert.equal(
    adfToText({
      type: 'someFutureBlock',
      content: [para('kept'), { type: 'anotherOne', content: [para('also')] }],
    }),
    'kept\nalso',
  );
});

test('CC-06 an unknown leaf degrades to a bracketed placeholder naming the type', () => {
  assert.equal(
    adfToText({ type: 'futureInlineThing', attrs: { foo: 'bar' } }),
    '[futureInlineThing]',
  );
  assert.equal(adfToText({ type: 'futureThing', content: [] }), '[futureThing]');
  // The type name is echoed, so it is bounded and single-line before it lands
  // in a model's context.
  const long = adfToText({ type: 'x'.repeat(200) });
  assert.ok(long.length < 60, long);
  assert.ok(!adfToText({ type: 'a\nb' }).includes('\n'));
});

// ---------------------------------------------------------------------------
// Text -> ADF (CC-10)
// ---------------------------------------------------------------------------

test('CC-10 adfFromText pins the version and wraps a single line', () => {
  const built = adfFromText('hello');
  assert.equal(built.type, 'doc');
  assert.equal(built.version, 1);
  assert.deepEqual(built.content, [
    { type: 'paragraph', content: [{ type: 'text', text: 'hello' }] },
  ]);
});

test('CC-10 a blank line starts a paragraph, a single newline is a hardBreak', () => {
  const built = adfFromText('a\nb\n\nc');
  assert.equal(built.content.length, 2);
  assert.deepEqual(built.content[0], {
    type: 'paragraph',
    content: [
      { type: 'text', text: 'a' },
      { type: 'hardBreak' },
      { type: 'text', text: 'b' },
    ],
  });
  assert.deepEqual(built.content[1], para('c'));
});

test('CC-10 CRLF is normalised before splitting', () => {
  const built = adfFromText('line1\r\nline2\r\n\r\nline3');
  assert.equal(built.content.length, 2);
  const text = JSON.stringify(built);
  assert.ok(!text.includes('\\r'), 'no carriage return may leak into a text node');
});

test('CC-10 leading and trailing blank paragraphs are trimmed', () => {
  const built = adfFromText('\n\n   \nhello\n \n\n');
  assert.deepEqual(built.content, [para('hello')]);
});

test('CC-10 blank input yields an empty doc, never an empty text node', () => {
  assert.deepEqual(adfFromText('').content, []);
  assert.deepEqual(adfFromText('   \n\t\n').content, []);
  assert.equal(adfFromText('').version, 1);
});

test('toAdf wraps a string, normalises a document and rejects everything else', () => {
  assert.equal(toAdf('hi').type, 'doc');
  assert.equal(toAdf('hi').version, 1);

  const custom: AdfNode = { type: 'doc', version: 1, content: [para('kept')] };
  assert.deepEqual(toAdf(custom).content, [para('kept')]);

  // A caller-built doc missing the pinned header is repaired, not rejected.
  assert.equal(toAdf({ type: 'doc', content: [] }).version, 1);
  // …and one with no `content` at all gets the empty array Jira insists on.
  assert.deepEqual(toAdf({ type: 'doc', version: 1 }).content, []);
  assert.equal(toAdf({ content: [para('x')] } as unknown as AdfNode).type, 'doc');

  // A bare node is not a document: replacing a description with one corrupts it.
  assert.throws(() => toAdf({ type: 'paragraph' }), JiraError);
  assert.throws(() => toAdf([] as unknown as AdfNode), JiraError);
  assert.throws(() => toAdf(null as unknown as AdfNode), JiraError);
  assert.throws(() => toAdf(42 as unknown as AdfNode), JiraError);

  try {
    toAdf(null as unknown as AdfNode);
    assert.fail('expected a JiraError');
  } catch (error) {
    assert.ok(error instanceof JiraError);
    assert.equal(error.kind, 'validation');
    assert.ok(error.remediation);
  }
});

test('isAdfDoc separates an ADF field value from a scalar one', () => {
  assert.equal(isAdfDoc({ type: 'doc', version: 1, content: [] }), true);
  assert.equal(isAdfDoc(adfFromText('x')), true);
  assert.equal(isAdfDoc({ type: 'paragraph', content: [] }), false);
  assert.equal(isAdfDoc('a description'), false);
  assert.equal(isAdfDoc(null), false);
  assert.equal(isAdfDoc([{ type: 'doc', content: [] }]), false);
});

// ---------------------------------------------------------------------------
// End to end over a recorded-shape description
// ---------------------------------------------------------------------------

test('a full issue description flattens to readable text', () => {
  // synthetic: true — every node of the TESTING.md §Fixtures ADF coverage list
  // in one description, in the shape `GET /rest/api/3/issue/{key}` returns.
  // Replaced by a recorded fixture once the scratch site exists (Gate C, WP-41).
  const description: AdfNode = doc(
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Login outage' }],
    },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Reported by ' },
        {
          type: 'mention',
          attrs: { id: '5b10a2844c20165700ede21g', text: '@Alice Example' },
        },
        { type: 'text', text: ' on ' },
        { type: 'date', attrs: { timestamp: '1786233600000' } },
        { type: 'text', text: ' ' },
        { type: 'emoji', attrs: { shortName: ':fire:', id: '1f525', text: '🔥' } },
      ],
    },
    { type: 'panel', attrs: { panelType: 'error' }, content: [para('Customer facing.')] },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [para('SSO login fails')] },
        {
          type: 'listItem',
          content: [
            para('Affected tenants'),
            {
              type: 'orderedList',
              content: [
                { type: 'listItem', content: [para('acme')] },
                { type: 'listItem', content: [para('globex')] },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [para('Env')] },
            { type: 'tableHeader', content: [para('State')] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [para('prod')] },
            {
              type: 'tableCell',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'status', attrs: { text: 'DOWN', color: 'red' } }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'codeBlock',
      attrs: { language: 'text' },
      content: [{ type: 'text', text: 'HTTP 503 from auth-gateway' }],
    },
    {
      type: 'mediaSingle',
      attrs: { layout: 'center' },
      content: [
        {
          type: 'media',
          attrs: {
            id: 'abc-123',
            type: 'file',
            collection: 'jira-project-10000',
            alt: 'trace.png',
          },
        },
      ],
    },
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { state: 'DONE' },
          content: [{ type: 'text', text: 'rollback' }],
        },
        {
          type: 'taskItem',
          attrs: { state: 'TODO' },
          content: [{ type: 'text', text: 'post-mortem' }],
        },
      ],
    },
    {
      type: 'paragraph',
      content: [
        {
          type: 'inlineCard',
          attrs: { url: 'https://example.atlassian.net/browse/OPS-9' },
        },
      ],
    },
    { type: 'somethingAtlassianAddedLater', attrs: { localId: 'z' } },
  );

  assert.equal(
    adfToText(description),
    [
      'Login outage',
      'Reported by @Alice Example on 2026-08-09 :fire:',
      '[panel:error]',
      'Customer facing.',
      '- SSO login fails',
      '- Affected tenants',
      '  1. acme',
      '  2. globex',
      'Env | State',
      'prod | DOWN',
      '```text',
      'HTTP 503 from auth-gateway',
      '```',
      '[media: trace.png]',
      '[x] rollback',
      '[ ] post-mortem',
      'https://example.atlassian.net/browse/OPS-9',
      '[somethingAtlassianAddedLater]',
    ].join('\n'),
  );
});

// ---------------------------------------------------------------------------
// Markdown subset — ADF → markdown
//
// `format: 'markdown'` renders the same fields the text path renders; only the
// rendering differs. Every test below therefore either pins a construct INSIDE
// the subset (headings, lists, fences, strong/em/code/link) or asserts that a
// construct OUTSIDE it degrades exactly as `adfToText` degrades it.
// ---------------------------------------------------------------------------

test('markdown: headings, marks and links become markup', () => {
  const description = doc(
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Call ' },
        { type: 'text', text: 'getIssue()', marks: [{ type: 'code' }] },
        { type: 'text', text: ' with ' },
        { type: 'text', text: 'both', marks: [{ type: 'strong' }, { type: 'em' }] },
        { type: 'text', text: ' — see ' },
        {
          type: 'text',
          text: 'the docs',
          marks: [{ type: 'link', attrs: { href: 'https://x.test/a b' } }],
        },
      ],
    },
  );

  assert.equal(
    adfToMarkdown(description),
    [
      '## Steps',
      'Call `getIssue()` with ***both*** — see [the docs](<https://x.test/a b>)',
    ].join('\n'),
  );
  // The default path is untouched: same fields, no markup.
  assert.equal(adfToText(description), 'Steps\nCall getIssue() with both — see the docs');
});

test('CC-42: markdown: text that looks like markup is escaped and survives the round trip', () => {
  const description = doc(
    para('# not a heading * really [nope] `tick` \\ ]'),
    para('1. not a list'),
    para('- not a bullet'),
    para('> not a quote'),
  );

  assert.equal(
    adfToMarkdown(description),
    [
      '\\# not a heading \\* really \\[nope\\] \\`tick\\` \\\\ \\]',
      '1\\. not a list',
      '\\- not a bullet',
      '\\> not a quote',
    ].join('\n\n'),
  );
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(description)), description);
});

test('markdown: a code fence widens around backticks and sanitises its info string', () => {
  // `attrs.language` is tenant data: a newline or a backtick in it would end the
  // fence line early and let an attrs value forge document structure.
  const fenced = doc({
    type: 'codeBlock',
    attrs: { language: 'js`\n```' },
    content: [{ type: 'text', text: 'a\n```\nb' }],
  });

  assert.equal(adfToMarkdown(fenced), '````js\na\n```\nb\n````');
  assert.deepEqual(
    adfFromMarkdown(adfToMarkdown(fenced)),
    doc({
      type: 'codeBlock',
      attrs: { language: 'js' },
      content: [{ type: 'text', text: 'a\n```\nb' }],
    }),
  );

  // Inline code widens the same way, and code content is never escaped.
  const inline = doc({
    type: 'paragraph',
    content: [{ type: 'text', text: 'a`b *c*', marks: [{ type: 'code' }] }],
  });
  assert.equal(adfToMarkdown(inline), '``a`b *c*``');
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(inline)), inline);
});

test('markdown: nested lists keep their markers, indentation and ordered start', () => {
  const description = doc({
    type: 'bulletList',
    content: [
      {
        type: 'listItem',
        content: [
          para('first'),
          {
            type: 'orderedList',
            attrs: { order: 3 },
            content: [
              { type: 'listItem', content: [para('alpha')] },
              { type: 'listItem', content: [para('beta')] },
            ],
          },
        ],
      },
      { type: 'listItem', content: [para('second')] },
    ],
  });

  assert.equal(
    adfToMarkdown(description),
    ['- first', '  3. alpha', '  4. beta', '- second'].join('\n'),
  );
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(description)), description);
});

test('markdown: an item continued on the next line stays one paragraph', () => {
  const description = doc({
    type: 'bulletList',
    content: [
      {
        type: 'listItem',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'first' },
              { type: 'hardBreak' },
              { type: 'text', text: 'continued' },
            ],
          },
        ],
      },
    ],
  });

  assert.equal(adfToMarkdown(description), '- first\n  continued');
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(description)), description);
});

test('markdown: blocks are separated so they do not fuse on re-read', () => {
  // Without the blank line the second paragraph would come back as a hardBreak
  // inside the first (CC-10), and the paragraph after a list as a continuation
  // of its last item.
  assert.equal(adfToMarkdown(doc(para('one'), para('two'))), 'one\n\ntwo');
  assert.deepEqual(adfFromMarkdown('one\n\ntwo'), doc(para('one'), para('two')));

  const listThenText = doc(
    { type: 'bulletList', content: [{ type: 'listItem', content: [para('a')] }] },
    para('tail'),
  );
  assert.equal(adfToMarkdown(listThenText), '- a\n\ntail');
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(listThenText)), listThenText);
});

test('CC-43: markdown: only http(s) and mailto links keep their markup', () => {
  const links = doc({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: 'ok',
        marks: [{ type: 'link', attrs: { href: 'https://x.test/a' } }],
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'mail',
        marks: [{ type: 'link', attrs: { href: 'mailto:ops@x.test' } }],
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'script',
        marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
      },
      { type: 'text', text: ' ' },
      {
        type: 'text',
        text: 'data',
        marks: [{ type: 'link', attrs: { href: 'data:text/html,x' } }],
      },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'broken', marks: [{ type: 'link', attrs: { href: 7 } }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'bare', marks: [{ type: 'link' }] },
    ],
  });

  assert.equal(
    adfToMarkdown(links),
    '[ok](https://x.test/a) [mail](mailto:ops@x.test) script data broken bare',
  );
  // The text path never carried a URL, so nothing regresses there.
  assert.equal(adfToText(links), 'ok mail script data broken bare');
});

test('[CC-174] markdown: a hardBreak inside a heading stays on the heading line', () => {
  const doc: AdfNode = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [
          { type: 'text', text: 'a' },
          { type: 'hardBreak' },
          { type: 'text', text: '- b' },
          { type: 'text', text: '\nc' },
        ],
      },
    ],
  };

  const markdown = adfToMarkdown(doc);

  assert.equal(markdown.split('\n').length, 1, markdown);
  const back = adfFromMarkdown(markdown);
  assert.equal(back.content.length, 1);
  assert.equal(back.content[0]?.type, 'heading');
});

test('markdown: heading levels are clamped into 1..6', () => {
  const heading = (attrs: Record<string, unknown> | undefined): AdfNode => ({
    type: 'heading',
    ...(attrs === undefined ? {} : { attrs }),
    content: [{ type: 'text', text: 'x' }],
  });

  assert.equal(adfToMarkdown(heading({ level: 0 })), '# x');
  assert.equal(adfToMarkdown(heading({ level: 1 })), '# x');
  assert.equal(adfToMarkdown(heading({ level: 6 })), '###### x');
  assert.equal(adfToMarkdown(heading({ level: 9 })), '###### x');
  assert.equal(adfToMarkdown(heading({ level: 2.7 })), '## x');
  assert.equal(adfToMarkdown(heading({ level: 'two' })), '# x');
  assert.equal(adfToMarkdown(heading(undefined)), '# x');
  // An empty heading keeps its hashes rather than emitting a trailing space.
  assert.equal(adfToMarkdown({ type: 'heading', attrs: { level: 3 } }), '###');
});

test('CC-41: CC-06/CC-07 markdown parity: everything outside the subset renders as text does', () => {
  const outside: AdfNode[] = [
    { type: 'mention', attrs: { text: 'Alice Example' } },
    { type: 'mention', attrs: { id: 'acc-1' } },
    { type: 'emoji', attrs: { shortName: ':fire:' } },
    { type: 'status', attrs: { text: 'DOWN' } },
    { type: 'date', attrs: { timestamp: '1754697600000' } },
    { type: 'inlineCard', attrs: { url: 'https://x.test/OPS-9' } },
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { state: 'DONE' },
          content: [{ type: 'text', text: 'rollback' }],
        },
      ],
    },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [para('Env')] },
            { type: 'tableCell', content: [para('State')] },
          ],
        },
      ],
    },
    { type: 'panel', attrs: { panelType: 'error' }, content: [para('Customer facing.')] },
    { type: 'rule' },
  ];

  for (const node of outside) {
    assert.equal(adfToMarkdown(node), adfToText(node), `parity for ${node.type}`);
  }
  // Spot-check the two the subset is most often asked about.
  assert.equal(adfToMarkdown(outside[0]), '@Alice Example');
  assert.equal(adfToMarkdown(outside[7]), 'Env | State');
  // Media is the one deliberate difference: its brackets are escaped (CC-147).
  const media: AdfNode = {
    type: 'mediaSingle',
    content: [{ type: 'media', attrs: { alt: 'trace.png' } }],
  };
  assert.equal(adfToText(media), '[media: trace.png]');
  assert.equal(adfToMarkdown(media), '\\[media: trace.png\\]');
  // So is an unknown leaf's placeholder, for the same reason (CC-224).
  const leaf: AdfNode = { type: 'somethingAtlassianAddedLater', attrs: { localId: 'z' } };
  assert.equal(adfToText(leaf), '[somethingAtlassianAddedLater]');
  assert.equal(adfToMarkdown(leaf), '\\[somethingAtlassianAddedLater\\]');
});

test('[CC-147] attr strings are escaped on the markdown path, so tenant text cannot forge a link', () => {
  const payload = '[click](javascript:alert(1))';
  const nodes: AdfNode[] = [
    { type: 'status', attrs: { text: payload } },
    { type: 'mention', attrs: { text: payload } },
    { type: 'emoji', attrs: { shortName: payload } },
    { type: 'inlineCard', attrs: { url: payload } },
    { type: 'date', attrs: { timestamp: payload } },
  ];
  for (const node of nodes) {
    const md = adfToMarkdown(para2(node));
    assert.equal(/(?<!\\)\[[^\]]*(?<!\\)\]\(/.test(md), false, `${node.type}: ${md}`);
    // The text path is untouched.
    assert.ok(adfToText(para2(node)).includes(payload), `${node.type} text path`);
  }
  // Media alt carrying `](`, and bare media followed by a `(…)` text node.
  const media = para2(
    { type: 'mediaInline', attrs: { alt: 'x](javascript:alert(1)' } },
    { type: 'text', text: '(javascript:alert(1))' },
  );
  assert.equal(/(?<!\\)\]\(/.test(adfToMarkdown(media)), false, adfToMarkdown(media));
  const panel: AdfNode = {
    type: 'panel',
    attrs: { panelType: 'x](javascript:alert(1)' },
    content: [para('body')],
  };
  assert.equal(/(?<!\\)\]\(/.test(adfToMarkdown(panel)), false, adfToMarkdown(panel));
});

function para2(...content: AdfNode[]): AdfNode {
  return { type: 'paragraph', content };
}

test('CC-09 markdown parity: the depth and indent caps hold on the markdown path', () => {
  let nested: AdfNode = { type: 'listItem', content: [para('deepest')] };
  for (let level = 0; level < 12; level += 1) {
    nested = {
      type: 'listItem',
      content: [para(`level ${level}`), { type: 'bulletList', content: [nested] }],
    };
  }
  const markdown = adfToMarkdown({ type: 'bulletList', content: [nested] });
  const widest = Math.max(
    ...markdown.split('\n').map((line) => (line.length - line.trimStart().length) / 2),
  );
  assert.equal(widest, MAX_LIST_INDENT_DEPTH);

  let deep: AdfNode = para('buried');
  for (let level = 0; level < 5000; level += 1)
    deep = { type: 'blockquote', content: [deep] };
  assert.ok(adfToMarkdown(deep).includes(DEPTH_LIMIT_MARKER));
  assert.equal(adfToMarkdown(deep), adfToText(deep));
});

// ---------------------------------------------------------------------------
// Markdown subset — markdown → ADF
// ---------------------------------------------------------------------------

test('CC-10 parity: adfFromMarkdown matches adfFromText on markup-free text', () => {
  const cases = [
    'plain',
    'a\r\nb',
    'a\rb',
    '\n\nlead and trail\n\n',
    'one\ntwo\n\nthree',
    '\tindented',
    'trailing spaces   ',
    '',
    '   ',
  ];
  for (const text of cases) {
    assert.deepEqual(adfFromMarkdown(text), adfFromText(text), JSON.stringify(text));
  }
});

test('adfFromMarkdown: constructs outside the subset stay paragraph text', () => {
  for (const line of [
    '> quoted',
    '| a | b |',
    '<b>html</b>',
    '[ref][1]',
    'a _b_ c',
    '~~strike~~',
    'https://x.test/bare',
    '#hashtag',
    '1234567890. not ordered',
  ]) {
    assert.deepEqual(adfFromMarkdown(line), doc(para(line)), line);
  }

  // A setext heading is two paragraph lines, not a heading.
  assert.deepEqual(
    adfFromMarkdown('Title\n====='),
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Title' },
        { type: 'hardBreak' },
        { type: 'text', text: '=====' },
      ],
    }),
  );

  // An image degrades to the link its syntax already contains, plus a literal
  // `!` — the subset has no media, and inventing one would be a fetchable URL.
  assert.deepEqual(
    adfFromMarkdown('![alt](https://x.test/i.png)'),
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: '!' },
        {
          type: 'text',
          text: 'alt',
          marks: [{ type: 'link', attrs: { href: 'https://x.test/i.png' } }],
        },
      ],
    }),
  );
});

test('adfFromMarkdown: code spans and links at the edges of the grammar', () => {
  // A backtick run of another length inside a span is content, not a closer
  // (CommonMark), so a single-backtick span can carry a double backtick.
  assert.deepEqual(
    adfFromMarkdown('`a``b`'),
    doc({
      type: 'paragraph',
      content: [{ type: 'text', text: 'a``b', marks: [{ type: 'code' }] }],
    }),
  );
  // An empty span is not a span; the backticks stay literal.
  assert.deepEqual(adfFromMarkdown('``'), doc(para('``')));
  assert.deepEqual(adfFromMarkdown('x `` y'), doc(para('x `` y')));

  // A destination may be wrapped in angle brackets, which lets it hold a space.
  assert.deepEqual(
    adfFromMarkdown('[x](<https://x.test/a b>)'),
    doc({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'x',
          marks: [{ type: 'link', attrs: { href: 'https://x.test/a b' } }],
        },
      ],
    }),
  );
  // An unclosed or empty destination is not a link at all.
  for (const line of ['[x](unclosed', '[x]()', '[x](<>)']) {
    assert.deepEqual(adfFromMarkdown(line), doc(para(line)), line);
  }
});

test('markdown: Unicode separators in text keep the surrounding heading and list', () => {
  for (const text of ['one\u2028two', 'one\u2029two']) {
    const item = { type: 'listItem', content: [para(text)] };
    const original = doc(
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] },
      { type: 'bulletList', content: [item] },
      { type: 'orderedList', content: [item] },
    );
    const md = adfToMarkdown(original);
    assert.deepEqual(adfFromMarkdown(md), original);
    assert.equal(adfToMarkdown(adfFromMarkdown(md)), md);
  }
});

test('adfFromMarkdown: a tab indents a nested item exactly like two spaces', () => {
  assert.deepEqual(adfFromMarkdown('- a\n\t- b'), adfFromMarkdown('- a\n  - b'));
  assert.equal(adfFromMarkdown('- a\n\t- b').content[0]?.type, 'bulletList');
});

test('adfFromMarkdown: an unterminated fence still yields its code block', () => {
  assert.deepEqual(
    adfFromMarkdown('```py\nx = 1'),
    doc({
      type: 'codeBlock',
      attrs: { language: 'py' },
      content: [{ type: 'text', text: 'x = 1' }],
    }),
  );
  // No language, no attrs — and an empty body is a node with no content.
  assert.deepEqual(adfFromMarkdown('```\n```'), doc({ type: 'codeBlock', content: [] }));
});

test('adfFromMarkdown: markers the renderer never emits are still accepted', () => {
  assert.deepEqual(
    adfFromMarkdown('+ plus\n* star'),
    doc({
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [para('plus')] },
        { type: 'listItem', content: [para('star')] },
      ],
    }),
  );
  assert.deepEqual(
    adfFromMarkdown('7) paren'),
    doc({
      type: 'orderedList',
      attrs: { order: 7 },
      content: [{ type: 'listItem', content: [para('paren')] }],
    }),
  );
  // A bare marker is an empty item, not a dropped line.
  assert.deepEqual(
    adfFromMarkdown('-'),
    doc({
      type: 'bulletList',
      content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [] }] }],
    }),
  );
});

test('adfFromMarkdown: a sibling list of the other kind closes the open one', () => {
  const parsed = adfFromMarkdown('- bullet\n1. ordered');
  assert.equal(parsed.content.length, 2);
  assert.equal(parsed.content[0]?.type, 'bulletList');
  assert.equal(parsed.content[1]?.type, 'orderedList');
  // `order: 1` is the default and is not written back as an attr.
  assert.equal(parsed.content[1]?.attrs, undefined);
});

test('adfFromMarkdown: list nesting stops at the parse cap', () => {
  const lines = Array.from(
    { length: 24 },
    (_, level) => `${'  '.repeat(level)}- level ${level}`,
  );
  const parsed = adfFromMarkdown(lines.join('\n'));
  assert.equal(listDepthOf(parsed), 16);
  // Everything past the cap joins the deepest open list rather than growing it.
  assert.equal(itemCountOf(parsed), 24);
});

test('[CC-137] adfFromMarkdown: a link with an empty label keeps its URL as the text', () => {
  const href = 'https://x.test/a';
  assert.deepEqual(
    adfFromMarkdown(`see [](${href}) end`),
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'see ' },
        { type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] },
        { type: 'text', text: ' end' },
      ],
    }),
  );
});

test('[CC-148] adfFromMarkdown: a code span keeps link but never strong or em', () => {
  const marksOf = (md: string): unknown[] =>
    adfFromMarkdown(md).content[0]?.content?.map((node) => node.marks) ?? [];
  assert.deepEqual(marksOf('**`x`**'), [[{ type: 'code' }]]);
  assert.deepEqual(marksOf('*`x`*'), [[{ type: 'code' }]]);
  assert.deepEqual(marksOf('**[`x`](https://u.test)**'), [
    [{ type: 'code' }, { type: 'link', attrs: { href: 'https://u.test' } }],
  ]);
  // Plain text beside the span still takes the bold.
  assert.deepEqual(marksOf('**a `x`**'), [[{ type: 'strong' }], [{ type: 'code' }]]);
});

test('[CC-149] adfFromMarkdown: unclosed-opener floods at the size cap parse in linear time', () => {
  const size = 65_536;
  const inputs = [
    '['.repeat(size),
    `${'['.repeat(size - 1)}]`,
    '[``'.repeat(Math.floor(size / 3)),
    '[a]('.repeat(size / 4),
    '[a](<'.repeat(Math.floor(size / 5)),
    '*'.repeat(size),
  ];
  // Linear parses take ~25 ms bare; the bound is loose because coverage
  // instrumentation and a parallel suite slow them 20x or more (one loaded
  // c8 run measured 2.25 s). The quadratic parser took ~10 s bare, so 5 s
  // still tells the two apart.
  const boundMs = 5_000;
  for (const input of inputs) {
    const started = process.hrtime.bigint();
    const parsed = adfFromMarkdown(input);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < boundMs, `${input.slice(0, 6)}… took ${ms.toFixed(0)} ms`);
    assert.equal(parsed.type, 'doc');
  }
  const mentions = new Map([['a', ALICE]]);
  const started = process.hrtime.bigint();
  adfFromMarkdown('@['.repeat(size / 2), { mentions });
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < boundMs);
  // Ordinary markdown is untouched by the budget.
  assert.deepEqual(
    adfFromMarkdown('[a](https://x.test) **b** `c`').content[0]?.content?.length,
    5,
  );
});

test('[CC-151] adfFromMarkdown: the angle-bracket href form wins over paren counting', () => {
  const href = 'https://a.test/x)y';
  const md = adfToMarkdown(
    doc({
      type: 'paragraph',
      content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] }],
    }),
  );
  assert.equal(md, `[x](<${href}>)`);
  assert.deepEqual(
    adfFromMarkdown(md),
    doc({
      type: 'paragraph',
      content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] }],
    }),
  );
  // A `<` that is not a closed angle form still parses the paren way.
  assert.deepEqual(
    adfFromMarkdown('[x](<a)'),
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: '<a' } }] },
      ],
    }),
  );
});

test('[CC-152] adfFromMarkdown: a link whose label is only a mention keeps its URL', () => {
  const href = 'http://x.test';
  assert.deepEqual(
    adfFromMarkdown(`[@[Alice]](${href})`, { mentions: new Map([['Alice', ALICE]]) }),
    doc({
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: 'acc-alice', text: '@Alice Example' } },
        { type: 'text', text: ' ' },
        { type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] },
      ],
    }),
  );
});

test('[CC-153] adfFromMarkdown: javascript:, vbscript: and data: links are written as plain text', () => {
  for (const href of [
    'javascript:alert(1)',
    'JavaScript:x',
    'java\tscript:x',
    'data:text/html,x',
    'vbscript:x',
  ]) {
    const parsed = adfFromMarkdown(`[a](${href})`);
    assert.deepEqual(
      parsed,
      doc({ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }),
      href,
    );
  }
  assert.deepEqual(
    adfFromMarkdown('[](javascript:x)'),
    doc({ type: 'paragraph', content: [{ type: 'text', text: 'javascript:x' }] }),
  );
  // Safe schemes and relative targets keep the link.
  for (const href of ['https://x.test', 'mailto:a@b.test', '/browse/ABC-1']) {
    const node = adfFromMarkdown(`[a](${href})`).content[0]?.content?.[0];
    assert.deepEqual(node?.marks, [{ type: 'link', attrs: { href } }], href);
  }
});

test('adfFromMarkdown: nested emphasis and links stop at the inline cap', () => {
  const parsed = adfFromMarkdown(`${'['.repeat(40)}x${'](https://x.test/a)'.repeat(40)}`);
  assert.equal(parsed.content.length, 1);
  assert.ok(adfToText(parsed).includes('x'));
});

/** Deepest chain of nested lists in a tree — the parse-cap assertion above. */
function listDepthOf(node: AdfNode): number {
  const own = node.type === 'bulletList' || node.type === 'orderedList' ? 1 : 0;
  let deepest = 0;
  for (const child of node.content ?? []) deepest = Math.max(deepest, listDepthOf(child));
  return deepest + own;
}

/** Every `listItem` in a tree, at any depth. */
function itemCountOf(node: AdfNode): number {
  let count = node.type === 'listItem' ? 1 : 0;
  for (const child of node.content ?? []) count += itemCountOf(child);
  return count;
}

test('CC-44: markdown round trip: the documented lossy cases', () => {
  // A `rule` renders as `---`, which is the paragraph text it literally is: the
  // subset has no horizontal rule.
  assert.deepEqual(
    adfFromMarkdown(adfToMarkdown(doc({ type: 'rule' }))),
    doc(para('---')),
  );
  // An empty paragraph has no markdown spelling at all.
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(doc(para('')))), doc());
  // Mentions stay one-way here: the converter never emits a mention node it
  // did not get from a caller-supplied resolution map (D100), and the read
  // side's `@Alice` output is not the `@[...]` token syntax (CC-110).
  assert.deepEqual(
    adfFromMarkdown(
      adfToMarkdown(
        doc({
          type: 'paragraph',
          content: [{ type: 'mention', attrs: { text: 'Alice' } }],
        }),
      ),
    ),
    doc(para('@Alice')),
  );
  // A table comes back as the single line the text path already flattened it to.
  assert.deepEqual(
    adfFromMarkdown(
      adfToMarkdown(
        doc({
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [para('Env')] },
                { type: 'tableCell', content: [para('State')] },
              ],
            },
          ],
        }),
      ),
    ),
    doc(para('Env | State')),
  );
  // A link the renderer refused to emit keeps its text and loses its target.
  assert.deepEqual(
    adfFromMarkdown(
      adfToMarkdown(
        doc({
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'evil',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        }),
      ),
    ),
    doc(para('evil')),
  );
});

// ---------------------------------------------------------------------------
// Mentions on the write path (D100) — the @[name] grammar
// ---------------------------------------------------------------------------

const ALICE: MentionTarget = { id: 'acc-alice', text: '@Alice Example' };
const BOB: MentionTarget = { id: 'acc-bob', text: '@Bob Builder' };

/** The node shape D100 pins: the map's id, `text` only when the map had one. */
function mention(target: MentionTarget): AdfNode {
  return {
    type: 'mention',
    attrs:
      target.text === undefined || target.text === ''
        ? { id: target.id }
        : { id: target.id, text: target.text },
  };
}

test('a literal @ before a link cannot create a mention on round trip', () => {
  const href = 'https://example.test/people/Alice';
  const link: AdfNode = {
    type: 'text',
    text: 'Alice',
    marks: [{ type: 'link', attrs: { href } }],
  };
  const mentions = new Map([['Alice', ALICE]]);
  for (const text of ['@', 'Contact @', 'Contact \\@']) {
    const before = { type: 'text', text };
    const source = doc(para2(before, link));
    const md = adfToMarkdown(source);
    assert.deepEqual(extractMentions(md), [], md);
    assert.deepEqual(adfFromMarkdown(md, { mentions }), source, md);
    assert.equal(adfToText(source), `${text}Alice`);
  }

  const parts = [{ type: 'text', text: '@' }, { type: 'inlineCard' }, link];
  const task = { type: 'taskItem', content: parts };
  assert.deepEqual(extractMentions(adfToMarkdown(parts)), []);
  assert.deepEqual(extractMentions(adfToMarkdown(task)), []);
  assert.deepEqual(extractMentions(`@[Alice](${href})`), ['Alice']);
});

test('extractMentions: distinct raw tokens in document order', () => {
  assert.deepEqual(extractMentions('Ping @[Alice] and @[Bob], then @[Alice] again'), [
    'Alice',
    'Bob',
  ]);
  // Exact-string dedupe only: case grouping belongs to the resolver (CC-112).
  assert.deepEqual(extractMentions('@[alice] @[Alice]'), ['alice', 'Alice']);
  assert.deepEqual(
    extractMentions('# @[Head]\n\n- item @[Item]\n  more @[Cont]\n\n@[Tail]'),
    ['Head', 'Item', 'Cont', 'Tail'],
  );
  // Content is verbatim: no trimming, whitespace is part of the key.
  assert.deepEqual(extractMentions('@[ Alice ]'), [' Alice ']);
  assert.deepEqual(extractMentions(''), []);
  assert.deepEqual(extractMentions('no tokens here'), []);
});

test('[CC-241] a whitespace-only @[   ] stays literal text, like @[]', () => {
  assert.deepEqual(extractMentions('@[   ] and @[\t]'), []);
  assert.deepEqual(
    adfFromMarkdown('hi @[   ]', { mentions: new Map([['   ', ALICE]]) }).content,
    [{ type: 'paragraph', content: [{ type: 'text', text: 'hi @[   ]' }] }],
  );
});

test('extractMentions: unterminated, empty and overlong tokens are not tokens', () => {
  assert.deepEqual(extractMentions('@[never closed'), []);
  assert.deepEqual(extractMentions('@[]'), []);
  assert.deepEqual(extractMentions(`@[${'x'.repeat(256)}]`), []);
  // 255 characters is the boundary: still a token.
  assert.deepEqual(extractMentions(`@[${'x'.repeat(255)}]`), ['x'.repeat(255)]);
  // A bare @name is never a token (D100).
  assert.deepEqual(extractMentions('@Alice'), []);
});

test('extractMentions: tokens inside link labels and emphasis are still found', () => {
  assert.deepEqual(extractMentions('*@[Alice]* [see @[Bob]](https://x.test/a)'), [
    'Alice',
    'Bob',
  ]);
});

test('CC-108: a mention node comes only from the caller-supplied map, never an invented id', () => {
  const text = 'ping @[Alice] and @[Bob]';
  const resolved = adfFromMarkdown(text, {
    mentions: new Map([['Alice', ALICE]]),
  });
  // The map hit becomes its node; the miss stays the literal text it was.
  assert.deepEqual(
    resolved,
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'ping ' },
        mention(ALICE),
        { type: 'text', text: ' and @[Bob]' },
      ],
    }),
  );
  // No options, empty options and an empty map are all the literal document.
  const literal = doc(para(text));
  assert.deepEqual(adfFromMarkdown(text), literal);
  assert.deepEqual(adfFromMarkdown(text, {}), literal);
  assert.deepEqual(adfFromMarkdown(text, { mentions: new Map() }), literal);
  // Nothing in the sink-less output even resembles a mention node.
  assert.ok(!JSON.stringify(adfFromMarkdown(text)).includes('mention'));
});

test('CC-108: the mention node carries the map id, and text only when non-empty', () => {
  const withText = adfFromMarkdown('@[a]', { mentions: new Map([['a', ALICE]]) });
  assert.deepEqual(
    withText,
    doc({
      type: 'paragraph',
      content: [{ type: 'mention', attrs: { id: 'acc-alice', text: '@Alice Example' } }],
    }),
  );
  const bare = adfFromMarkdown('@[a]', {
    mentions: new Map([['a', { id: 'acc-x' }]]),
  });
  assert.deepEqual(
    bare,
    doc({ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'acc-x' } }] }),
  );
  const emptyText = adfFromMarkdown('@[a]', {
    mentions: new Map([['a', { id: 'acc-x', text: '' }]]),
  });
  assert.deepEqual(emptyText, bare);
});

test('CC-109: no extraction and no resolution in code spans, fences, or after an escape', () => {
  const map = new Map([
    ['Alice', ALICE],
    ['Bob', BOB],
    ['Carol', { id: 'acc-carol' }],
  ]);
  // The same grammar drives both modes: what one skips, the other skips.
  for (const text of ['`@[Alice]`', '```\n@[Alice]\n```', '\\@[Alice]']) {
    assert.deepEqual(extractMentions(text), []);
    const resolved = adfFromMarkdown(text, { mentions: map });
    assert.ok(!JSON.stringify(resolved).includes('"mention"'));
    assert.deepEqual(resolved, adfFromMarkdown(text));
  }
  // The escape consumes the backslash and leaves the literal token text.
  assert.deepEqual(
    adfFromMarkdown('\\@[Alice]', { mentions: map }),
    doc(para('@[Alice]')),
  );
  // Mixed document: only the plain-text token is seen by either mode.
  const mixed = 'a `@[Bob]` b @[Alice]\n\n```\n@[Carol]\n```';
  assert.deepEqual(extractMentions(mixed), ['Alice']);
  assert.deepEqual(
    adfFromMarkdown(mixed, { mentions: map }),
    doc(
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a ' },
          { type: 'text', text: '@[Bob]', marks: [{ type: 'code' }] },
          { type: 'text', text: ' b ' },
          mention(ALICE),
        ],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: '@[Carol]' }] },
    ),
  );
});

test('CC-110: the read side renders @Display Name, never @[...], so round trips cannot re-resolve', () => {
  const rendered = adfToMarkdown(
    doc({
      type: 'paragraph',
      content: [{ type: 'text', text: 'ask ' }, mention(ALICE)],
    }),
  );
  assert.equal(rendered, 'ask @Alice Example');
  assert.ok(!rendered.includes('@['));
  // Feeding the read output back with a map keyed by the display name cannot
  // produce a mention: the bracketed token syntax is simply not there.
  for (const key of ['Alice Example', '@Alice Example']) {
    assert.deepEqual(
      adfFromMarkdown(rendered, { mentions: new Map([[key, ALICE]]) }),
      doc(para('ask @Alice Example')),
    );
  }
});

test('adfFromMarkdown: invalid tokens stay literal even when a map is supplied', () => {
  const overlong = 'x'.repeat(256);
  const map = new Map<string, MentionTarget>([
    ['', ALICE],
    ['Alice', ALICE],
    [overlong, ALICE],
  ]);
  assert.deepEqual(adfFromMarkdown('@[]', { mentions: map }), doc(para('@[]')));
  assert.deepEqual(adfFromMarkdown('@[Alice', { mentions: map }), doc(para('@[Alice')));
  assert.deepEqual(
    adfFromMarkdown(`@[${overlong}]`, { mentions: map }),
    doc(para(`@[${overlong}]`)),
  );
  // A map miss must not consume: `@[x](url)` still parses as `@` + link,
  // byte-identical to the sink-less scan (CC-108).
  const miss = adfFromMarkdown('@[nope](https://x.test/a)', { mentions: map });
  assert.deepEqual(
    miss,
    doc({
      type: 'paragraph',
      content: [
        { type: 'text', text: '@' },
        {
          type: 'text',
          text: 'nope',
          marks: [{ type: 'link', attrs: { href: 'https://x.test/a' } }],
        },
      ],
    }),
  );
  assert.deepEqual(miss, adfFromMarkdown('@[nope](https://x.test/a)'));
  // A hit consumes the token, so the would-be link tail stays plain text.
  assert.deepEqual(
    adfFromMarkdown('@[Alice](https://x.test/a)', { mentions: map }),
    doc({
      type: 'paragraph',
      content: [mention(ALICE), { type: 'text', text: '(https://x.test/a)' }],
    }),
  );
});

test('adfFromMarkdown: mentions resolve in headings, list items and continuations', () => {
  const map = new Map([
    ['Alice', ALICE],
    ['Bob', BOB],
  ]);
  assert.deepEqual(
    adfFromMarkdown('# Owner @[Alice]', { mentions: map }),
    doc({
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: 'Owner ' }, mention(ALICE)],
    }),
  );
  assert.deepEqual(
    adfFromMarkdown('- ping @[Alice]\n  then @[Bob]', { mentions: map }),
    doc({
      type: 'bulletList',
      content: [
        {
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'ping ' },
                mention(ALICE),
                { type: 'hardBreak' },
                { type: 'text', text: 'then ' },
                mention(BOB),
              ],
            },
          ],
        },
      ],
    }),
  );
});

test('CC-108: a mention inside emphasis or a link label keeps its node, without the mark', () => {
  const map = new Map([['Alice', ALICE]]);
  const mention = { type: 'mention', attrs: { id: 'acc-alice', text: '@Alice Example' } };
  // The mark is a text-node property; the mention node carries none, and is
  // neither dropped nor flattened to text by the wrapping.
  assert.deepEqual(
    adfFromMarkdown('**hi @[Alice]**', { mentions: map }),
    doc({
      type: 'paragraph',
      content: [{ type: 'text', text: 'hi ', marks: [{ type: 'strong' }] }, mention],
    }),
  );
  assert.deepEqual(
    adfFromMarkdown('[see @[Alice]](https://x.test/a)', { mentions: map }),
    doc({
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'see ',
          marks: [{ type: 'link', attrs: { href: 'https://x.test/a' } }],
        },
        mention,
      ],
    }),
  );
});

test('adfFromMarkdown: without a map a document full of tokens reads as literal text', () => {
  const text =
    '# @[Head]\n\nPing @[Alice] and \\@[escaped]\n\n- @[Item]\n\n```\n@[code]\n```';
  const expected = doc(
    {
      type: 'heading',
      attrs: { level: 1 },
      content: [{ type: 'text', text: '@[Head]' }],
    },
    para('Ping @[Alice] and @[escaped]'),
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [para('@[Item]')] }],
    },
    { type: 'codeBlock', content: [{ type: 'text', text: '@[code]' }] },
  );
  assert.deepEqual(adfFromMarkdown(text), expected);
  assert.deepEqual(adfFromMarkdown(text, {}), expected);
  assert.deepEqual(adfFromMarkdown(text, { mentions: new Map() }), expected);
});

// ---------------------------------------------------------------------------
// renderAdfDocs — the tool ring's re-render seam
// ---------------------------------------------------------------------------

test('renderAdfDocs replaces every document in a payload and leaves the rest alone', () => {
  const description = doc({
    type: 'heading',
    attrs: { level: 1 },
    content: [{ type: 'text', text: 'Title' }],
  });
  const payload = {
    fields: {
      summary: 'plain string',
      description,
      count: 3,
      nothing: null,
      labels: ['a', 'b'],
      comments: [{ body: doc(para('hi')) }],
      notADoc: { type: 'doc', content: 'not an array' },
    },
  };

  const rendered = renderAdfDocs(payload, adfToMarkdown);
  assert.equal(rendered.fields.description, '# Title');
  assert.equal(rendered.fields.comments[0]?.body, 'hi');
  assert.equal(rendered.fields.summary, 'plain string');
  assert.equal(rendered.fields.count, 3);
  assert.equal(rendered.fields.nothing, null);
  assert.deepEqual(rendered.fields.labels, ['a', 'b']);
  assert.deepEqual(rendered.fields.notADoc, { type: 'doc', content: 'not an array' });
  // Non-mutating: the caller's payload still holds the tree.
  assert.ok(isAdfDoc(payload.fields.description));
});

test('renderAdfDocs stops descending at the render depth cap', () => {
  let nested: unknown = doc(para('buried'));
  for (let level = 0; level < 20; level += 1) nested = { nested };

  let cursor: unknown = renderAdfDocs(nested, adfToMarkdown);
  for (let level = 0; level < 20; level += 1) {
    cursor = (cursor as { readonly nested: unknown }).nested;
  }
  assert.ok(isAdfDoc(cursor));
});

test('[CC-154] adfFromMarkdown: a code block or second paragraph inside a list item round-trips', () => {
  const item = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });
  const doc: AdfNode = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'bulletList',
        content: [
          item(
            para('step'),
            {
              type: 'codeBlock',
              attrs: { language: 'sh' },
              content: [{ type: 'text', text: 'npm i\n  npm test' }],
            },
            para('then'),
          ),
          item(para('next')),
        ],
      },
    ],
  };
  const md = adfToMarkdown(doc);
  assert.deepEqual(adfFromMarkdown(md), doc, md);
  // A fence indented under an item belongs to it even without a blank line.
  assert.deepEqual(
    adfFromMarkdown('- a\n  ```\n  x\n  ```'),
    adfFromMarkdown('- a\n  \n  ```\n  x\n  ```'),
  );
  // A blank line with no indent of its own still ends the list.
  assert.deepEqual(adfFromMarkdown('-\n\n a').content.length, 2);
  assert.deepEqual(adfFromMarkdown('- a\n\n  b').content.length, 2);
});

test('[CC-154] markdown: later list paragraphs keep spaces beyond the marker column', () => {
  const item = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });
  const code: AdfNode = { type: 'codeBlock', content: [{ type: 'text', text: 'x' }] };
  for (const tree of [
    doc({
      type: 'bulletList',
      content: [item(para('step'), para('  keep  ')), item(para('next'))],
    }),
    doc({
      type: 'orderedList',
      attrs: { order: 10 },
      content: [item(para('step'), code, para('  after code  ')), item(para('next'))],
    }),
  ]) {
    const md = adfToMarkdown(tree);
    assert.deepEqual(adfFromMarkdown(md), tree, md);
  }
});

test('[CC-191] markdown: a star with space on its inner side is literal, not emphasis', () => {
  const texts = (md: string): unknown =>
    adfFromMarkdown(md).content[0]?.content?.map((n) => [
      n.text,
      Array.isArray(n.marks) ? n.marks.length : 0,
    ]);
  assert.deepEqual(texts('2 * 3 * 4'), [['2 * 3 * 4', 0]]);
  assert.deepEqual(texts('a ** b ** c'), [['a ** b ** c', 0]]);
  assert.deepEqual(texts('x * y *z*'), [
    ['x * y ', 0],
    ['z', 1],
  ]);
  assert.deepEqual(texts('*a b*'), [['a b', 1]]);
});

test('[CC-193] markdown: an indented top-level fence strips its own indent from the body', () => {
  const doc = adfFromMarkdown('   ```\n   x\n     y\n   ```');
  assert.deepEqual(doc.content, [
    { type: 'codeBlock', content: [{ type: 'text', text: 'x\n  y' }] },
  ]);
});

test('[CC-222] markdown: emphasis wraps the text inside its whitespace, never the whitespace', () => {
  const marked = (text: string, ...marks: string[]): AdfNode => ({
    type: 'text',
    text,
    marks: marks.map((type) => ({ type })),
  });
  const note = doc({
    type: 'paragraph',
    content: [marked('Note: ', 'strong'), { type: 'text', text: 'rest' }],
  });
  assert.equal(adfToMarkdown(note), '**Note:** rest');
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(note)).content[0]?.content, [
    { type: 'text', text: 'Note:', marks: [{ type: 'strong' }] },
    { type: 'text', text: ' rest' },
  ]);
  const lead = doc({
    type: 'paragraph',
    content: [{ type: 'text', text: 'a' }, marked(' b ', 'em', 'strong')],
  });
  assert.equal(adfToMarkdown(lead), 'a ***b***');
  // Whitespace alone carries no emphasis at all.
  const blank = doc({
    type: 'paragraph',
    content: [
      { type: 'text', text: 'a' },
      marked('  ', 'strong'),
      { type: 'text', text: 'b' },
    ],
  });
  assert.equal(adfToMarkdown(blank), 'a  b');
  // Code keeps its spaces inside the span.
  const code = doc({ type: 'paragraph', content: [marked(' x ', 'code')] });
  assert.equal(adfToMarkdown(code), '`  x  `');
});

test('[CC-223] a paragraph after a nested list stays after it, on both paths', () => {
  const tree = doc({
    type: 'bulletList',
    content: [
      {
        type: 'listItem',
        content: [
          para('one'),
          {
            type: 'bulletList',
            content: [{ type: 'listItem', content: [para('nested')] }],
          },
          para('two'),
        ],
      },
    ],
  });
  assert.equal(adfToText(tree), '- one\n  - nested\n  two');
  const md = adfToMarkdown(tree);
  assert.equal(md, '- one\n  - nested\n  \n  two');
  assert.deepEqual(adfFromMarkdown(md), tree, md);
});

test('[CC-410] a block after a nested list stays in an ordered item, whatever its marker width', () => {
  const after: AdfNode[] = [
    para('two'),
    { type: 'codeBlock', content: [{ type: 'text', text: 'x' }] },
  ];
  for (const order of [1, 10]) {
    for (const block of after) {
      for (const nested of ['bulletList', 'orderedList']) {
        const list: AdfNode = {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                para('one'),
                { type: nested, content: [{ type: 'listItem', content: [para('sub')] }] },
                block,
              ],
            },
          ],
        };
        if (order !== 1) list.attrs = { order };
        const tree = doc(list);
        const md = adfToMarkdown(tree);
        assert.deepEqual(adfFromMarkdown(md), tree, md);
      }
    }
  }
});

test('[CC-224] an unknown node is escaped on the markdown path like a known one', () => {
  const withText = para2({ type: 'weird', text: '[x](javascript:alert(1))' });
  assert.equal(adfToMarkdown(withText), '\\[x\\](javascript:alert(1))');
  assert.equal(adfToText(withText), '[x](javascript:alert(1))');
  // A leaf placeholder directly before `(…)` text, and a type naming a link.
  const leaf = para2({ type: 'x' }, { type: 'text', text: '(javascript:alert(1))' });
  assert.equal(/(?<!\\)\]\(/.test(adfToMarkdown(leaf)), false, adfToMarkdown(leaf));
  const named = para2({ type: '](https://evil.test)' });
  assert.equal(adfToMarkdown(named), '\\[\\](https://evil.test)\\]');
  assert.equal(adfToText(named), '[](https://evil.test)]');
});

test('[CC-225] a table cell renders flat on the markdown path, as on the text path', () => {
  const table = doc({
    type: 'table',
    content: [
      {
        type: 'tableRow',
        content: [
          {
            type: 'tableCell',
            content: [
              {
                type: 'heading',
                attrs: { level: 1 },
                content: [{ type: 'text', text: 'H' }],
              },
            ],
          },
          {
            type: 'tableCell',
            content: [
              {
                type: 'bulletList',
                content: [{ type: 'listItem', content: [para('x')] }],
              },
            ],
          },
        ],
      },
      {
        type: 'tableRow',
        content: [
          {
            type: 'tableCell',
            content: [
              {
                type: 'bulletList',
                content: [{ type: 'listItem', content: [para('y')] }],
              },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(adfToText(table), 'H | - x\n- y');
  const md = adfToMarkdown(table);
  assert.equal(md, 'H | - x\n\\- y');
  assert.deepEqual(
    adfFromMarkdown(md).content.map((node) => node.type),
    ['paragraph'],
  );
});

test('[CC-226] markdown: a backtick in an href takes the angle-bracket form', () => {
  const linked = doc({
    type: 'paragraph',
    content: [
      {
        type: 'text',
        text: 'x',
        marks: [{ type: 'link', attrs: { href: 'https://a.test/`' } }],
      },
      { type: 'text', text: 'y`' },
    ],
  });
  const md = adfToMarkdown(linked);
  assert.equal(md, '[x](<https://a.test/`>)y\\`');
  assert.deepEqual(adfFromMarkdown(md), linked, md);
});

test('[CC-227] markdown: marked text over a line break is marked line by line', () => {
  const marked = (text: string, type: string): AdfNode =>
    doc({ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type }] }] });
  // No block-start escape lands inside a code span.
  assert.equal(adfToMarkdown(marked('a\n- b', 'code')), '`a`\n`- b`');
  assert.equal(adfToMarkdown(marked('a\nb', 'strong')), '**a**\n**b**');
  assert.deepEqual(
    adfFromMarkdown(adfToMarkdown(marked('a\n- b', 'code'))).content[0]?.content,
    [
      { type: 'text', text: 'a', marks: [{ type: 'code' }] },
      { type: 'hardBreak' },
      { type: 'text', text: '- b', marks: [{ type: 'code' }] },
    ],
  );
});

test('[CC-228] markdown: a list continuation line keeps the spaces after its indent', () => {
  const tree = doc({
    type: 'bulletList',
    content: [
      {
        type: 'listItem',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'a' },
              { type: 'hardBreak' },
              { type: 'text', text: '  indented' },
            ],
          },
        ],
      },
    ],
  });
  const md = adfToMarkdown(tree);
  assert.equal(md, '- a\n    indented');
  assert.deepEqual(adfFromMarkdown(md), tree, md);
  // An ordered marker's text column is its own width, not a fixed two.
  assert.deepEqual(
    adfFromMarkdown('10. a\n     b').content[0]?.content?.[0]?.content?.[0]?.content,
    [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: ' b' }],
  );
});

test('[CC-232] text after a nested list in a task item stays after it', () => {
  const tasks: AdfNode = {
    type: 'taskList',
    content: [
      {
        type: 'taskItem',
        attrs: { state: 'TODO' },
        content: [
          { type: 'text', text: 'one' },
          {
            type: 'taskList',
            content: [
              {
                type: 'taskItem',
                attrs: { state: 'DONE' },
                content: [{ type: 'text', text: 'sub' }],
              },
            ],
          },
          { type: 'text', text: 'two' },
        ],
      },
    ],
  };
  assert.equal(adfToText(tasks), '[ ] one\n  [x] sub\n    two');
  assert.equal(adfToMarkdown(tasks), '[ ] one\n  [x] sub\n\n    two');
});

test('[CC-232] a task item that opens with a nested list keeps an empty box line', () => {
  const tasks: AdfNode = {
    type: 'taskList',
    content: [
      {
        type: 'taskItem',
        attrs: { state: 'DONE' },
        content: [
          {
            type: 'taskList',
            content: [{ type: 'taskItem', content: [{ type: 'text', text: 'sub' }] }],
          },
        ],
      },
    ],
  };
  assert.equal(adfToText(tasks), '[x]\n  [ ] sub');
});

test('[CC-412] markdown: adjacent code spans with the same marks keep their text', () => {
  const code = (text: string): AdfNode => ({
    type: 'text',
    text,
    marks: [{ type: 'code' }],
  });
  for (const [left, right] of [
    ['a', 'b'],
    ['a`', 'b'],
    ['a', '`b'],
    ['a ', ' b'],
  ] as const) {
    const md = adfToMarkdown(doc(para2(code(left), code(right))));
    assert.deepEqual(adfFromMarkdown(md), doc(para2(code(left + right))), md);
  }
  // Different marks are different spans, and stay two.
  const linked: AdfNode = {
    type: 'text',
    text: 'b',
    marks: [{ type: 'code' }, { type: 'link', attrs: { href: 'https://a.test/' } }],
  };
  const mixed = doc(para2(code('a'), linked));
  const md = adfToMarkdown(mixed);
  assert.deepEqual(adfFromMarkdown(md), mixed, md);
  // The text path is untouched.
  assert.equal(adfToText(doc(para2(code('a'), code('b')))), 'ab');
});

test('[CC-412] cards with no visible label do not split code runs', () => {
  const code = (text: string): AdfNode => ({
    type: 'text',
    text,
    marks: [{ type: 'code' }],
  });
  const card = { type: 'inlineCard', attrs: { data: {} } };
  const parts = [code('a'), card, code('b')];
  const source = doc(para2(...parts));
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(source)), doc(para2(code('ab'))));
  assert.equal(adfToText(source), 'ab');
  assert.equal(adfToMarkdown(parts), '`ab`');
  assert.equal(adfToMarkdown({ type: 'taskItem', content: parts }), '[ ] `ab`');

  const visible = { type: 'inlineCard', attrs: { data: { name: 'ref' } } };
  const separated = doc(para2(code('a'), visible, code('b')));
  assert.equal(adfToMarkdown(separated), '`a`ref`b`');
  assert.equal(adfToText(separated), 'arefb');
});

test('[CC-412] ignored annotations do not introduce backticks between code runs', () => {
  const code = (text: string, ...marks: AdfNode[]): AdfNode => ({
    type: 'text',
    text,
    marks: [{ type: 'code' }, ...marks],
  });
  const annotation = { type: 'annotation', attrs: { id: 'note' } };
  const source = doc(para2(code('a`', annotation), code('b')));
  const md = adfToMarkdown(source);
  assert.deepEqual(adfFromMarkdown(md), doc(para2(code('a`b'))));
  assert.equal(adfToText(source), 'a`b');

  const link = (href: string): AdfNode => ({ type: 'link', attrs: { href } });
  const links = doc(
    para2(code('a', link('https://a.test/')), code('b', link('https://b.test/'))),
  );
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(links)), links);
});

test('[CC-09] code runs ignore cyclic annotation metadata', () => {
  const mark: AdfNode = { type: 'annotation' };
  mark.attrs = { parent: mark };
  const node = { type: 'text', text: 'a', marks: [{ type: 'code' }, mark] };
  assert.equal(adfToMarkdown(doc(para2(node, node))), '`aa`');
});

test('[CC-413] markdown: an href ending in a backslash keeps its link', () => {
  for (const href of [
    'https://a.test/x\\',
    'https://a.test/x\\\\',
    'https://a.test/x\\y',
  ]) {
    const linked = doc(
      para2({ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href } }] }),
    );
    const md = adfToMarkdown(linked);
    assert.deepEqual(adfFromMarkdown(md), linked, md);
  }
});

test('[CC-414] markdown: a list item that opens with a code block keeps it', () => {
  const codeBlock = (text: string, language?: string): AdfNode => ({
    type: 'codeBlock',
    ...(language === undefined ? {} : { attrs: { language } }),
    content: [{ type: 'text', text }],
  });
  const item = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });
  for (const original of [
    doc({ type: 'bulletList', content: [item(codeBlock('x = 1\ny = 2', 'js'))] }),
    doc({
      type: 'orderedList',
      attrs: { order: 10 },
      content: [item(codeBlock('x'), para('after'))],
    }),
    doc({
      type: 'bulletList',
      content: [
        item(para('a'), { type: 'bulletList', content: [item(codeBlock('z'))] }),
        item(para('b')),
      ],
    }),
  ]) {
    const md = adfToMarkdown(original);
    assert.doesNotMatch(md, /^\s*(?:-|\d+\.) `/m, md);
    assert.deepEqual(adfFromMarkdown(md), original, md);
  }
});

test('[CC-590] markdown: an ordered start the reader cannot spell is pulled into nine digits', () => {
  const items = (...texts: string[]): AdfNode[] =>
    texts.map((text) => ({ type: 'listItem', content: [para(text)] }));
  for (const [order, kept] of [
    [999_999_998, 999_999_997],
    [5_000_000_000, 999_999_997],
    [-2, 0],
  ] as const) {
    const md = adfToMarkdown(
      doc({ type: 'orderedList', attrs: { order }, content: items('a', 'b', 'c') }),
    );
    assert.deepEqual(
      adfFromMarkdown(md),
      doc({ type: 'orderedList', attrs: { order: kept }, content: items('a', 'b', 'c') }),
      md,
    );
  }
  // The text path is never read back; it keeps the tenant's numbers.
  assert.equal(
    adfToText(doc({ type: 'orderedList', attrs: { order: -2 }, content: items('a') })),
    '-2. a',
  );
});

test('[CC-591] markdown: a carriage return in tenant text is a line break, not a way out of the line', () => {
  const text = (value: string, ...marks: string[]): AdfNode =>
    marks.length === 0
      ? { type: 'text', text: value }
      : { type: 'text', text: value, marks: marks.map((type) => ({ type })) };
  for (const [source, expected] of [
    [doc(para2(text('a\r- b', 'strong'))), doc(para2(text('a\n- b', 'strong')))],
    [doc(para2(text('a\r\n# b'))), doc(para2(text('a\n# b')))],
    [doc(para2(text('x\ry', 'code'))), doc(para2(text('x\ny', 'code')))],
    [
      doc({ type: 'heading', attrs: { level: 1 }, content: [text('a\rb')] }),
      doc({ type: 'heading', attrs: { level: 1 }, content: [text('a b')] }),
    ],
    [
      doc({
        type: 'bulletList',
        content: [{ type: 'listItem', content: [para('a\rb')] }],
      }),
      doc({
        type: 'bulletList',
        content: [{ type: 'listItem', content: [para('a\nb')] }],
      }),
    ],
    [
      doc(para2({ type: 'status', attrs: { text: 'x\r- y' } })),
      doc(para2(text('x\n- y'))),
    ],
  ] as const) {
    const md = adfToMarkdown(source);
    assert.doesNotMatch(md, /\r/, md);
    assert.equal(md, adfToMarkdown(expected));
    assert.equal(adfToMarkdown(adfFromMarkdown(md)), md);
  }
  // The text path is not read back and keeps the tenant's bytes.
  assert.equal(adfToText(doc(para2(text('a\rb')))), 'a\rb');
});

test('[CC-591] markdown: code keeps its indentation and final line break after CR folding', () => {
  const block = (text: string): AdfNode => ({
    type: 'codeBlock',
    content: [{ type: 'text', text }],
  });
  const list = (text: string) =>
    doc({
      type: 'orderedList',
      attrs: { order: 10 },
      content: [{ type: 'listItem', content: [block(text), para('after')] }],
    });
  const source = 'if ready:\r  first()\r\n  second()\r';
  const expected = 'if ready:\n  first()\n  second()\n';
  const md = adfToMarkdown(list(source));
  assert.equal(md, adfToMarkdown(list(expected)));
  assert.deepEqual(adfFromMarkdown(md), list(expected));
  assert.deepEqual(adfFromMarkdown(adfToMarkdown(block('x\r'))), doc(block('x\n')));
  assert.equal(adfToText(block(source)), '```\n' + source + '\n```');
});

// --- richTextLoss (V3-53) ---------------------------------------------------

test('CC-5330: richTextLoss names a table and a media group, not their implied children', () => {
  // synthetic: true
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Intro' }] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [] }] },
            ],
          },
        ],
      },
      {
        type: 'mediaSingle',
        content: [{ type: 'media', attrs: { id: 'm-1', type: 'file' } }],
      },
    ],
  };
  assert.deepEqual(richTextLoss(doc), { nodes: ['table', 'mediaSingle'], marks: [] });
});

test('CC-5330: richTextLoss reports nothing for the writable subset', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'H' }] },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'b',
                    marks: [
                      { type: 'strong' },
                      { type: 'link', attrs: { href: 'https://x' } },
                    ],
                  },
                  { type: 'hardBreak' },
                  { type: 'mention', attrs: { id: 'acc-1' } },
                ],
              },
            ],
          },
        ],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: 'x' }] },
    ],
  };
  assert.deepEqual(richTextLoss(doc), { nodes: [], marks: [] });
});

test('CC-5330: richTextLoss lists marks a string cannot carry, deduplicated in document order', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'a',
            marks: [{ type: 'textColor', attrs: { color: '#f00' } }],
          },
          {
            type: 'text',
            text: 'b',
            marks: [{ type: 'underline' }, { type: 'textColor' }],
          },
        ],
      },
      { type: 'panel', content: [{ type: 'paragraph', content: [] }] },
      { type: 'panel', content: [] },
    ],
  };
  assert.deepEqual(richTextLoss(doc), {
    nodes: ['panel'],
    marks: ['textColor', 'underline'],
  });
});

test('CC-5330: richTextLoss measures no loss for values that are not ADF documents', () => {
  for (const value of [null, undefined, 'h2. wiki text', 42, { type: 'paragraph' }, []]) {
    assert.deepEqual(richTextLoss(value), { nodes: [], marks: [] });
  }
});

test('CC-5330: richTextLoss caps each list and survives a cyclic document', () => {
  const content: unknown[] = [];
  for (let i = 0; i < MAX_LOSS_TYPES + 10; i += 1) content.push({ type: `custom${i}` });
  const wide = { type: 'doc', version: 1, content };
  assert.equal(richTextLoss(wide).nodes.length, MAX_LOSS_TYPES);

  const panel: { type: string; content: unknown[] } = { type: 'panel', content: [] };
  panel.content.push(panel);
  const cyclic = { type: 'doc', version: 1, content: [panel] };
  assert.deepEqual(richTextLoss(cyclic), { nodes: ['panel'], marks: [] });
});
