// SPDX-License-Identifier: MIT
import { publicContentTypeSql } from "@justflows/content";
import { capabilityReach, type EditorialReach, type VisibilityAccess, type VisibilityRequest } from "./content-visibility.js";
import { getVisibilityScope } from "./visibility-scope.js";
import { visibilityViewerFor } from "./visibility-viewer.js";

/** The signed-in caller of an admin read (`req.session`). */
export interface ContentReader {
  userId: string;
  siteId: string;
  role: string;
}

/** An empty filter, for callers who may read every entry. */
const NO_FILTER = { sql: "", params: [] as string[] };

/**
 * Extra SQL on alias `c`, with its leading AND, that keeps an admin content
 * list or search inside what this caller may read. Someone who can update every
 * entry of the request reads everything. Anyone else (a member holding only
 * `content:read`, or an author) gets the visibility rules a visitor with their
 * roles gets on the site, and none of the account or sign-in system pages.
 * When `reach` covers their own entries, those stay readable whatever the rules.
 */
export async function readerVisibilityFilter(input: {
  access: VisibilityAccess;
  request: VisibilityRequest;
  reader: ContentReader;
  reach: EditorialReach;
}): Promise<{ sql: string; params: string[] }> {
  if (capabilityReach(input.access, "content:update", input.request) === "all") return NO_FILTER;
  const { reader } = input;
  const viewer = await visibilityViewerFor(reader.userId, reader.siteId, reader.role);
  const visible = (await getVisibilityScope(reader.siteId, viewer)).sql("c");
  const readable = `${publicContentTypeSql("c.type")} AND ${visible.sql}`;
  if (input.reach === "none") return { sql: ` AND ${readable}`, params: [...visible.params] };
  return { sql: ` AND ((${readable}) OR c.author_id = ?)`, params: [...visible.params, reader.userId] };
}

/**
 * Whether the visibility rules let this caller read one published entry: the
 * answer a visitor with their roles gets on the public site.
 */
export async function readerMaySee(reader: ContentReader, row: Record<string, unknown>): Promise<boolean> {
  const viewer = await visibilityViewerFor(reader.userId, reader.siteId, reader.role);
  const scope = await getVisibilityScope(reader.siteId, viewer);
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const groupId = text(row.translation_group_id);
  return scope.allows({ id: text(row.id), type: text(row.type), translationGroupId: groupId || null });
}
