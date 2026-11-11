import { describe, expect, it } from "vitest";
import { WEBHOOK_TOPICS } from "@crm/shared/webhooks";
import { toggleTopic, topicGroups } from "./webhook-dialog";
import { messages, topicKeys } from "../messages";

describe("toggleTopic", () => {
  it("adds and removes topics", () => {
    expect(toggleTopic([], "contact.created", true)).toEqual(["contact.created"]);
    expect(toggleTopic(["contact.created", "deal.created"], "contact.created", false)).toEqual([
      "deal.created",
    ]);
  });

  it("treats * as everything", () => {
    expect(toggleTopic(["contact.created"], "*", true)).toEqual(["*"]);
    expect(toggleTopic(["*"], "*", false)).toEqual([]);
    expect(toggleTopic(["*"], "deal.created", true)).toEqual(["deal.created"]);
  });
});

describe("topic labels", () => {
  it("groups every topic and translates each one", () => {
    const grouped = topicGroups().flatMap((group) => group.topics);
    expect(grouped).toEqual([...WEBHOOK_TOPICS]);
    for (const topic of WEBHOOK_TOPICS) {
      const keys = topicKeys(topic);
      expect(keys, topic).not.toBeNull();
      expect(messages.de[keys!.group]).toBeTruthy();
      expect(messages.de[keys!.action]).toBeTruthy();
    }
    expect(topicKeys("webhook.test")).toEqual({ group: "group_webhook", action: "action_test" });
  });
});
