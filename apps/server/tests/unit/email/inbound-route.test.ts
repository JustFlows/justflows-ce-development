// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";
import {
  chooseInboundSite,
  cursorFor,
  imapMailboxName,
  importPage,
  inboundSource,
  inboundThreadFields,
  isAutomatedMail,
  isMessageId,
  messageIdList,
  readCursor,
  rememberMessage,
  remembersMessage,
  shouldPollMailbox,
  uidsAfter,
} from "../../../src/lib/email/inbound-route.js";

const sites = [
  { id: "root", addresses: ["noreply@platform.test"] },
  { id: "support", addresses: ["support@example.test"] },
  { id: "shop", addresses: ["shop@example.test"] },
];

describe("inbound mail routing", () => {
  it("files a claimed reply on the site that owns the ticket", () => {
    expect(chooseInboundSite({
      mailboxSiteId: "root",
      claimedSiteId: "support",
      recipients: ["noreply@platform.test"],
      sites,
    })).toBe("support");
  });

  it("files a reply on the mailbox owner when that site owns the token", () => {
    expect(chooseInboundSite({
      mailboxSiteId: "root",
      claimedSiteId: "root",
      recipients: ["support@example.test"],
      sites,
    })).toBe("root");
  });

  it("files an unclaimed message on the one site whose address it was sent to", () => {
    expect(chooseInboundSite({
      mailboxSiteId: "root",
      recipients: ["support@example.test"],
      sites,
    })).toBe("support");
  });

  it("keeps the message on the mailbox owner when two sites share the address", () => {
    expect(chooseInboundSite({
      mailboxSiteId: "root",
      recipients: ["support@example.test", "shop@example.test"],
      sites,
    })).toBe("root");
  });

  it("does not open a mailbox for a subsite that must use platform mail", () => {
    expect(shouldPollMailbox({ root: false, ownAllowed: false }, { imapEnabled: true, imapHost: "imap.example.test", imapUser: "a" })).toBe(false);
    expect(shouldPollMailbox({ root: true, ownAllowed: true }, { imapEnabled: true, imapHost: "imap.example.test", imapUser: "a" })).toBe(true);
    expect(shouldPollMailbox({ root: false, ownAllowed: true }, { imapEnabled: false, imapHost: "imap.example.test", imapUser: "a" })).toBe(false);
  });

  it("remembers a message id and rejects a folder name that is not a mailbox", () => {
    expect(remembersMessage(rememberMessage(["a"], "b"), "b")).toBe(true);
    expect(imapMailboxName("INBOX")).toBe("INBOX");
    expect(imapMailboxName("../etc")).toBe("INBOX");
  });
});

describe("inbound thread fields", () => {
  it("keeps valid message ids, the sender name, Cc and the date", () => {
    expect(inboundThreadFields({
      fromName: "Ada\r\nLovelace",
      cc: ["B@Example.test", "not an address", "b@example.test"],
      messageId: "<abc.1@mail.example.test>",
      inReplyTo: "<out-1@site.example.test>",
      references: ["<root@site.example.test>", "<out-1@site.example.test>"],
      date: new Date("2026-12-07T10:00:00Z"),
    })).toEqual({
      fromName: "Ada  Lovelace",
      cc: ["b@example.test"],
      messageId: "<abc.1@mail.example.test>",
      inReplyTo: "<out-1@site.example.test>",
      references: ["<root@site.example.test>", "<out-1@site.example.test>"],
      date: "2026-12-07T10:00:00.000Z",
    });
  });

  it("leaves out ids that are not message ids, and bounds references", () => {
    expect(inboundThreadFields({ messageId: "plain-id", inReplyTo: "<a b@c>", date: new Date("nope") })).toEqual({});
    expect(isMessageId("<x@y>\r\nBcc: z@example.test")).toBe(false);
    const many = Array.from({ length: 30 }, (_, i) => `<r${i}@example.test>`).join(" ");
    const kept = messageIdList(many);
    expect(kept).toHaveLength(20);
    expect(kept[19]).toBe("<r29@example.test>");
  });
});

describe("inboundSource", () => {
  it("names the mailbox that reads a site's mail", () => {
    expect(inboundSource({ ownPolls: true, root: false, hasRoot: true, rootPolls: true })).toBe("own");
    expect(inboundSource({ ownPolls: false, root: false, hasRoot: true, rootPolls: true })).toBe("main");
    expect(inboundSource({ ownPolls: false, root: false, hasRoot: true, rootPolls: false })).toBe("none");
    expect(inboundSource({ ownPolls: false, root: true, hasRoot: true, rootPolls: true })).toBe("none");
    expect(inboundSource({ ownPolls: false, root: false, hasRoot: false, rootPolls: false })).toBe("none");
  });
});

