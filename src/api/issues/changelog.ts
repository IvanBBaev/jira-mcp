// api/issues/changelog.ts — changelog reads: the classic page, the Cloud
// bulkfetch and the Data Center embedded block (D517).

import { createJiraError } from '../../core/errors.js';
import { asRecord } from '../guards.js';
import { requireText, responseShapeError, send } from '../wire.js';
import { classicList } from './classic-list.js';
import { isUnknownArray, requireIssueRecord } from './errors.js';
import { ISSUE_REMEDIATION, normalizeList } from './input.js';
import {
  CHANGELOG_BULKFETCH_PATH,
  DEFAULT_CHANGELOG_PAGE_SIZE,
  ISSUE_CHANGELOG_PATH_TEMPLATE,
} from './paths.js';
import { shapeChangelogEntry } from './shape.js';
import {
  MAX_BULK_CHANGELOG_ISSUES,
  MAX_BULK_CHANGELOG_RESULTS,
  type ChangelogEntry,
  type ChangelogResult,
  type ChangelogsBulkResult,
  type GetChangelogsBulkOptions,
  type IssueChangelogPage,
  type ListChangelogOptions,
} from './types.js';
export { listChangelogDataCenter } from '../datacenter/issues.js';

/**
 * Read a page of the changelog — `GET /rest/api/3/issue/{issueIdOrKey}/changelog`.
 *
 * Jira returns it OLDEST FIRST and that order is kept: re-sorting would make
 * `startAt` meaningless. "What changed recently" reads the tail (TOOLS.md).
 */
export async function listChangelog(
  options: ListChangelogOptions,
): Promise<ChangelogResult> {
  const page = await classicList<ChangelogEntry>(options, {
    defaultPageSize: DEFAULT_CHANGELOG_PAGE_SIZE,
    suffix: '/changelog',
    pathTemplate: ISSUE_CHANGELOG_PATH_TEMPLATE,
    collection: 'values',
    map: (value) => shapeChangelogEntry(value, options.deployment),
  });
  return { ...page.meta, histories: page.items };
}

// Keep decimal strings exact. Sprint history can also echo a requested
// issue key, which the summary joins against the same set of references.
function bulkIssueId(value: unknown, requested: ReadonlySet<string>): string {
  if (typeof value === 'string') {
    if (/^\d+$/.test(value)) return value;
    if (requested.has(value) && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(value)) return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  throw responseShapeError(
    'bulk changelog',
    '"issueId" is not an exact id or a requested key',
  );
}

/**
 * One page of the change history of up to {@link MAX_BULK_CHANGELOG_ISSUES}
 * issues — `POST /rest/api/3/changelog/bulkfetch` (D150). Histories come back
 * grouped by issue id; a page can end mid-issue, and the cursor resumes it.
 * Entries are shaped exactly like {@link listChangelog}'s. Cloud only.
 */
export async function getChangelogsBulk(
  options: GetChangelogsBulkOptions,
): Promise<ChangelogsBulkResult> {
  const requested = [
    ...new Set(
      options.issues.map((issue) =>
        requireText(issue, 'issue key or id', ISSUE_REMEDIATION),
      ),
    ),
  ];
  if (requested.length === 0 || requested.length > MAX_BULK_CHANGELOG_ISSUES) {
    throw createJiraError({
      kind: 'validation',
      reason:
        `A bulk changelog read takes 1 to ${String(MAX_BULK_CHANGELOG_ISSUES)} distinct ` +
        `keys or ids, received ${String(requested.length)}. Nothing was sent.`,
      remediation: `Split the keys into batches of at most ${String(MAX_BULK_CHANGELOG_ISSUES)}.`,
    });
  }
  const maxResults = options.maxResults;
  if (
    maxResults !== undefined &&
    (!Number.isInteger(maxResults) ||
      maxResults < 1 ||
      maxResults > MAX_BULK_CHANGELOG_RESULTS)
  ) {
    throw createJiraError({
      kind: 'validation',
      reason:
        `maxResults must be a whole number from 1 to ${String(MAX_BULK_CHANGELOG_RESULTS)}, ` +
        `received ${String(maxResults)}. Nothing was sent.`,
      remediation: "Leave maxResults out for Jira's default page size.",
    });
  }
  const fieldIds = normalizeList(options.fieldIds);
  const token = options.nextPageToken?.trim();

  // A pure read on a POST verb, like the issue bulkfetch (D527).
  const response = await send(options, {
    method: 'POST',
    path: CHANGELOG_BULKFETCH_PATH,
    safe: true,
    body: {
      issueIdsOrKeys: requested,
      ...(fieldIds.length === 0 ? {} : { fieldIds }),
      ...(maxResults === undefined ? {} : { maxResults }),
      ...(token === undefined || token === '' ? {} : { nextPageToken: token }),
    },
  });

  const data = requireIssueRecord(response.data, 'bulk changelog read');
  const issues: IssueChangelogPage[] = [];
  const blocks = data.issueChangeLogs;
  if (!isUnknownArray(blocks)) {
    throw responseShapeError('bulk changelog', '"issueChangeLogs" is not an array');
  }
  const refs = new Set(requested);
  for (const block of blocks) {
    const record = asRecord(block);
    if (record === undefined) {
      options.onUnreadableHistory?.();
      continue;
    }
    if (record.issueId === undefined || record.issueId === null) {
      // The public page omits anonymous blocks. A summary still needs to
      // distinguish discarded evidence from a genuinely empty history.
      if (!isUnknownArray(record.changeHistories)) {
        options.onUnreadableHistory?.();
      } else if (record.changeHistories.length > 0) {
        options.onUnmatchedHistory?.();
      }
      continue;
    }
    const issueId = bulkIssueId(record.issueId, refs);
    if (!isUnknownArray(record.changeHistories)) {
      throw responseShapeError('bulk changelog', '"changeHistories" is not an array');
    }
    const histories: ChangelogEntry[] = [];
    for (const row of record.changeHistories) {
      const entry = shapeChangelogEntry(row, options.deployment);
      // The public projection skips bad rows and items. A summary cannot
      // distinguish that loss from a genuine empty history after projection.
      const items = asRecord(row)?.items;
      if (!isUnknownArray(items) || items.length !== entry?.items.length) {
        options.onUnreadableHistory?.();
      }
      if (entry !== undefined) histories.push(entry);
    }
    issues.push({ issueId, histories });
  }
  // The tool trims a supplied cursor and rejects blanks. Advertise only a
  // cursor that the next call can actually use to advance the read.
  const raw = data.nextPageToken;
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    throw responseShapeError('bulk changelog', '"nextPageToken" is not a string');
  }
  const next = raw?.trim() || undefined;
  if (next !== undefined && next === token) {
    throw responseShapeError('bulk changelog', 'Jira repeated the page cursor');
  }
  return {
    issues,
    requested,
    ...(fieldIds.length === 0 ? {} : { fieldIds }),
    ...(next === undefined ? {} : { nextPageToken: next }),
    hasMore: next !== undefined,
  };
}

export function incompleteChangelogNote(
  start: number,
  end: number,
  total: number,
): string {
  const held =
    end === start
      ? 'none of them'
      : `only histories ${String(start)}–${String(end - 1)} (0-based, oldest first)`;
  return (
    `INCOMPLETE: this issue has ${String(total)} change histories, and Jira Data ` +
    `Center embedded ${held} in the issue read. Data Center has no paginated ` +
    'changelog route, so the rest cannot be read through this server; do not ' +
    'present this history as complete.'
  );
}

export function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}
