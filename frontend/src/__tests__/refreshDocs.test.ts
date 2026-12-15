import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

function readDoc(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

describe("refreshDocs", () => {
  it("documents the manual refresh entry, reload scope and selection rules", () => {
    const readme = readDoc("README.md");
    expect(readme).toContain("Manual refresh");
    expect(readme).toContain("Refresh");
    expect(readme).toMatch(/`r`/);
    expect(readme).toContain("allPapers");
    expect(readme).toContain("404");
    expect(readme).toContain("checked rows");

    const architecture = readDoc("docs/architecture.md");
    expect(architecture).toMatch(/^### 4\.8 Manual refresh$/m);
    expect(architecture).toContain("frontend/src/manualRefresh.ts");
    expect(architecture).toContain("frontend/src/useManualRefresh.ts");
    expect(architecture).toContain("frontend/src/components/RefreshButton.tsx");
    expect(architecture).toContain("runManualRefresh");
    expect(architecture).toContain("clampRefreshPage");
    expect(architecture).toContain("paperExists");
    expect(architecture).toContain("labelsRefreshKey");
    expect(architecture).toContain("refreshing");
    expect(architecture).toContain("handleRefreshAll");
    expect(architecture).toContain("usePaperList.ts");

    const coverage = readDoc("docs/test-coverage.md");
    expect(coverage).toContain("src/__tests__/manualRefresh.test.ts");
    expect(coverage).toContain("src/__tests__/useManualRefresh.test.ts");
    expect(coverage).toContain("src/__tests__/RefreshButton.test.tsx");
    expect(coverage).toContain("src/__tests__/refreshDocs.test.ts");

    const interfaces = readDoc("docs/agent-interfaces.md");
    expect(interfaces).toMatch(/^### 7\.8 刷新与一致性$/m);
    expect(interfaces).toMatch(/手动刷新/);
  });

  it("documents the automatic reload scopes, skipped tools and open-tab refresh", () => {
    const interfaces = readDoc("docs/agent-interfaces.md");

    expect(interfaces).toContain("UI_RELOAD_SCOPE");
    expect(interfaces).toContain("UI_RELOAD_SKIP");
    expect(interfaces).toContain("reindex");
    expect(interfaces).toContain("citations_refresh_all");
    expect(interfaces).toContain("inbox_fetch");
    expect(interfaces).toContain("ui reload");

    const refreshSection = interfaces.match(
      /^### 7\.8 刷新与一致性\n([\s\S]*?)(?=^### 7\.9)/m,
    );
    expect(refreshSection).not.toBeNull();
    const section = refreshSection?.[1] ?? "";
    expect(section).toContain("已打开论文标签页");
    expect(section).toContain("404");
    expect(section).toContain("草稿");
    expect(section).toContain("不改变当前视图、筛选、排序、当前页、选择与打开的标签页集合");
    expect(section).not.toMatch(/ui reload.*不改变打开的标签页/);
  });
});
