// Tests for `jira_sprint_summary` (D155): the composite sprint read.
//
// Contract tier — the fake answers programmed routes and throws on anything
// else, so a read the summary should have skipped fails loudly. Bodies are
// synthetic, hand-shaped from JIRA-API.md.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLOUD_API } from '../api/port.js';
import {
  createFakeClock,
  createFakeJiraRequest,
  createFakeLogger,
  jiraOk,
} from '../core/fakes/index.js';
import type { JiraRequestFn } from '../core/types.js';
import type { ToolCtx, ToolResult } from '../mcp/types.js';
import { agilePackage } from './agile.js';
import {
  SPRINT_FIELD_TYPE,
  addedAfterStart,
  categoryOf,
  sprintIdsOf,
  sprintSummaryTool,
  totalsOf,
} from './sprint-summary.js';

const SPRINT_ROUTE = 'GET /rest/agile/1.0/sprint/42';
const SPRINT_ISSUES_ROUTE = 'GET /rest/software/1.0/sprint/42/issue';
const BOARD_CONFIG_ROUTE = 'GET /rest/agile/1.0/board/17/configuration';
const FIELDS_ROUTE = 'GET /rest/api/3/field';
const CHANGELOG_ROUTE = 'POST /rest/api/3/changelog/bulkfetch';

const START = '2026-10-01T09:00:00.000Z';

function createCtx(jira: JiraRequestFn): ToolCtx {
  const clock = createFakeClock(1_000);
  return {
    jira,
    api: CLOUD_API,
    log: createFakeLogger({ clock }),
    clock,
    cid: 'c-test01',
    limits: { maxResultChars: 100_000, maxPages: 20 },
    deadlineAt: 61_000,
  };
}

function dataOf<T>(result: ToolResult<T>): T {
  assert.equal(result.ok, true, JSON.stringify(result.error));
  if (result.data === undefined) throw new Error('ok result carried no data');
  return result.data;
}

// synthetic — GET /rest/agile/1.0/sprint/42
const SPRINT = {
  id: 42,
  state: 'active',
  name: 'Sprint 7',
  startDate: START,
  endDate: '2026-10-15T09:00:00.000Z',
  originBoardId: 17,
  goal: 'Ship it',
};

// synthetic — GET /rest/agile/1.0/board/17/configuration
const BOARD_CONFIG = {
  id: 17,
  name: 'Team board',
  type: 'scrum',
  filter: { id: '10000' },
  columnConfig: { columns: [{ name: 'To Do', statuses: [{ id: '1' }] }] },
  estimation: { type: 'field', field: { fieldId: 'customfield_10016' } },
  ranking: { rankCustomFieldId: 10019 },
};

function issue(
  id: string,
  key: string,
  category: string,
  points?: number,
): Record<string, unknown> {
  return {
    id,
    key,
    fields: {
      summary: `Summary of ${key}`,
      status: { name: category, statusCategory: { key: category } },
      issuetype: { name: 'Story' },
      ...(points === undefined ? {} : { customfield_10016: points }),
    },
  };
}

// synthetic — GET /rest/software/1.0/sprint/42/issue (token-paged, no total)
const ISSUES_PAGE = {
  isLast: true,
  issues: [
    issue('10001', 'SAN-1', 'done', 3),
    issue('10002', 'SAN-2', 'indeterminate', 5),
    issue('10003', 'SAN-3', 'new', 2.1),
    issue('10004', 'SAN-4', 'done'),
  ],
};

