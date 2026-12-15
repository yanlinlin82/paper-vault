import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appCss = readFileSync(resolve(srcDir, "App.css"), "utf8");
const inboxCss = readFileSync(
  resolve(srcDir, "components/Inbox.css"),
  "utf8",
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getRule(css: string, selector: string): string {
  const pattern = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, "m");
  const match = css.match(pattern);
  expect(match, `Expected CSS rule for selector "${selector}"`).toBeTruthy();
  return match![1];
}

function getRuleStartingWith(css: string, selector: string): string {
  const pattern = new RegExp(
    `(?:^|\\n)${escapeRegExp(selector)}[^{}]*\\{([^}]*)\\}`,
    "m",
  );
  const match = css.match(pattern);
  expect(match, `Expected CSS rule starting with "${selector}"`).toBeTruthy();
  return match![1];
}

function getDeclaration(rule: string, property: string): string | undefined {
  const pattern = new RegExp(
    `(?:^|;)\\s*${escapeRegExp(property)}\\s*:\\s*([^;]+)`,
    "m",
  );
  return rule.match(pattern)?.[1].trim();
}

function lengthToPx(value: string | undefined): number {
  expect(value, "Expected a px/rem length").toBeDefined();
  const match = value!.match(/^(-?\d+(?:\.\d+)?)(px|rem)$/i);
  expect(match, `Expected a px/rem length, got "${value}"`).toBeTruthy();
  const amount = Number(match![1]);
  return match![2].toLowerCase() === "rem" ? amount * 16 : amount;
}

