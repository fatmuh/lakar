// Pengelompokan top-level pohon Layers (spec-layer-type-icons): board ber-`section` masuk baris
// section bernama pada posisi kemunculan pertama; board tanpa section tetap top-level.
import { describe, expect, it } from 'vitest';
import { groupTopLevel, sectionKey, type TreeNode } from './format.js';

const board = (id: string, section?: string): TreeNode => ({ id, name: id, type: 'board', ...(section ? { section } : {}) } as TreeNode);
const frame = (id: string): TreeNode => ({ id, name: id, type: 'frame' });

describe('groupTopLevel', () => {
  it('tanpa section → semua node top-level apa adanya', () => {
    const nodes = [board('B1'), board('B2')];
    expect(groupTopLevel(nodes)).toEqual([
      { kind: 'node', node: nodes[0] },
      { kind: 'node', node: nodes[1] },
    ]);
  });

  it('board ber-section sama digrupkan pada posisi kemunculan pertama, urutan dokumen dijaga', () => {
    const nodes = [board('B1', 'Marketing'), board('B2'), board('B3', 'Marketing'), board('B4', 'Legal'), board('B5')];
    const top = groupTopLevel(nodes);
    expect(top.map((t) => (t.kind === 'section' ? `section:${t.name}` : t.node.id))).toEqual(['section:Marketing', 'B2', 'section:Legal', 'B5']);
    const marketing = top[0] as Extract<(typeof top)[number], { kind: 'section' }>;
    expect(marketing.boards.map((b) => b.id)).toEqual(['B1', 'B3']);
  });

  it('section hanya untuk board: node lain ber-`section` diabaikan; section kosong diabaikan', () => {
    const weird = { id: 'F1', name: 'F1', type: 'frame', section: 'X' } as TreeNode;
    const empty = board('B1', '');
    const top = groupTopLevel([weird, empty]);
    expect(top).toEqual([
      { kind: 'node', node: weird },
      { kind: 'node', node: empty },
    ]);
  });

  it('nama section case-sensitive dan persis (dua grup berbeda)', () => {
    const top = groupTopLevel([board('B1', 'Hero'), board('B2', 'hero')]);
    expect(top.filter((t) => t.kind === 'section')).toHaveLength(2);
  });

  it('non-board di top-level (dokumen rusak) tetap tampil sebagai node', () => {
    const top = groupTopLevel([frame('F1'), board('B1')]);
    expect(top.map((t) => t.kind)).toEqual(['node', 'node']);
  });
});

describe('sectionKey', () => {
  it('berprefiks `section:` agar tak bertabrakan dengan id node 8-karakter', () => {
    expect(sectionKey('Marketing')).toBe('section:Marketing');
    expect(sectionKey('Marketing')).not.toMatch(/^[A-Za-z0-9]{8}$/);
  });
});
