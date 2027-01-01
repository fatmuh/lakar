// Top-level grouping of the Layers tree (spec-layer-type-icons): boards with a `section` go into a named
// section row at the position of the first occurrence; boards without a section stay top-level.
import { describe, expect, it } from 'vitest';
import { groupTopLevel, sectionKey, type TreeNode } from './format.js';

const board = (id: string, section?: string): TreeNode => ({ id, name: id, type: 'board', ...(section ? { section } : {}) } as TreeNode);
const frame = (id: string): TreeNode => ({ id, name: id, type: 'frame' });

describe('groupTopLevel', () => {
  it('without section → all top-level nodes as they are', () => {
    const nodes = [board('B1'), board('B2')];
    expect(groupTopLevel(nodes)).toEqual([
      { kind: 'node', node: nodes[0] },
      { kind: 'node', node: nodes[1] },
    ]);
  });

  it('boards with the same section group at the first occurrence, document order kept', () => {
    const nodes = [board('B1', 'Marketing'), board('B2'), board('B3', 'Marketing'), board('B4', 'Legal'), board('B5')];
    const top = groupTopLevel(nodes);
    expect(top.map((t) => (t.kind === 'section' ? `section:${t.name}` : t.node.id))).toEqual(['section:Marketing', 'B2', 'section:Legal', 'B5']);
    const marketing = top[0] as Extract<(typeof top)[number], { kind: 'section' }>;
    expect(marketing.boards.map((b) => b.id)).toEqual(['B1', 'B3']);
  });

  it('section is only for boards: `section` on other nodes is ignored; empty section is ignored', () => {
    const weird = { id: 'F1', name: 'F1', type: 'frame', section: 'X' } as TreeNode;
    const empty = board('B1', '');
    const top = groupTopLevel([weird, empty]);
    expect(top).toEqual([
      { kind: 'node', node: weird },
      { kind: 'node', node: empty },
    ]);
  });

  it('section names are case-sensitive and exact (two different groups)', () => {
    const top = groupTopLevel([board('B1', 'Hero'), board('B2', 'hero')]);
    expect(top.filter((t) => t.kind === 'section')).toHaveLength(2);
  });

  it('a non-board at top level (broken document) still shows as a node', () => {
    const top = groupTopLevel([frame('F1'), board('B1')]);
    expect(top.map((t) => t.kind)).toEqual(['node', 'node']);
  });
});

describe('sectionKey', () => {
  it('prefixed `section:` so it does not clash with 8-character node ids', () => {
    expect(sectionKey('Marketing')).toBe('section:Marketing');
    expect(sectionKey('Marketing')).not.toMatch(/^[A-Za-z0-9]{8}$/);
  });
});
