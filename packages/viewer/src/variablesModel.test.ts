import { describe, expect, it } from 'vitest';
import { collections, groups, newVariableName, renamePrefixOps, sections } from './variablesModel.js';

const T = {
  'dimension.spacing.10': { type: 'spacing' as const, value: 10 },
  'dimension.spacing.4': { type: 'spacing' as const, value: 4 },
  'dimension.radius.sm': { type: 'radius' as const, value: 4 },
  'dimension.base': { type: 'spacing' as const, value: 2 },
  primary: { type: 'color' as const, value: '#000000' },
};

describe('variablesModel', () => {
  it('collections from the first segment (Ungrouped last) + local empty collections', () => {
    expect(collections(T, ['brand'])).toEqual([
      { key: 'brand', label: 'Brand', count: 0 },
      { key: 'dimension', label: 'Dimension', count: 4 },
      { key: '', label: 'Ungrouped', count: 1 },
    ]);
  });
  it('groups from the middle segments; sections in natural order, ungrouped first; search & group filter', () => {
    expect(groups(T, 'dimension').map((g) => [g.key, g.count])).toEqual([['radius', 1], ['spacing', 2]]);
    const s = sections(T, 'dimension', undefined);
    expect(s.map((x) => x.group)).toEqual(['', 'radius', 'spacing']);
    expect(s[2]!.rows.map((r) => r.name)).toEqual(['dimension.spacing.4', 'dimension.spacing.10']);
    expect(sections(T, 'dimension', 'spacing').map((x) => x.group)).toEqual(['spacing']);
    expect(sections(T, 'dimension', undefined, 'SM').flatMap((x) => x.rows.map((r) => r.name))).toEqual(['dimension.radius.sm']);
  });
  it('new names are unique; prefix rename rejects clashes', () => {
    expect(newVariableName({ ...T, 'dimension.spacing.new': T['dimension.base'] }, 'dimension', 'spacing')).toBe('dimension.spacing.new-2');
    expect(renamePrefixOps(T, 'dimension.spacing', 'dimension.radius', 'group')).toEqual({ ops: [{ op: 'renameToken', from: 'dimension.spacing.10', to: 'dimension.radius.10' }, { op: 'renameToken', from: 'dimension.spacing.4', to: 'dimension.radius.4' }], label: 'Rename group dimension.spacing to dimension.radius' });
    expect(renamePrefixOps({ ...T, 'dimension.radius.4': T['dimension.base'] }, 'dimension.spacing', 'dimension.radius', 'group')).toEqual({ error: 'dimension.radius.4 already exists.' });
  });
});
