import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ChatMessage, ChatSource, Unsubscribe } from "@goofs/goof-sdk";
import { FilteredChatSource, allowAllMessages, resolveChatFilter } from "../src/chatSource/filter";

function message(text: string): ChatMessage {
  return {
    id: `m-${text}`,
    userId: "u1",
    userLogin: "pixel_pat",
    displayName: "Pixel Pat",
    text,
    timestamp: new Date().toISOString(),
    source: { id: "test-source", label: "Test" },
  };
}

/** A source whose messages the test drives by hand. */
class FakeChatSource implements ChatSource {
  private handlers = new Set<(msg: ChatMessage) => void>();
  sent: string[] = [];

  onMessage(handler: (msg: ChatMessage) => void): Unsubscribe {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async sendMessage(text: string): Promise<void> {
    this.sent.push(text);
  }

  emit(text: string): void {
    for (const handler of this.handlers) handler(message(text));
  }

  get subscriberCount(): number {
    return this.handlers.size;
  }
}

/**
 * The seam, not the policy. These assert that filtering has exactly one place to happen and
 * that a policy plugged into it is actually obeyed — so the day a real policy lands, the only
 * open question is the policy itself.
 */
describe("chat filtering sits between the source and the goof", () => {
  test("the filter that ships today passes everything through", () => {
    const source = new FakeChatSource();
    const filtered = new FilteredChatSource(source, resolveChatFilter("instance-1"));

    const seen: string[] = [];
    filtered.onMessage((msg) => seen.push(msg.text));
    source.emit("hello");
    source.emit("also hello");

    // Deliberate: Twitch already drops the worst of it channel-side, and the point of this
    // pass was landing the placement rather than the rule.
    assert.deepEqual(seen, ["hello", "also hello"]);
    assert.equal(allowAllMessages(message("anything"))?.text, "anything");
  });

  test("a policy may drop a message, and the goof never sees it", () => {
    const source = new FakeChatSource();
    const filtered = new FilteredChatSource(source, (msg) =>
      msg.text.includes("no") ? null : msg
    );

    const seen: string[] = [];
    filtered.onMessage((msg) => seen.push(msg.text));
    source.emit("yes");
    source.emit("no");

    assert.deepEqual(seen, ["yes"]);
  });

  test("a policy may rewrite a message rather than refuse it", () => {
    const source = new FakeChatSource();
    const filtered = new FilteredChatSource(source, (msg) => ({ ...msg, text: "[redacted]" }));

    const seen: string[] = [];
    filtered.onMessage((msg) => seen.push(msg.text));
    source.emit("something unrepeatable");

    assert.deepEqual(seen, ["[redacted]"]);
  });

  test("unsubscribing detaches from the underlying source", () => {
    const source = new FakeChatSource();
    const filtered = new FilteredChatSource(source, allowAllMessages);

    const unsubscribe = filtered.onMessage(() => {});
    assert.equal(source.subscriberCount, 1);
    unsubscribe();
    assert.equal(source.subscriberCount, 0);
  });

  test("outbound messages are the goof's own text and are not filtered", async () => {
    const source = new FakeChatSource();
    const filtered = new FilteredChatSource(source, () => null);

    await filtered.sendMessage("the goof speaking");

    assert.deepEqual(source.sent, ["the goof speaking"]);
  });
});
