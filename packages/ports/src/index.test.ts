import { describe, expect, it } from 'vitest';
import { PACKAGE } from './index.js';

describe('@lakar/ports', () => {
  it('exports the package name', () => {
    expect(PACKAGE).toBe('@lakar/ports');
  });
});
