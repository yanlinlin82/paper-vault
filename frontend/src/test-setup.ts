import "@testing-library/jest-dom";

// Mock window.electronAPI for components that check it.
Object.defineProperty(window, "electronAPI", {
  value: { apiUrl: "/api", scaleFactor: 1 },
  writable: true,
});

// Polyfill scrollIntoView for JSDOM (used in LabelSearchDialog)
Element.prototype.scrollIntoView = vi.fn();

// Polyfill ResizeObserver for JSDOM (used in PaperList / App)
class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

Object.defineProperty(globalThis, "ResizeObserver", {
  value: ResizeObserverMock,
  writable: true,
});