// synthetic — GET /rest/api/3/field (a bare array)
const FIELDS = [
  { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
  {
    id: 'customfield_10020',
    name: 'Sprint',
    custom: true,
    schema: { type: 'array', items: 'json', custom: SPRINT_FIELD_TYPE, customId: 10020 },
  },
];

// synthetic — POST /rest/api/3/changelog/bulkfetch
const CHANGELOG = {
  issueChangeLogs: [
    {
      issueId: '10002',
      changeHistories: [
        {
          id: '1',
          created: '2026-10-03T12:00:00.000+0000',
          items: [
            { field: 'Sprint', fieldId: 'customfield_10020', from: '41', to: '41, 42' },
          ],
        },
      ],
    },
    {
      issueId: '10003',
      changeHistories: [
        {
          // Before the start: part of the commitment.
          id: '2',
          created: '2026-09-30T12:00:00.000+0000',
          items: [{ field: 'Sprint', fieldId: 'customfield_10020', from: '', to: '42' }],
        },
      ],
    },
  ],
};

function fullFake(): ReturnType<typeof createFakeJiraRequest> {
  return createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
}

test('[CC-1574] a different sprint stops the summary before any board or issue reads', async () => {
  const fake = createFakeJiraRequest().on(SPRINT_ROUTE, jiraOk({ ...SPRINT, id: 43 }));
  const result = await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn));

  assert.equal(result.ok, false);
  assert.equal(result.error?.kind, 'unexpected_shape');
  assert.equal(result.data, undefined);
  assert.deepEqual(fake.routes(), [SPRINT_ROUTE]);
});

test('[CC-1574] the summary counts, sums and finds the issue added after the start', async () => {
  const fake = fullFake();
  const result = await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn));
  const data = dataOf(result);

  assert.equal(result._untrusted, true);
  assert.equal(data.boardId, 17);
  assert.equal(data.estimationField, 'customfield_10016');
  assert.deepEqual(data.issues, {
    total: 4,
    done: 2,
    inProgress: 1,
    toDo: 1,
    unknown: 0,
  });
  assert.deepEqual(data.estimates, {
    total: 10.1,
    done: 3,
    inProgress: 5,
    toDo: 2.1,
    unknown: 0,
    unestimated: 1,
  });
  assert.deepEqual(data.completion, { issues: 0.5, estimate: 0.297 });
  assert.deepEqual(data.scopeChanges, {
    checked: true,
    added: [{ key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' }],
  });
  assert.deepEqual(data.committed, { issues: 3, estimate: 5.1 });
  assert.equal(data.partial, false);
  assert.equal(
    data.rows.find((row) => row.key === 'SAN-2')?.addedAt,
    '2026-10-03T12:00:00.000+0000',
  );
  assert.equal(data.rows.find((row) => row.key === 'SAN-4')?.estimate, undefined);

  // The changelog asks only for the Sprint field, for every issue of the sprint.
  const bulk = fake.calls.find((call) => call.method === 'POST');
  assert.deepEqual(bulk?.body, {
    issueIdsOrKeys: ['SAN-1', 'SAN-2', 'SAN-3', 'SAN-4'],
    fieldIds: ['customfield_10020'],
    maxResults: 1000,
  });
  const issuesCall = fake.calls.find((call) => call.path.endsWith('/sprint/42/issue'));
  assert.match(JSON.stringify(issuesCall?.query), /customfield_10016/);
});

test('overlapping sprint pages count a renamed issue once and withhold commitment', async () => {
  const first = { issues: ISSUES_PAGE.issues.slice(0, 2), nextPageToken: 'tok-2' };
  const second = {
    isLast: true,
    issues: [issue('10002', 'OTHER-2', 'done', 8), ...ISSUES_PAGE.issues.slice(2)],
  };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(first), 1)
    .on(SPRINT_ISSUES_ROUTE, jiraOk(second))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.equal(data.partial, true);
  assert.ok(data.notes.some((note) => /INCOMPLETE: Jira repeated/.test(note)));
  assert.equal(data.committed, undefined);
  assert.equal(data.issues.total, 4);
  assert.equal(data.estimates?.total, 10.1);
  assert.deepEqual(data.completion, { issues: 0.5, estimate: 0.297 });
  assert.deepEqual(data.scopeChanges.added, [
    { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
  ]);
  assert.deepEqual(fake.lastRequest()?.body, {
    issueIdsOrKeys: ['SAN-1', 'SAN-2', 'SAN-3', 'SAN-4'],
    fieldIds: ['customfield_10020'],
    maxResults: 1000,
  });
});

