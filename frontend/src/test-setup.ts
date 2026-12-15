import "@testing-library/jest-dom";

// Default to a desktop-width viewport so docked layout tests are not
// accidentally pushed into the narrow auto-hide drawer.
Object.defineProperty(window, "innerWidth", {
  value: 1440,
  writable: true,
  configurable: true,
});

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