describe("importPage", () => {
  it("pages from the newest mail to the oldest", () => {
    const uids = Array.from({ length: 30 }, (_, index) => index + 1);
    const first = importPage(uids, undefined, 25);
    expect(first.page[0]).toBe(30);
    expect(first.page).toHaveLength(25);
    expect(first.next).toBe(6);
    const second = importPage(uids, first.next ?? undefined, 25);
    expect(second.page).toEqual([5, 4, 3, 2, 1]);
    expect(second.next).toBeNull();
  });

  it("bounds the page size and ignores ids that are not mailbox ids", () => {
    expect(importPage([3, 2, 1], undefined, 0).page).toEqual([3]);
    expect(importPage(Array.from({ length: 60 }, (_, index) => index + 1), undefined, 500).page).toHaveLength(25);
    expect(importPage([0, -1, 2.5, 2, 2], undefined, 25)).toEqual({ page: [2], next: null });
    expect(importPage([], undefined, 25)).toEqual({ page: [], next: null });
  });
});

describe("mailbox cursor", () => {
  const base = { mailbox: "m1", validity: "7", uidNext: 101, recentUnread: [] as number[] };

  it("starts at new mail when a mailbox is first connected", () => {
    expect(cursorFor({ ...base, stored: null })).toEqual({ mailbox: "m1", validity: "7", lastUid: 100 });
  });

  it("also takes the last day's unread mail on a first connection", () => {
    expect(cursorFor({ ...base, stored: null, recentUnread: [98, 95, 99] }).lastUid).toBe(94);
  });

  it("keeps the stored position for the same mailbox and validity", () => {
    const stored = { mailbox: "m1", validity: "7", lastUid: 40 };
    expect(cursorFor({ ...base, stored, recentUnread: [98] })).toBe(stored);
  });

  it("starts again for another mailbox or a reset folder", () => {
    expect(cursorFor({ ...base, stored: { mailbox: "m2", validity: "7", lastUid: 40 } }).lastUid).toBe(100);
    expect(cursorFor({ ...base, stored: { mailbox: "m1", validity: "8", lastUid: 40 } }).lastUid).toBe(100);
  });

  it("never points past the newest message or below zero", () => {
    expect(cursorFor({ ...base, uidNext: 1, stored: null }).lastUid).toBe(0);
    expect(cursorFor({ ...base, uidNext: 10, stored: null, recentUnread: [0, -3] }).lastUid).toBe(9);
  });

  it("reads only messages after the cursor, oldest first", () => {
    expect(uidsAfter([12, 10, 11, 9, 11], 9, 10)).toEqual([10, 11, 12]);
    expect(uidsAfter([9], 9, 10)).toEqual([]);
    expect(uidsAfter([20, 15, 30, 25], 0, 2)).toEqual([15, 20]);
  });

  it("ignores a malformed stored cursor", () => {
    expect(readCursor(null)).toBeNull();
    expect(readCursor({ mailbox: "m1", validity: 7, lastUid: 3 })).toBeNull();
    expect(readCursor({ mailbox: "m1", validity: "7", lastUid: -1 })).toBeNull();
    expect(readCursor({ mailbox: "m1", validity: "7", lastUid: 3 })).toEqual({ mailbox: "m1", validity: "7", lastUid: 3 });
  });
});

describe("automated mail", () => {
  const line = (key: string, value: string) => ({ key, line: `${key}: ${value}` });

  it("marks auto-replies, bounces, lists and no-reply senders", () => {
    expect(isAutomatedMail([line("Auto-Submitted", "auto-replied")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([line("Precedence", "bulk")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([line("X-Autoreply", "yes")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([line("List-Unsubscribe", "<https://example.com/u>")], "notification@service.example.com")).toBe(true);
    expect(isAutomatedMail([line("List-Id", "<news.example.com>")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([line("Return-Path", "<>")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([line("Content-Type", "multipart/report; report-type=delivery-status")], "ada@example.com")).toBe(true);
    expect(isAutomatedMail([], "MAILER-DAEMON@mx.example.com")).toBe(true);
    expect(isAutomatedMail([], "no-reply@example.com")).toBe(true);
    expect(isAutomatedMail([], "donotreply+orders@example.com")).toBe(true);
  });

  it("leaves mail from a person alone", () => {
    expect(isAutomatedMail([line("Auto-Submitted", "no"), line("Return-Path", "<ada@example.com>"), line("Content-Type", "text/plain")], "ada@example.com")).toBe(false);
    expect(isAutomatedMail([line("Precedence", "first-class")], "noreen@example.com")).toBe(false);
    expect(isAutomatedMail([], "replyall@example.com")).toBe(false);
  });

  it("adds the mark to the received fields only when it applies", () => {
    expect(inboundThreadFields({ headerLines: [line("Auto-Submitted", "auto-generated")], from: "ada@example.com" })).toMatchObject({ automated: true });
    expect(inboundThreadFields({ headerLines: [], from: "ada@example.com" })).not.toHaveProperty("automated");
    expect(inboundThreadFields({})).not.toHaveProperty("automated");
  });
});