test('discarded sprint rows cannot reserve another issue id or key', async () => {
  const page = {
    isLast: true,
    issues: [
      issue('10001', 'SAN-1', 'done', 3),
      issue('10002', 'SAN-1', 'done', 99),
      issue('10002', 'SAN-2', 'indeterminate', 5),
      issue('10001', 'SAN-3', 'done', 99),
      issue('10003', 'SAN-3', 'new', 2),
    ],
  };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(page))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.equal(data.partial, true);
  assert.equal(data.committed, undefined);
  assert.equal(data.issues.total, 3);
  assert.equal(data.estimates?.total, 10);
  assert.deepEqual(
    data.rows.map((row) => row.key),
    ['SAN-1', 'SAN-2', 'SAN-3'],
  );
  assert.deepEqual(data.scopeChanges.added, [
    { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
  ]);
  assert.deepEqual(fake.lastRequest()?.body, {
    issueIdsOrKeys: ['SAN-1', 'SAN-2', 'SAN-3'],
    fieldIds: ['customfield_10020'],
    maxResults: 1000,
  });
});

test('a repeated sprint key without ids does not merge unrelated issues', async () => {
  const page = {
    isLast: true,
    issues: [{ key: 'SAN-1' }, { key: 'SAN-2' }, { key: 'san-1' }],
  };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(page))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG));
  const data = dataOf(
    await sprintSummaryTool.handler(
      { sprintId: 42, scopeChanges: false },
      createCtx(fake.fn),
    ),
  );
  assert.equal(data.partial, true);
  assert.deepEqual(
    data.rows.map((row) => row.key),
    ['SAN-1', 'SAN-2'],
  );
  assert.equal(data.issues.total, 2);
  assert.equal(data.issues.unknown, 2);
});

async function pagedSprintHistory(cycle: boolean) {
  const first = { issueChangeLogs: [], nextPageToken: 'page-a' };
  const second = { issueChangeLogs: [], nextPageToken: 'page-b' };
  const third = cycle ? { ...CHANGELOG, nextPageToken: ' page-a ' } : CHANGELOG;
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(first), 1)
    .on(CHANGELOG_ROUTE, jiraOk(second), 1)
    .on(CHANGELOG_ROUTE, jiraOk(third), 1)
    // A replay would misleadingly report a complete history.
    .on(CHANGELOG_ROUTE, jiraOk({ issueChangeLogs: [] }));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.equal(fake.calls.filter((call) => call.method === 'POST').length, 3);
  assert.deepEqual(data.scopeChanges.added, [
    { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
  ]);
  return data;
}

test('a changelog cursor cycle cannot prove sprint commitment', async () => {
  const data = await pagedSprintHistory(true);
  assert.equal(data.partial, true);
  assert.equal(data.scopeChanges.partial, true);
  assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: Jira repeated/);
  assert.doesNotMatch(JSON.stringify(data), /page-a|page-b/);
  assert.equal(data.committed, undefined);
});

test('distinct changelog cursors still allow a complete sprint summary', async () => {
  const data = await pagedSprintHistory(false);
  assert.equal(data.partial, false);
  assert.deepEqual(data.committed, { issues: 3, estimate: 5.1 });
});

test('unmatched sprint history cannot add an issue or prove commitment', async () => {
  const addedAt = '2026-10-04T10:00:00.000Z';
  const joined = {
    created: addedAt,
    items: [{ field: 'Sprint', from: '41', to: '41, 42' }],
  };
  const issueChangeLogs = [
    ...CHANGELOG.issueChangeLogs,
    { issueId: 'SAN-4', changeHistories: [joined] },
    { issueId: '99999', changeHistories: [joined] },
  ];
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk({ issueChangeLogs }));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.deepEqual(data.scopeChanges.added, [
    { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
    { key: 'SAN-4', addedAt },
  ]);
  assert.equal(data.rows.find((row) => row.key === 'SAN-4')?.addedAt, addedAt);
  assert.equal(data.partial, true);
  assert.equal(data.scopeChanges.partial, true);
  assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: .*could not be matched/);
  assert.equal(data.committed, undefined);
  assert.equal(data.issues.total, 4);
});

