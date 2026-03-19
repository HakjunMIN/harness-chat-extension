import test from "node:test";
import assert from "node:assert/strict";
import type { TurnPlanStep } from "../protocol/v2/TurnPlanStep";
import {
  countTextLines,
  getCommandOutputDisplayMode,
  htmlToMarkdown,
  renderPlanSteps,
  truncateOutputForChat,
} from "../src/rendering";

test("htmlToMarkdown converts details and common inline tags", () => {
  const input = '<details><summary>Plan</summary><b>Hello</b><br><i>World</i></details>';
  const output = htmlToMarkdown(input);
  assert.equal(output, "\n**Plan**\n**Hello**\n*World*\n");
});

test("htmlToMarkdown converts links and blockquotes", () => {
  const input = '<a href="https://example.com">Example</a><blockquote>Line 1\nLine 2</blockquote>';
  const output = htmlToMarkdown(input);
  assert.equal(output, "[Example](https://example.com)\n> Line 1\n> Line 2\n");
});

test("renderPlanSteps renders explanation and status icons", () => {
  const steps: TurnPlanStep[] = [
    { step: "Collect data", status: "pending" },
    { step: "Apply fix", status: "inProgress" },
    { step: "Verify", status: "completed" },
  ];
  const output = renderPlanSteps(steps, "Do the task");
  assert.equal(output, "**Plan:** Do the task\n\n⬜ Collect data\n🔄 Apply fix\n✅ Verify");
});

test("htmlToMarkdown renders consecutive list items on separate lines", () => {
  const input = "<ul><li>One</li><li>Two</li></ul>";
  const output = htmlToMarkdown(input);
  assert.equal(output, "- One\n- Two\n");
});

test("getCommandOutputDisplayMode marks code-reading commands as summary-only", () => {
  assert.equal(getCommandOutputDisplayMode("nl -ba src/extension.ts"), "summary");
  assert.equal(getCommandOutputDisplayMode("cat package.json"), "summary");
  assert.equal(getCommandOutputDisplayMode("git diff HEAD~1"), "summary");
  assert.equal(getCommandOutputDisplayMode("npm test"), "stream");
});

test("countTextLines ignores a trailing newline", () => {
  assert.equal(countTextLines("one\ntwo\n"), 2);
  assert.equal(countTextLines("one\ntwo"), 2);
  assert.equal(countTextLines(""), 0);
});

test("truncateOutputForChat trims long output by lines and chars", () => {
  const output = truncateOutputForChat("1\n2\n3\n4\n5", 3, 100);
  assert.equal(output.text, "1\n2\n3");
  assert.equal(output.truncated, true);
  assert.equal(output.totalLines, 5);

  const byChars = truncateOutputForChat("abcdef", 10, 4);
  assert.equal(byChars.text, "abcd");
  assert.equal(byChars.truncated, true);
  assert.equal(byChars.totalLines, 1);
});
