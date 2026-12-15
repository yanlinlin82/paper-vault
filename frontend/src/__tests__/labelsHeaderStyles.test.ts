import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const appCssPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../App.css",
);

const appCss = readFileSync(appCssPath, "utf8");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getRule(selector: string): string {
  const pattern = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, "m");
  const match = appCss.match(pattern);
  expect(match, `Expected CSS rule for selector "${selector}"`).toBeTruthy();
  return match![1];
}

function getDeclaration(rule: string, property: string): string | undefined {
  const pattern = new RegExp(
    `(?:^|;)\\s*${escapeRegExp(property)}\\s*:\\s*([^;]+)`,
    "m",
  );
  return rule.match(pattern)?.[1].trim();
}

function parseLengthToPx(value: string): number {
  const match = value.match(/^(-?\d+(?:\.\d+)?)(px|rem)$/i);
  expect(match, `Expected a px/rem length, got "${value}"`).toBeTruthy();
  const amount = Number(match![1]);
  return match![2].toLowerCase() === "rem" ? amount * 16 : amount;
}

function parsePaddingSides(value: string): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const parts = value.trim().split(/\s+/);
  let top: string;
  let right: string;
  let bottom: string;
  let left: string;

  if (parts.length === 1) {
    [top, right, bottom, left] = [parts[0], parts[0], parts[0], parts[0]];
  } else if (parts.length === 2) {
    [top, right, bottom, left] = [parts[0], parts[1], parts[0], parts[1]];
  } else if (parts.length === 3) {
    [top, right, bottom, left] = [parts[0], parts[1], parts[2], parts[1]];
  } else if (parts.length === 4) {
    [top, right, bottom, left] = [parts[0], parts[1], parts[2], parts[3]];
  } else {
    throw new Error(`Unsupported padding shorthand: "${value}"`);
  }

  return {
    top: parseLengthToPx(top),
    right: parseLengthToPx(right),
    bottom: parseLengthToPx(bottom),
    left: parseLengthToPx(left),
  };
}

describe("Labels header styles", () => {
  it("styles Labels header action buttons with a 24-28px square hit area and readable SVG sizing", () => {
    const btnIcon = getRule(".btn-icon");

    const width = btnIcon.match(/(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/)?.[1];
    const height =
      btnIcon.match(/(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px/)?.[1];
    expect(width).toBeDefined();
    expect(height).toBeDefined();
    expect(Number(width)).toBe(Number(height));
    expect(Number(width)).toBeGreaterThanOrEqual(24);
    expect(Number(width)).toBeLessThanOrEqual(28);

    expect(btnIcon).toMatch(/display\s*:\s*(?:inline-flex|flex)\b/);
    expect(btnIcon).toMatch(/align-items\s*:\s*center\b/);
    expect(btnIcon).toMatch(/justify-content\s*:\s*center\b/);

    const padding = getDeclaration(btnIcon, "padding");
    expect(padding).toBeDefined();
    expect(padding).toMatch(/^0(?:px)?$/);

    const color = getDeclaration(btnIcon, "color");
    expect(color).toBeDefined();
    expect(color).not.toMatch(/var\(--text-muted\)/);
    expect(color).toMatch(
      /var\(--(?:text-secondary|text-primary|text-color)\)/,
    );

    const svg = getRule(".btn-icon svg");
    const svgWidth = svg.match(/(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/)?.[1];
    const svgHeight =
      svg.match(/(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)px/)?.[1];
    expect(svgWidth).toBeDefined();
    expect(svgHeight).toBeDefined();
    expect(Number(svgWidth)).toBe(Number(svgHeight));
    expect(Number(svgWidth)).toBeGreaterThanOrEqual(14);
    expect(Number(svgWidth)).toBeLessThanOrEqual(20);
  });

  it("defines hover and focus-visible states plus consistent spacing and compact header padding", () => {
    const hover = getRule(".btn-icon:hover");
    expect(getDeclaration(hover, "background")).toBeTruthy();
    expect(getDeclaration(hover, "color")).toBeTruthy();

    const focusVisible = getRule(".btn-icon:focus-visible");
    const outline = getDeclaration(focusVisible, "outline");
    expect(outline).toBeDefined();
    expect(outline).not.toMatch(/^none\b/i);
    expect(outline).toMatch(/var\(--accent\)/);

    const headerActions = getRule(".labels-header-actions");
    expect(headerActions).toMatch(/display\s*:\s*flex\b/);
    expect(headerActions).toMatch(/align-items\s*:\s*center\b/);
    const gap = getDeclaration(headerActions, "gap");
    expect(gap).toBeDefined();
    expect(parseLengthToPx(gap!)).toBeGreaterThanOrEqual(2);

    const sectionTitle = getRule(".sidebar-section-title");
    const padding = getDeclaration(sectionTitle, "padding");
    expect(padding).toBeDefined();
    const sides = parsePaddingSides(padding!);
    expect(sides.top).toBeLessThanOrEqual(6);
    expect(sides.bottom).toBeLessThanOrEqual(6);
  });
});
