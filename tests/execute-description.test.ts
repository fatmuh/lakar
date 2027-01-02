// The mcp `execute` tool description must mention every exec API function (api.ts = the only source).
import { describe, expect, it } from 'vitest';
import { API, API_GLOBALS } from '../packages/exec/src/api.ts';
import { EXECUTE_DESCRIPTION, ICON_SEARCH_DESCRIPTION, LAYOUT_CHECK_DESCRIPTION } from '../packages/mcp/src/server.ts';
import { FORBIDDEN_PHRASES } from '../packages/schema/src/content-rules.ts';
import { CONTRAST_MIN, CONTROL_PREFIXES, LARGE_TEXT } from '../packages/schema/src/contrast-rules.ts';

describe('execute tool description', () => {
  it.each(Object.keys(API))('mentions %s(', (name) => {
    expect(EXECUTE_DESCRIPTION).toContain(`${name}(`);
  });

  it('mentions keep, console.log, value, editId/edits, and a description of 3–8 words', () => {
    expect(Object.keys(API_GLOBALS)).toEqual(['keep', 'console']);
    for (const s of ['keep', 'console.log', 'data.value', 'editId', 'edits', '3–8 words']) expect(EXECUTE_DESCRIPTION).toContain(s);
  });

  it('mentions icons: icon_search, ICON_UNKNOWN, alias, strokeWidth on the 24 grid default 2, filled, default name/version', () => {
    for (const s of ['icon_search', 'ICON_UNKNOWN', 'alias', 'strokeWidth in units of the 24 grid (default 2)', 'filled', "'Icon / <lib> / <icon>'", 'version is filled automatically', 'brand logos']) {
      expect(EXECUTE_DESCRIPTION).toContain(s);
    }
    expect(ICON_SEARCH_DESCRIPTION).toContain('iconSearch(');
  });

  it('mentions check/bounds: findings do not cancel the commit, layout_check, a failed render is not committed', () => {
    for (const s of ['check {boards, summary:{error, warning, gate, info', 'info findings are only in layout_check', 'bounds {id:[x,y,w,h]}', 'boundsTruncated', 'Findings do not cancel the commit; fix and execute again', 'layout_check', 'not committed']) {
      expect(EXECUTE_DESCRIPTION).toContain(s);
    }
  });

  it('layout_check mentions LC-02c (non-text overflow) and LC-31 (flush at the bottom edge, flush list)', () => {
    for (const s of ['LC-02c non text', 'min(8, padding/2)', 'LC-31', 'last row of a list/table']) expect(LAYOUT_CHECK_DESCRIPTION).toContain(s);
  });

  it('layout_check mentions LC-34 (accidental sibling overlap) and LC-35 (text leaving its parent frame)', () => {
    for (const s of ['LC-34 content siblings overlapping by accident', 'intersection [x,y,w,h]', 'LC-35 text spills > 1px out of its parent frame', 'suggestion Wrap text']) expect(LAYOUT_CHECK_DESCRIPTION).toContain(s);
  });

  it('layout_check mentions LC-03, LC-06, LC-07, LC-08, LC-09, LC-10 (typography and spacing)', () => {
    for (const s of ["LC-03 'fixed' wrap text", 'LC-06 paragraph', 'LC-07 gap/padding', 'LC-08 size', 'LC-09 > 2 font families', 'LC-10 touch target < 44×44']) expect(LAYOUT_CHECK_DESCRIPTION).toContain(s);
  });

  it('layout_check mentions LC-04 with the module thresholds: large text, placeholder, control border, unlabeled icon, scrim', () => {
    for (const s of [
      `< ${CONTRAST_MIN.text}:1`,
      `≥ ${LARGE_TEXT.size} or ≥ ${LARGE_TEXT.boldSize} weight ≥ ${LARGE_TEXT.boldWeight}: < ${CONTRAST_MIN.large}:1`,
      `'Placeholder' layers always ${CONTRAST_MIN.placeholder}:1`,
      'control boundary',
      'an icon without a text label',
      'scrim warning',
      'opacity ≥ 0.5',
    ])
      expect(LAYOUT_CHECK_DESCRIPTION).toContain(s);
    for (const p of CONTROL_PREFIXES) expect(LAYOUT_CHECK_DESCRIPTION).toContain(`'${p} …'`);
    expect(LAYOUT_CHECK_DESCRIPTION).not.toContain('≥ 19 bold');
  });

  it('layout_check mentions LC-17 (similar sections) and LC-19 with every banned phrase from the module', () => {
    for (const s of ['LC-17 similar section structure', 'Jaccard ≥ 0.9', 'LC-19 banned phrases', "'Input / …' and 'Label' layers"]) expect(LAYOUT_CHECK_DESCRIPTION).toContain(s);
    for (const p of [...FORBIDDEN_PHRASES.id, ...FORBIDDEN_PHRASES.en]) expect(LAYOUT_CHECK_DESCRIPTION).toContain(`"${p}"`);
  });
});