test('[CC-1578] anonymous histories on an earlier page cannot prove commitment', async () => {
  const addedAt = '2026-10-04T10:00:00.000Z';
  const joined = {
    created: addedAt,
    items: [{ field: 'Sprint', from: '41', to: '41, 42' }],
  };
  const last = {
    issueChangeLogs: [
      ...CHANGELOG.issueChangeLogs,
      { issueId: 'SAN-4', changeHistories: [joined] },
    ],
  };
  for (const block of [
    { changeHistories: [joined] },
    { issueId: null, changeHistories: [joined] },
    { changeHistories: [] },
  ]) {
    const first = { issueChangeLogs: [block], nextPageToken: 'next' };
    const fake = createFakeJiraRequest()
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(SPRINT_ROUTE, jiraOk(SPRINT))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk(first), 1)
      .on(CHANGELOG_ROUTE, jiraOk(last));
    const data = dataOf(
      await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
    );
    assert.equal(data.issues.total, 4);
    assert.deepEqual(data.scopeChanges.added, [
      { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
      { key: 'SAN-4', addedAt },
    ]);
    if (block.changeHistories.length === 0) {
      assert.equal(data.partial, false);
      assert.equal(data.scopeChanges.partial, undefined);
      assert.deepEqual(data.committed, { issues: 2, estimate: 5.1 });
    } else {
      assert.equal(data.partial, true);
      assert.equal(data.scopeChanges.partial, true);
      assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: .*could not be matched/);
      assert.equal(data.committed, undefined);
    }
  }
});

test('[CC-1578] dropped history data cannot certify a complete commitment', async () => {
  const change = { field: 'Sprint', from: '41', to: '41, 42' };
  const created = '2026-10-04T10:00:00.000Z';
  const block = (items: unknown) => ({
    issueId: '10004',
    changeHistories: [{ created, items }],
  });
  const empty = block([]);
  const mixed = block([change, null]);
  const unrelated = block([
    { field: 'priority', from: '41', to: '42' },
    { from: '42', to: '42, 43' },
    { from: '41', to: '43' },
  ]);
  for (const first of [
    null,
    { changeHistories: {} },
    { issueId: '10004', changeHistories: [null] },
    block(change),
    block([null]),
    block([{ from: '41', to: '41, 42' }]),
    block([{ field: ' ', fieldId: ' ', from: '41', to: '42' }]),
    mixed,
    empty,
    unrelated,
  ]) {
    const page = { issueChangeLogs: [first], nextPageToken: 'next' };
    const fake = createFakeJiraRequest()
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(SPRINT_ROUTE, jiraOk(SPRINT))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk(page), 1)
      .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
    const data = dataOf(
      await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
    );
    assert.equal(data.issues.total, 4);
    assert.deepEqual(
      data.scopeChanges.added?.map((row) => row.key),
      first === mixed ? ['SAN-2', 'SAN-4'] : ['SAN-2'],
    );
    if (first === empty || first === unrelated) {
      assert.equal(data.partial, false);
      assert.equal(data.committed?.issues, 3);
    } else {
      assert.equal(data.partial, true);
      assert.equal(data.scopeChanges.partial, true);
      assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: .*could not be read/);
      assert.equal(data.committed, undefined);
    }
  }
});

test('[CC-1578] order additions within the start millisecond', async () => {
  const startDate = '2026-10-01T10:00:00.123400+0100';
  const join = (created: string) => ({
    created,
    items: [{ field: 'Sprint', from: '41', to: '41, 42' }],
  });
  const earlier = '2026-10-01T09:00:00.123401Z';
  const latest = '2026-10-01T07:00:00.123900-02:00';
  const changelog = {
    issueChangeLogs: [
      { issueId: '10001', changeHistories: [join('2026-10-01T09:00:00.1234Z')] },
      { issueId: '10002', changeHistories: [join('2026-10-01T09:00:00.123399Z')] },
      {
        issueId: '10003',
        changeHistories: [
          join('2026-10-01T09:00:00.12341Z'),
          join(latest),
          join('2026-10-01T09:00:00.123800Z'),
        ],
      },
      { issueId: '10004', changeHistories: [join(earlier)] },
    ],
  };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, startDate }))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(changelog));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.deepEqual(data.scopeChanges.added, [
    { key: 'SAN-4', addedAt: earlier },
    { key: 'SAN-3', addedAt: latest },
  ]);
  assert.equal(data.rows[2]?.addedAt, latest);
  assert.deepEqual(data.committed, { issues: 2, estimate: 8 });
  assert.equal(data.partial, false);
});