describe("PaperList styles", () => {
  it("clips long table content with ellipsis in fixed layout", () => {
    const table = getRule(appCss, ".library-table");
    expect(getDeclaration(table, "width")).toBe("100%");
    expect(getDeclaration(table, "table-layout")).toBe("fixed");

    const th = getRule(appCss, ".library-table th");
    expect(getDeclaration(th, "box-sizing")).toBe("border-box");
    expect(getDeclaration(th, "overflow")).toBe("hidden");
    expect(getDeclaration(th, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(th, "white-space")).toBe("nowrap");

    const td = getRule(appCss, ".library-table td");
    expect(getDeclaration(td, "box-sizing")).toBe("border-box");

    const genericTd = getRule(appCss, ".library-table-td");
    expect(getDeclaration(genericTd, "overflow")).toBe("hidden");
    expect(getDeclaration(genericTd, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(genericTd, "white-space")).toBe("nowrap");
    expect(getDeclaration(genericTd, "max-width")).toBeUndefined();

    const titleTd = getRule(appCss, ".library-table-td-title");
    expect(getDeclaration(titleTd, "overflow")).toBe("hidden");
    expect(getDeclaration(titleTd, "max-width")).toBeUndefined();

    const titleText = getRule(appCss, ".library-table-title-text");
    expect(getDeclaration(titleText, "overflow")).toBe("hidden");
    expect(getDeclaration(titleText, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(titleText, "white-space")).toBe("nowrap");
    expect(getDeclaration(titleText, "min-width")).toBe("0");

    for (const selector of [
      ".lib-title-row",
      ".lib-translated-row",
      ".lib-labels-row",
    ]) {
      const rule = getRule(appCss, selector);
      expect(getDeclaration(rule, "overflow")).toBe("hidden");
      expect(getDeclaration(rule, "min-width")).toBe("0");
      expect(getDeclaration(rule, "max-width")).toBe("100%");
    }

    const translatedText = getRule(appCss, ".lib-translated-text");
    expect(getDeclaration(translatedText, "overflow")).toBe("hidden");
    expect(getDeclaration(translatedText, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(translatedText, "white-space")).toBe("nowrap");
    expect(getDeclaration(translatedText, "min-width")).toBe("0");

    const labelBadge = getRule(appCss, ".lib-labels-row .item-label-badge");
    expect(getDeclaration(labelBadge, "overflow")).toBe("hidden");
    expect(getDeclaration(labelBadge, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(labelBadge, "max-width")).toBeUndefined();

    const numeric = getRule(appCss, ".library-table-td-numeric");
    expect(getDeclaration(numeric, "white-space")).toBe("normal");
    expect(getDeclaration(numeric, "text-align")).toBe("center");

    const actions = getRule(appCss, ".library-table-td-actions");
    expect(getDeclaration(actions, "white-space")).toBe("normal");
    const actionButton = getRule(
      appCss,
      ".library-table-td-actions .item-action-btn",
    );
    expect(getDeclaration(actionButton, "display")).toBe("block");
  });

  it("keeps translated title and labels inline on one line", () => {
    const titleTd = getRule(appCss, ".library-table-td-title");
    expect(getDeclaration(titleTd, "white-space")).toBe("nowrap");

    const titleLine = getRule(appCss, ".lib-title-line");
    expect(getDeclaration(titleLine, "display")).toBe("flex");
    expect(getDeclaration(titleLine, "flex-wrap")).toBe("nowrap");
    expect(getDeclaration(titleLine, "white-space")).toBe("nowrap");
    expect(getDeclaration(titleLine, "min-width")).toBe("0");
    expect(getDeclaration(titleLine, "max-width")).toBe("100%");
    expect(getDeclaration(titleLine, "overflow")).toBe("hidden");

    for (const selector of [
      ".lib-title-line .lib-title-row",
      ".lib-title-line .lib-translated-row",
      ".lib-title-line .lib-labels-row",
      ".lib-title-line .inbox-translate-status",
    ]) {
      const rule = getRule(appCss, selector);
      expect(getDeclaration(rule, "min-width")).toBe("0");
      expect(getDeclaration(rule, "margin-top") ?? "0").toBe("0");
    }

    const translatedRow = getRule(appCss, ".lib-title-line .lib-translated-row");
    expect(getDeclaration(translatedRow, "border-left")).toBe(
      "1px solid var(--border-color)",
    );
    expect(getDeclaration(translatedRow, "padding-left")).toBe("6px");

    const translatedTitle = getRule(
      appCss,
      ".lib-title-line .library-table-title-translated",
    );
    expect(getDeclaration(translatedTitle, "color")).toBe(
      "var(--text-secondary)",
    );
  });

  it("truncates inline translated title and labels with ellipsis without growing the table", () => {
    const table = getRule(appCss, ".library-table");
    expect(getDeclaration(table, "width")).toBe("100%");
    expect(getDeclaration(table, "table-layout")).toBe("fixed");

    const titleTd = getRule(appCss, ".library-table-td-title");
    expect(getDeclaration(titleTd, "overflow")).toBe("hidden");
    expect(getDeclaration(titleTd, "white-space")).toBe("nowrap");

    const translatedText = getRule(appCss, ".lib-title-line .lib-translated-text");
    expect(getDeclaration(translatedText, "overflow")).toBe("hidden");
    expect(getDeclaration(translatedText, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(translatedText, "white-space")).toBe("nowrap");

    const labelsRow = getRule(appCss, ".lib-title-line .lib-labels-row");
    expect(getDeclaration(labelsRow, "flex-wrap")).toBe("nowrap");
    expect(getDeclaration(labelsRow, "overflow")).toBe("hidden");
    expect(getDeclaration(labelsRow, "min-width")).toBe("0");

    const badge = getRule(
      appCss,
      ".lib-title-line .lib-labels-row .item-label-badge",
    );
    expect(getDeclaration(badge, "overflow")).toBe("hidden");
    expect(getDeclaration(badge, "text-overflow")).toBe("ellipsis");
    expect(getDeclaration(badge, "white-space")).toBe("nowrap");
    expect(getDeclaration(badge, "max-width")).toBeDefined();
    expect(getDeclaration(badge, "max-width")).not.toBe("none");

    const baseLabelsRow = getRule(appCss, ".lib-labels-row");
    expect(getDeclaration(baseLabelsRow, "flex-wrap")).toBe("nowrap");
    expect(getDeclaration(baseLabelsRow, "overflow")).toBe("hidden");
    expect(getDeclaration(baseLabelsRow, "min-width")).toBe("0");
    expect(getDeclaration(baseLabelsRow, "max-width")).toBe("100%");
  });

  it("preserves sticky headers and essential icon column rules", () => {
    const th = getRule(appCss, ".library-table th");
    expect(getDeclaration(th, "position")).toBe("sticky");
    expect(getDeclaration(th, "top")).toMatch(/^0(?:px)?$/);

    const essentialColumns: [string, number][] = [
      [".library-table-th-check", 32],
      [".library-table-td-check", 32],
      [".library-table-th-star", 36],
      [".library-table-td-star", 36],
      [".library-table-th-pdf", 36],
      [".library-table-td-pdf", 36],
      [".library-table-th-notes", 46],
      [".library-table-td-notes", 46],
      [".library-table-td-num", 42],
    ];

    for (const [selector, minimum] of essentialColumns) {
      const rule = getRule(appCss, selector);
      expect(lengthToPx(getDeclaration(rule, "width"))).toBeGreaterThanOrEqual(
        minimum,
      );
      expect(
        lengthToPx(getDeclaration(rule, "min-width")),
      ).toBeGreaterThanOrEqual(minimum);
    }

    const numHeader = getRuleStartingWith(
      appCss,
      ".library-table th.library-table-th-num",
    );
    expect(
      lengthToPx(getDeclaration(numHeader, "width")),
    ).toBeGreaterThanOrEqual(42);
    expect(
      lengthToPx(getDeclaration(numHeader, "min-width")),
    ).toBeGreaterThanOrEqual(42);
  });

  it("keeps Inbox column resize rules intact", () => {
    const inboxTable = getRule(inboxCss, ".inbox-table");
    expect(getDeclaration(inboxTable, "width")).toBe("100%");
    expect(getDeclaration(inboxTable, "table-layout")).toBe("fixed");

    const handle = getRule(inboxCss, ".col-resize-handle");
    expect(getDeclaration(handle, "position")).toBe("absolute");
    expect(getDeclaration(handle, "cursor")).toBe("col-resize");

    const appResizeHandle = getRule(appCss, ".resize-handle");
    expect(getDeclaration(appResizeHandle, "cursor")).toBe("col-resize");
  });
});
