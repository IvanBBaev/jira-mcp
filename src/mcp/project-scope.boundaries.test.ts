import assert from 'node:assert/strict';
import test from 'node:test';

import { createFakeJiraRequest, jiraOk } from '../core/fakes/fakeJiraRequest.js';
import { JiraError, type JiraRequestSpec } from '../core/types.js';
import { createProjectScope } from './project-scope.js';

function setup() {
  const fake = createFakeJiraRequest();
  const scope = createProjectScope({
    keys: ['ABC'],
    inner: fake.fn,
    deployment: 'cloud',
  });
  return { fake, scope };
}

const incomplete: readonly JiraRequestSpec[] = [
  { method: 'GET', path: '/project/%ZZ' },
  { method: 'GET', path: '/issue/createmeta' },
  { method: 'POST', path: '/component', body: {} },
  { method: 'POST', path: '/version', body: {} },
  { method: 'POST', path: '/bulk/issues/delete', body: { selectedIssueIdsOrKeys: [] } },
  { method: 'POST', root: 'agile', path: '/sprint', body: {} },
  { method: 'POST', root: 'agile', path: '/backlog' },
  { method: 'GET', root: 'agile', path: '/issue' },
];

for (const request of incomplete) {
  test(`project scope refuses incomplete ${request.path} before any lookup or dispatch`, async () => {
    const { fake, scope } = setup();
    for (const run of [scope.check, scope.jira]) {
      await assert.rejects(
        run(request),
        (error: unknown) => error instanceof JiraError && error.kind === 'permission',
      );
    }
    assert.equal(fake.calls.length, 0);
  });
}

test('invalid GET search syntax is rejected before dispatch', async () => {
  const { fake, scope } = setup();
  await assert.rejects(
    scope.jira({ method: 'GET', path: '/search/jql', query: { jql: '(status = Done' } }),
    (error: unknown) => error instanceof JiraError && error.kind === 'validation',
  );
  assert.equal(fake.calls.length, 0);
});

test('a search without a body is confined and checks the returned project even without an issue key', async () => {
  const { fake, scope } = setup();
  fake.on(
    'POST /rest/api/3/search/jql',
    jiraOk({ issues: [{ fields: { project: { key: 'XYZ' } } }] }),
  );
  await assert.rejects(
    scope.jira({ method: 'POST', path: '/search/jql', safe: true }),
    (error: unknown) =>
      error instanceof JiraError &&
      error.kind === 'permission' &&
      error.message.includes('XYZ'),
  );
  assert.deepEqual(fake.calls[0]?.body, { jql: 'project in ("ABC")' });
});

test('sprint creation target resolves a numeric project with the original abort signal', async () => {
  const { scope, fake } = setup();
  const { signal } = new AbortController();
  fake.on('GET /rest/agile/1.0/board/4', jiraOk({ location: { projectId: 12 } }));
  fake.on('GET /rest/api/3/project/12', jiraOk({ key: 'XYZ' }));
  await assert.rejects(
    scope.check({
      method: 'POST',
      root: 'agile',
      path: '/sprint',
      body: { originBoardId: 4 },
      signal,
    }),
    (error: unknown) => error instanceof JiraError && error.kind === 'permission',
  );
  assert.deepEqual(
    fake.calls.map((call) => call.path),
    ['/board/4', '/project/12'],
  );
  for (const call of fake.calls) assert.equal(call.signal, signal);
});

test('project list filters entries with missing keys in both response shapes', async () => {
  const items = [{ key: 'ABC' }, {}, null, { key: 'XYZ' }];
  for (const page of [false, true]) {
    const { scope, fake } = setup();
    const path = page ? '/project/search' : '/project';
    fake.on(`GET /rest/api/3${path}`, jiraOk(page ? { values: items } : items));
    const response = await scope.jira({ method: 'GET', path });
    const kept = [{ key: 'ABC' }];
    assert.deepEqual(response.data, page ? { values: kept } : kept);
  }
});

test('Data Center refuses a bulk operation when its project lookup lacks an issue list', async () => {
  const fake = createFakeJiraRequest();
  const scope = createProjectScope({
    keys: ['ABC'],
    deployment: 'datacenter',
    inner: fake.fn,
  });
  fake.on('POST /rest/api/2/search', jiraOk({ total: 2 }));
  await assert.rejects(
    scope.jira({
      method: 'POST',
      root: 'agile',
      path: '/backlog/issue',
      body: { issues: ['ABC-1', 'ABC-2'] },
    }),
    (error: unknown) => error instanceof JiraError && error.kind === 'permission',
  );
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0]?.safe, true);
  assert.equal(fake.calls[0]?.path, '/search');
});

test('component deletion requires a resolvable in-scope project', async () => {
  for (const data of [{ id: 5 }, { id: 5, projectId: 13 }]) {
    const { scope, fake } = setup();
    fake.on('GET /rest/api/3/component/5', jiraOk(data));
    fake.on('GET /rest/api/3/project/13', jiraOk({ key: 'XYZ' }));
    await assert.rejects(
      scope.jira({ method: 'DELETE', path: '/component/5' }),
      (error: unknown) => error instanceof JiraError && error.kind === 'permission',
    );
    assert.equal(fake.calls.length, data.projectId === undefined ? 1 : 2);
    assert.ok(fake.calls.every((call) => call.method === 'GET'));
  }
});

test('out-of-scope issues remain forbidden on malformed pages and queue progress responses', async () => {
  const requests: readonly JiraRequestSpec[] = [
    { method: 'GET', path: '/project/search' },
    { method: 'GET', root: 'agile', path: '/board' },
    { method: 'GET', path: '/bulk/queue/12' },
  ];
  for (const req of requests) {
    const { scope, fake } = setup();
    fake.on(
      (call) => call.path === req.path,
      jiraOk({ issues: [{ key: 'XYZ-7', fields: { project: { key: 'XYZ' } } }] }),
    );
    await assert.rejects(
      scope.jira(req),
      (error: unknown) =>
        error instanceof JiraError &&
        error.kind === 'permission' &&
        error.message.includes('XYZ-7'),
    );
    assert.equal(fake.calls.length, 1);
  }
});