test('[CC-1578] leading zeroes in long fractions preserve ties and returns', async () => {
  const change = (created: string, joining = true) => ({
    created,
    items: [{ field: 'Sprint', from: joining ? '' : '42', to: joining ? '42' : '' }],
  });
  const earlier = '2026-10-01T09:00:00.0100000001Z';
  const latest = '2026-10-01T07:00:00.011-02:00';
  const issueChangeLogs = [
    { issueId: '10001', changeHistories: [change('2026-10-01T09:00:00.0100000000Z')] },
    { issueId: '10002', changeHistories: [change('2026-10-01T09:00:00.0099999999Z')] },
    {
      issueId: '10003',
      changeHistories: [
        change(latest),
        change('2026-10-01T09:00:00.0100000003Z', false),
        change('2026-10-01T09:00:00.0100000002Z'),
      ],
    },
    { issueId: '10004', changeHistories: [change(earlier)] },
  ];
  for (const startDate of [
    '2026-10-01T10:00:00.010+0100',
    '2026-10-01T10:00:00.0100000000+0100',
  ]) {
    const fake = createFakeJiraRequest()
      .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, startDate }))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk({ issueChangeLogs }));
    const data = dataOf(
      await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
    );
    assert.deepEqual(data.scopeChanges.added, [
      { key: 'SAN-4', addedAt: earlier },
      { key: 'SAN-3', addedAt: latest },
    ]);
    assert.deepEqual(data.committed, { issues: 2, estimate: 8 });
    assert.equal(data.partial, false);
  }
});

test('[CC-1578] unreadable Sprint changes cannot prove a gain or commitment', async () => {
  const transition = (from: unknown, to: unknown, created = '2026-10-04T10:00:00Z') => ({
    created,
    items: [{ field: 'Sprint', fieldId: 'customfield_10020', from, to }],
  });
  const summary = async (...changeHistories: ReturnType<typeof transition>[]) => {
    const issueChangeLogs = [
      ...CHANGELOG.issueChangeLogs,
      { issueId: '10001', changeHistories },
    ];
    const fake = createFakeJiraRequest()
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(SPRINT_ROUTE, jiraOk(SPRINT))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk({ issueChangeLogs }));
    return dataOf(await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)));
  };
  const known = { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' };
  const ambiguous = transition(42, '42, 43');
  for (const change of [
    ambiguous,
    transition({}, '42'),
    transition(['42'], '42'),
    transition('41, invalid', '42'),
    transition('41, , 43', '42'),
    transition('042', '42'),
    transition('', 42),
    transition('41', 'invalid'),
  ]) {
    const data = await summary(change);
    assert.deepEqual(data.scopeChanges.added, [known]);
    assert.equal(data.partial, true);
    assert.equal(data.scopeChanges.partial, true);
    assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: .*could not be read/);
    assert.equal(data.committed, undefined);
  }

  // Keep the confirmed return even when it arrives before the unreadable change.
  const later = transition('', '42', '2026-10-05T00:00:00Z');
  for (const data of [await summary(ambiguous, later), await summary(later, ambiguous)]) {
    assert.deepEqual(data.scopeChanges.added, [
      known,
      { key: 'SAN-1', addedAt: later.created },
    ]);
    assert.equal(data.scopeChanges.partial, true);
    assert.equal(data.committed, undefined);
  }

  // A known prior membership or a known absence afterwards rules out a gain.
  const unchanged = await summary(
    transition('42', '42, 43'),
    transition('42', {}),
    transition({}, '41'),
    transition(42, '42', START),
  );
  assert.equal(unchanged.partial, false);
  assert.deepEqual(unchanged.scopeChanges.added, [known]);
  assert.deepEqual(unchanged.committed, { issues: 3, estimate: 5.1 });
  for (const from of [undefined, null, '', '  ', '41, ']) {
    const data = await summary(transition(from, '41, 42'));
    assert.equal(data.partial, false);
    assert.deepEqual(data.committed, { issues: 2, estimate: 2.1 });
  }
});

