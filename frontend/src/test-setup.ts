import "@testing-library/jest-dom";

// Mock window.electronAPI for components that check it.
Object.defineProperty(window, "electronAPI", {
  value: { apiUrl: "/api" },
  writable: true,
});
