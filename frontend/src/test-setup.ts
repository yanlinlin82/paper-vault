import "@testing-library/jest-dom";

// Mock window.electronAPI for components that check it.
Object.defineProperty(window, "electronAPI", {
  value: { apiUrl: "/api" },
  writable: true,
});

// Polyfill scrollIntoView for JSDOM (used in LabelSearchDialog)
Element.prototype.scrollIntoView = vi.fn();