test('[CC-1578] undated sprint gains cannot prove commitment', async () => {
  const joined = { field: 'Sprint', from: '41', to: '41, 42' };
  const undated = [
    { items: [joined] },
    { created: 'unreadable timestamp', items: [joined] },
    { created: '0', items: [joined] },
    { created: '2026-09-31T12:00:00.000+0000', items: [joined] },
    { created: '2026-10-01T25:00:00Z', items: [joined] },
    { created: '2026-10-01T24:00:00.000001Z', items: [joined] },
    { created: '2026-10-01T09:00:01', items: [joined] },
  ];
  for (const history of undated) {
    const issueChangeLogs = [
      ...CHANGELOG.issueChangeLogs,
      { issueId: '10001', changeHistories: [history] },
    ];
    const fake = createFakeJiraRequest()
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(SPRINT_ROUTE, jiraOk(SPRINT))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk({ issueChangeLogs }));
    const data = dataOf(
      await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
    );
    assert.deepEqual(data.scopeChanges.added, [
      { key: 'SAN-2', addedAt: '2026-10-03T12:00:00.000+0000' },
    ]);
    assert.equal(data.partial, true);
    assert.equal(data.scopeChanges.partial, true);
    assert.match(data.scopeChanges.note ?? '', /INCOMPLETE: .*timestamp/);
    assert.equal(data.committed, undefined);
  }
});

test('[CC-1578] a valid offset can put an earlier calendar day after start', () => {
  const joined = { field: 'Sprint', from: '41', to: '41, 42' };
  const created = '2026-09-30T23:30:00.000-10:00';
  const rows = [{ created, items: [joined] }];
  assert.equal(addedAfterStart(rows, 42, Date.parse(START), new Set<string>()), created);
});

test('a different field named Sprint cannot reduce the committed estimate', async () => {
  const created = '2026-10-04T10:00:00.000Z';
  const item = { field: 'Sprint', fieldId: 'customfield_90000', from: '', to: '42' };
  const extra = {
    issueId: '10001',
    changeHistories: [
      { created, items: [item] },
      { items: [item, { field: 'Sprint', from: '42', to: '42, 43' }] },
    ],
  };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(
      CHANGELOG_ROUTE,
      jiraOk({ issueChangeLogs: [...CHANGELOG.issueChangeLogs, extra] }),
    );
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.deepEqual(data.committed, { issues: 3, estimate: 5.1 });
  assert.equal(data.rows.find((row) => row.key === 'SAN-1')?.addedAt, undefined);

  // Without a catalog identity the field name is still the available signal.
  const rows = [{ created, items: [item] }];
  assert.equal(addedAfterStart(rows, 42, Date.parse(START), new Set<string>()), created);
});

test('[CC-1575] a future sprint and scopeChanges:false skip the changelog reads', async () => {
  const future = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(
      SPRINT_ROUTE,
      jiraOk({ id: 42, state: 'future', name: 'Next', originBoardId: 17 }),
    )
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG));
  const planned = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(future.fn)),
  );
  assert.equal(planned.scopeChanges.checked, false);
  assert.match(planned.scopeChanges.reason ?? '', /not started/);
  assert.equal(planned.committed, undefined);

  const skipped = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG));
  const data = dataOf(
    await sprintSummaryTool.handler(
      { sprintId: 42, scopeChanges: false },
      createCtx(skipped.fn),
    ),
  );
  assert.deepEqual(data.scopeChanges, {
    checked: false,
    reason: 'scopeChanges was false.',
  });
  assert.equal(
    skipped.calls.some((call) => call.method === 'POST' || call.path.endsWith('/field')),
    false,
  );
});

test('[CC-1575] an invalid sprint boundary cannot prove the original commitment', async () => {
  for (const startDate of [
    '2026-09-31T09:00:00.000Z',
    '2026-10-01T09:00:00',
    '2026-10-01',
    '0',
  ]) {
    const fake = createFakeJiraRequest()
      .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, startDate }))
      .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(FIELDS_ROUTE, jiraOk(FIELDS))
      .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
    const data = dataOf(
      await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
    );
    assert.equal(data.issues.total, 4);
    assert.equal(data.estimates?.total, 10.1);
    assert.equal(data.scopeChanges.checked, false);
    assert.match(data.scopeChanges.reason ?? '', /valid sprint start time/);
    assert.equal(data.committed, undefined);
    assert.equal(fake.calls.length, 3);
  }
});

