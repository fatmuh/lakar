// setupFiles of the vitest project `viewer-dom`: jest-dom matchers, browser stubs per test, and DOM/stub cleanup afterwards.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { resetKnownCloudStatus } from '../cloudWorkspace';
import { installDomStubs } from './dom';

beforeEach(() => {
  installDomStubs();
  // The last cloud status module cache (cloudWorkspace.ts) must not leak between test cases.
  resetKnownCloudStatus();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  history.replaceState(null, '', '/');
});
