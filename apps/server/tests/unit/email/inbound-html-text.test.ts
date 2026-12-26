// SPDX-License-Identifier: MIT
import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";

/**
 * Inbound mail is parsed with mailparser, which turns an HTML body into text
 * through html-to-text and htmlparser2. pnpm-workspace.yaml forces domutils 4
 * under that chain for its security fixes; this keeps the text it makes.
 */
describe("inbound HTML mail as text", () => {
  it("keeps headings, paragraphs, lists and links", async () => {
    const raw = [
      "From: a@example.test",
      "To: b@example.test",
      "Subject: Order",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<html><body><h1>Order</h1><p>Hello <b>there</b>,</p><ul><li>one</li><li>two</li></ul><a href="https://example.test/x">link</a></body></html>',
      "",
    ].join("\r\n");
    const mail = await simpleParser(raw);
    expect(mail.text).toBe("ORDER\n\nHello there,\n\n * one\n * two\n\nlink [https://example.test/x]");
  });

  it("parses a deeply nested body without overflowing the stack", async () => {
    const body = `${"<div>".repeat(2000)}deep${"</div>".repeat(2000)}`;
    const raw = ["From: a@example.test", "Subject: Deep", "Content-Type: text/html; charset=utf-8", "", body, ""].join("\r\n");
    const mail = await simpleParser(raw);
    /** html-to-text stops at its own depth limit, so the text may be empty; it must not throw. */
    expect(typeof mail.text).toBe("string");
    expect(mail.subject).toBe("Deep");
  });
});