test('[CC-1575] a compact offset can put the start on the preceding UTC day', async () => {
  const startDate = '2026-10-01T00:30:00+1300';
  const fake = createFakeJiraRequest()
    .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, startDate }))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(FIELDS_ROUTE, jiraOk(FIELDS))
    .on(CHANGELOG_ROUTE, jiraOk(CHANGELOG));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.equal(data.scopeChanges.checked, true);
  assert.equal(data.committed?.issues, 2);
  assert.deepEqual(
    data.scopeChanges.added?.map((row) => row.key),
    ['SAN-3', 'SAN-2'],
  );
});

test('a planned start date does not establish a future sprint commitment', async () => {
  const fake = createFakeJiraRequest()
    .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, state: 'future' }))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE));
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn)),
  );
  assert.equal(data.sprint.startDate, START);
  assert.equal(data.issues.total, 4);
  assert.equal(data.estimates?.total, 10.1);
  assert.equal(data.scopeChanges.checked, false);
  assert.match(data.scopeChanges.reason ?? '', /not started/);
  assert.equal(data.committed, undefined);
  assert.equal(fake.calls.length, 3);
});

test('[CC-1576] an explicit board override must get its own estimation field', async () => {
  const route = 'GET /rest/agile/1.0/board/18/configuration';
  const args = { sprintId: 42, boardId: 18, scopeChanges: false };
  const fakeFor = (id: number) =>
    createFakeJiraRequest()
      .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
      .on(SPRINT_ROUTE, jiraOk(SPRINT))
      .on(route, jiraOk({ ...BOARD_CONFIG, id }));

  const wrong = fakeFor(SPRINT.originBoardId);
  const result = await sprintSummaryTool.handler(args, createCtx(wrong.fn));
  assert.equal(result.ok, false);
  assert.equal(result.error?.kind, 'unexpected_shape');
  assert.equal(result.data, undefined);
  assert.deepEqual(wrong.routes(), [SPRINT_ROUTE, route]);

  const matching = fakeFor(18);
  const data = dataOf(await sprintSummaryTool.handler(args, createCtx(matching.fn)));
  assert.equal(data.boardId, 18);
  assert.equal(data.estimationField, 'customfield_10016');
  assert.deepEqual(matching.routes(), [SPRINT_ROUTE, route, SPRINT_ISSUES_ROUTE]);
});

test('[CC-1576] a board without a field estimate counts issues only; no board says so', async () => {
  const counted = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(
      BOARD_CONFIG_ROUTE,
      jiraOk({ ...BOARD_CONFIG, estimation: { type: 'issueCount' } }),
    );
  const data = dataOf(
    await sprintSummaryTool.handler(
      { sprintId: 42, scopeChanges: false },
      createCtx(counted.fn),
    ),
  );
  assert.equal(data.estimationField, undefined);
  assert.equal(data.estimates, undefined);
  assert.deepEqual(data.completion, { issues: 0.5 });
  assert.ok(data.notes.some((note) => /counted only/.test(note)));

  const boardless = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(ISSUES_PAGE))
    .on(SPRINT_ROUTE, jiraOk({ ...SPRINT, originBoardId: undefined }));
  const orphan = dataOf(
    await sprintSummaryTool.handler(
      { sprintId: 42, scopeChanges: false },
      createCtx(boardless.fn),
    ),
  );
  assert.equal(orphan.boardId, undefined);
  assert.ok(orphan.notes.some((note) => /Pass boardId/.test(note)));
});

test('[CC-5006] a broken sprint cursor stops the report before history', async () => {
  const page = { ...ISSUES_PAGE, isLast: false, nextPageToken: { page: 2 } };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG))
    .on(SPRINT_ISSUES_ROUTE, jiraOk(page));
  const result = await sprintSummaryTool.handler({ sprintId: 42 }, createCtx(fake.fn));
  assert.equal(result.error?.kind, 'unexpected_shape');
  assert.equal(result.data, undefined);
  assert.deepEqual(fake.routes(), [
    SPRINT_ROUTE,
    BOARD_CONFIG_ROUTE,
    SPRINT_ISSUES_ROUTE,
  ]);
});

