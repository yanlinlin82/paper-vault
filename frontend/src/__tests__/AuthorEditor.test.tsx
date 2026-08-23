import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AuthorEditor from "../components/AuthorEditor";
import type { AuthorName } from "../types";

describe("AuthorEditor", () => {
  it("adds a blank author row", async () => {
    const authors: AuthorName[] = [];
    const onChange = (next: AuthorName[]) => {
      authors.splice(0, authors.length, ...next);
    };
    const user = userEvent.setup();
    const { rerender } = render(
      <AuthorEditor authors={authors} onChange={onChange} />,
    );
    expect(screen.queryByPlaceholderText(/Given name/)).not.toBeInTheDocument();
    await user.click(screen.getByText("+ Add author"));
    rerender(<AuthorEditor authors={authors} onChange={onChange} />);
    expect(screen.getByPlaceholderText(/Given name/)).toBeInTheDocument();
  });

  it("toggles name <-> person without losing the split", async () => {
    const authors: AuthorName[] = [{ family: "Hu", given: "Huiqian" }];
    const onChange = (next: AuthorName[]) => {
      authors.splice(0, authors.length, ...next);
    };
    const user = userEvent.setup();
    const { rerender } = render(
      <AuthorEditor authors={authors} onChange={onChange} />,
    );

    // Person mode: given + family inputs.
    const given = screen.getByPlaceholderText(/Given name/);
    const family = screen.getByPlaceholderText(/Family name/);
    expect((given as HTMLInputElement).value).toBe("Huiqian");
    expect((family as HTMLInputElement).value).toBe("Hu");

    // Switch to a single name ("Name" button) — the split is kept internally.
    await user.click(screen.getByText("Name"));
    rerender(<AuthorEditor authors={authors} onChange={onChange} />);
    expect(screen.getByPlaceholderText(/Full name/)).toBeInTheDocument();

    // Switch back to a person — the original given/family are restored, not lost.
    await user.click(screen.getByText("Person"));
    rerender(<AuthorEditor authors={authors} onChange={onChange} />);
    const given2 = screen.getByPlaceholderText(/Given name/);
    const family2 = screen.getByPlaceholderText(/Family name/);
    expect((given2 as HTMLInputElement).value).toBe("Huiqian");
    expect((family2 as HTMLInputElement).value).toBe("Hu");
  });

  it("turns a single-token name (no given/family split) into a person", async () => {
    const authors: AuthorName[] = [{ name: "Zhang" }];
    const onChange = (next: AuthorName[]) => {
      authors.splice(0, authors.length, ...next);
    };
    const user = userEvent.setup();
    const { rerender } = render(
      <AuthorEditor authors={authors} onChange={onChange} />,
    );
    expect(screen.getByPlaceholderText(/Full name/)).toBeInTheDocument();

    await user.click(screen.getByText("Person"));
    rerender(<AuthorEditor authors={authors} onChange={onChange} />);
    // Mononym → stored as the family-name-only person form.
    expect(screen.getByPlaceholderText(/Family name/)).toBeInTheDocument();
    expect((screen.getByPlaceholderText(/Family name/) as HTMLInputElement).value).toBe(
      "Zhang",
    );
  });
});