test('[CC-1577][CC-5002] a sprint larger than the issue cap is partial and says how far it got', async () => {
  // Cloud reports no total on this root (D501), so the note cannot name one.
  const page = { issues: ISSUES_PAGE.issues, nextPageToken: 'tok-2' };
  const fake = createFakeJiraRequest()
    .on(SPRINT_ISSUES_ROUTE, jiraOk(page))
    .on(SPRINT_ROUTE, jiraOk(SPRINT))
    .on(BOARD_CONFIG_ROUTE, jiraOk(BOARD_CONFIG));
  const ctx = { ...createCtx(fake.fn), limits: { maxResultChars: 100_000, maxPages: 1 } };
  const data = dataOf(
    await sprintSummaryTool.handler({ sprintId: 42, scopeChanges: false }, ctx),
  );
  assert.equal(data.partial, true);
  assert.ok(
    data.notes.some((note) =>
      /INCOMPLETE: only the first 4 issues were summarised \(Jira reports no total/.test(
        note,
      ),
    ),
  );
  assert.equal(data.committed, undefined);
});

test('[CC-1578] the pure helpers: categories, sprint ids, the add test and the totals', () => {
  assert.equal(categoryOf({ statusCategory: { key: 'done' } }), 'done');
  assert.equal(categoryOf({ statusCategory: { key: 'weird' } }), 'unknown');
  assert.equal(categoryOf(undefined), 'unknown');
  assert.deepEqual(sprintIdsOf('41, 42,'), ['41', '42']);
  assert.deepEqual(sprintIdsOf(null), []);

  const startMs = Date.parse(START);
  const ids = new Set(['customfield_10020']);
  const joined = { field: 'Sprint', from: '', to: '42' };
  // Joined, left, came back: the return counts. A move between other sprints does not.
  assert.equal(
    addedAfterStart(
      [
        { created: '2026-10-02T00:00:00.000Z', items: [joined] },
        {
          created: '2026-10-03T00:00:00.000Z',
          items: [{ field: 'Sprint', from: '42', to: '' }],
        },
        { created: '2026-10-04T00:00:00.000Z', items: [joined] },
        {
          created: '2026-10-05T00:00:00.000Z',
          items: [{ field: 'Sprint', from: '1', to: '2' }],
        },
      ],
      42,
      startMs,
      ids,
    ),
    '2026-10-04T00:00:00.000Z',
  );
  // Staying in the sprint while another is added is not an addition.
  assert.equal(
    addedAfterStart(
      [
        {
          created: '2026-10-02T00:00:00.000Z',
          items: [{ fieldId: 'customfield_10020', from: '42', to: '42, 43' }],
        },
      ],
      42,
      startMs,
      ids,
    ),
    undefined,
  );
  // Before the start, undated, or another field: never an addition.
  assert.equal(
    addedAfterStart(
      [
        { created: '2026-09-01T00:00:00.000Z', items: [joined] },
        { items: [joined] },
        {
          created: '2026-10-02T00:00:00.000Z',
          items: [{ field: 'status', from: '', to: '42' }],
        },
      ],
      42,
      startMs,
      ids,
    ),
    undefined,
  );

  assert.deepEqual(totalsOf([], true).completion, { issues: 0, estimate: 0 });
});

test('a later sprint return wins even when older history follows it', () => {
  const joined = { field: 'Sprint', from: '41', to: '41, 42' };
  const latest = '2026-10-04T10:00:00.000-0300';
  const rows = [
    { created: '2026-10-06T09:00:00.000Z', items: [{ field: 'status' }] },
    { created: latest, items: [joined] },
    { created: '2026-10-04T12:00:00.000Z', items: [joined] },
  ];
  assert.equal(addedAfterStart(rows, 42, Date.parse(START), new Set<string>()), latest);
});

test('[CC-1579] jira_sprint_summary is a read in the agile package and Cloud-only', () => {
  assert.ok(agilePackage.tools.includes(sprintSummaryTool));
  assert.equal(sprintSummaryTool.annotations.readOnlyHint, true);
  assert.equal(sprintSummaryTool.package, 'agile');
});
