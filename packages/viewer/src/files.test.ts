// Pure file management logic + viewer hash routing. The viewer's slugify must equal the daemon's (source of truth).
import { describe, expect, it } from 'vitest';
import { slugify as daemonSlugify, withSuffix as daemonWithSuffix } from '../../daemon/src/files.ts';
import { byEdited, byName, cloudDocLink, CONNECTIONS_HASH, docHash, docLink, joinLink, localJoinLink, fileErrorText, folderHash, folderMeta, inFolder, parseRoute, parseSort, presentHash, previewSlug, searchDocs, SETTINGS_HASH, slugify, sortDocs, UPDATES_HASH, validSize, withSuffix, wrapIndex } from './files.ts';
import { parseInvite } from './inviteLink.ts';

describe('slugify (preview = daemon)', () => {
  const names = ['My Landing', '  Café — Menu 2  ', '--a__b--', '!!!', '', 'Ünïcödé Ñame', 'x'.repeat(80), `a${'-'.repeat(70)}b`, 'Landing 2026 / v2'];
  it.each(names)('%j', (name) => {
    expect(slugify(name)).toBe(daemonSlugify(name));
  });
  it('spec examples', () => {
    expect(slugify('My Landing')).toBe('my-landing');
    expect(slugify('!!!')).toBe('');
  });
  it('withSuffix equals the daemon\'s', () => {
    for (const [b, n] of [['a', 1], ['a', 2], ['x'.repeat(64), 12], [`${'y'.repeat(62)}-z`, 3]] as const) expect(withSuffix(b, n)).toBe(daemonWithSuffix(b, n));
  });
});

describe('previewSlug', () => {
  it('clash → -2, -3; invalid name → empty', () => {
    expect(previewSlug('My Landing', new Set())).toBe('my-landing');
    expect(previewSlug('My Landing', new Set(['my-landing']))).toBe('my-landing-2');
    expect(previewSlug('My Landing', new Set(['my-landing', 'my-landing-2']))).toBe('my-landing-3');
    expect(previewSlug('!!!', new Set())).toBe('');
  });
});

describe('validSize', () => {
  it('integers 1..10000', () => {
    expect([1, 10000, 375].every(validSize)).toBe(true);
    expect([0, 10001, 1.5, Number.NaN, -3].some(validSize)).toBe(false);
  });
});

describe('parseRoute', () => {
  it.each([
    ['', { name: 'recents' }],
    ['#/', { name: 'recents' }],
    ['#/files', { name: 'files' }],
    ['#/files/', { name: 'files' }],
    ['#/files/fabc1234567', { name: 'files', folder: 'fabc1234567' }],
    ['#/files/fabc1234567/', { name: 'files', folder: 'fabc1234567' }],
    ['#/files/zzz', { name: 'files', folder: 'zzz' }],
    ['#/files/%E0%A4%A', { name: 'files' }],
    ['#/files/a/b', { name: 'recents' }],
    ['#/archive', { name: 'archive' }],
    ['#/settings/connections', { name: 'connections' }],
    ['#/settings/connections/', { name: 'connections' }],
    ['#/settings/updates', { name: 'updates' }],
    ['#/settings/updates/', { name: 'updates' }],
    ['#/settings/changelog', { name: 'changelog' }],
    ['#/settings/changelog/', { name: 'changelog' }],
    ['#/settings/changelog?channel=nightly', { name: 'changelog', channel: 'nightly' }],
    ['#/settings/changelog?channel=stable', { name: 'changelog', channel: 'stable' }],
    ['#/settings/changelog?channel=beta', { name: 'changelog' }],
    ['#/settings', { name: 'settings' }],
    ['#/settings/', { name: 'settings' }],
    ['#/settings/general', { name: 'settings' }],
    ['#/settings/other', { name: 'recents' }],
    ['#/d/my-landing', { name: 'viewer', slug: 'my-landing' }],
    ['#/d/%E0%A4%A', { name: 'recents' }],
    ['#/p/my-landing', { name: 'present', slug: 'my-landing' }],
    ['#/p/my-landing/', { name: 'present', slug: 'my-landing' }],
    ['#/p/%E0%A4%A', { name: 'recents' }],
    ['#/unknown', { name: 'recents' }],
  ])('%j', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route);
  });
  it('Settings hash constants', () => {
    expect(parseRoute(SETTINGS_HASH)).toEqual({ name: 'settings' });
    expect(parseRoute('#/join?server=wss%3A%2F%2Fsync.lakar.dev&token=tok&name=Shady%20Coffee')).toEqual({ name: 'join', server: 'wss://sync.lakar.dev', token: 'tok', title: 'Shady Coffee' });
    expect(parseRoute('#/join?server=wss%3A%2F%2Fsync.lakar.dev&token=tok&name=%20')).toEqual({ name: 'join', server: 'wss://sync.lakar.dev', token: 'tok' });
    expect(parseRoute(CONNECTIONS_HASH)).toEqual({ name: 'connections' });
    expect(parseRoute(UPDATES_HASH)).toEqual({ name: 'updates' });
  });
  it('docHash round trip', () => {
    expect(parseRoute(docHash('a-b'))).toEqual({ name: 'viewer', slug: 'a-b' });
  });
  it('presentHash round trip', () => {
    expect(parseRoute(presentHash('a-b'))).toEqual({ name: 'present', slug: 'a-b' });
    expect(parseRoute(presentHash('a-b', { flow: 'Flow0001' }))).toEqual({ name: 'present', slug: 'a-b', flow: 'Flow0001' });
    expect(parseRoute(presentHash('a-b', { board: 'Board001' }))).toEqual({ name: 'present', slug: 'a-b', board: 'Board001' });
  });
  it('folderHash round trip; without id → Files', () => {
    expect(parseRoute(folderHash('fabc1234567'))).toEqual({ name: 'files', folder: 'fabc1234567' });
    expect(folderHash()).toBe('#/files');
    expect(folderHash(null)).toBe('#/files');
  });
});

describe('docLink / byName', () => {
  it('loopback link to the viewer', () => {
    expect(docLink(7466, 'my-landing')).toBe('http://127.0.0.1:7466/app/#/d/my-landing');
    expect(cloudDocLink('https://app.lakar.dev', 'my-landing')).toBe('https://app.lakar.dev/#/d/my-landing');
    expect(cloudDocLink('https://app.lakar.dev/', 'a b')).toBe(`https://app.lakar.dev/${docHash('a b')}`);
    expect(cloudDocLink('https://app.lakar.dev/', 'a b')).toBe('https://app.lakar.dev/#/d/a%20b');
  });

  it('localJoinLink: relative to the current viewer document (desktop /app/, web root /)', () => {
    const q = '#/join?server=wss%3A%2F%2Fsync.example.com&token=tok%20en';
    // Desktop: lakard serves the viewer at /app/ (the fallback port comes along).
    expect(localJoinLink('wss://sync.example.com', 'tok en', 'http://127.0.0.1:7777/app/')).toBe(`http://127.0.0.1:7777/app/${q}`);
    expect(localJoinLink('wss://sync.example.com', 'tok en', 'http://127.0.0.1:7777/app/index.html?x=1#/d/a')).toBe(`http://127.0.0.1:7777/app/${q}`);
    // Web: the cloud gateway serves the viewer at the root.
    expect(localJoinLink('wss://sync.example.com', 'tok en', 'https://app.lakar.dev/')).toBe(`https://app.lakar.dev/${q}`);
    expect(localJoinLink('wss://sync.example.com', 'tok en', 'https://app.lakar.dev/?x=1#/d/a')).toBe(`https://app.lakar.dev/${q}`);
    // Web client `/r/<name>` (self-hosted room Share): document directory `/r/`; parseInvite still reads it.
    expect(localJoinLink('wss://sync.example.com', 'tok en', 'https://app.lakar.dev/r/My-Room#t=x')).toBe(`https://app.lakar.dev/r/${q}`);
    // A token with spaces fails parseInvite's TOKEN_PATTERN; the round trip uses a valid token.
    expect(parseInvite(localJoinLink('wss://sync.example.com', 'AbC_12-x', 'https://app.lakar.dev/r/My-Room#t=x'))).toEqual({ server: 'wss://sync.example.com', token: 'AbC_12-x' });
  });

  it('localJoinLink without location → default lakard viewer', () => {
    expect(typeof location).toBe('undefined');
    expect(localJoinLink('wss://s', 't')).toBe('http://127.0.0.1:7466/app/#/join?server=wss%3A%2F%2Fs&token=t');
  });
  it('joinLink: Lakar Cloud room → app.lakar.dev web link; self-hosted server → local link', () => {
    expect(joinLink('wss://sync.lakar.dev', 'AbC_12-x', 'My Landing Page')).toBe('https://app.lakar.dev/r/My-Landing-Page#t=AbC_12-x');
    expect(joinLink('https://sync.lakar.dev', 'AbC_12-x')).toBe('https://app.lakar.dev/r/#t=AbC_12-x');
    expect(joinLink('wss://sync.example.com', 'tok', 'X')).toMatch(/\/app\/#\/join\?server=wss%3A%2F%2Fsync\.example\.com&token=tok$/);
  });
  it('sort by name', () => {
    expect(byName([{ slug: 'b' }, { slug: 'a' }, { slug: 'a-2' }]).map((d) => d.slug)).toEqual(['a', 'a-2', 'b']);
    expect(byName([{ slug: 'z', name: 'Alpha' }, { slug: 'a', name: 'Zulu' }, { slug: 'b' }]).map((d) => d.slug)).toEqual(['z', 'b', 'a']);
  });
});

describe('searchDocs', () => {
  const docs = ['creative-waterfall', 'scratchpad', 'welcome-to-paper', 'waterfall-2', 'Wa-upper'].map((slug) => ({ slug }));
  it('matches in the slug, case-insensitive, list order', () => {
    expect(searchDocs(docs, 'wa').map((d) => d.slug)).toEqual(['creative-waterfall', 'waterfall-2', 'Wa-upper']);
    expect(searchDocs(docs, '  WA ').map((d) => d.slug)).toEqual(['creative-waterfall', 'waterfall-2', 'Wa-upper']);
  });
  it('empty / spaces query → empty; no results → empty', () => {
    expect(searchDocs(docs, '')).toEqual([]);
    expect(searchDocs(docs, '   ')).toEqual([]);
    expect(searchDocs(docs, 'pricing')).toEqual([]);
  });
  it('at most `limit` (default 8)', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ slug: `file-${i}` }));
    expect(searchDocs(many, 'file')).toHaveLength(8);
    expect(searchDocs(many, 'file', 3).map((d) => d.slug)).toEqual(['file-0', 'file-1', 'file-2']);
  });
});

describe('wrapIndex', () => {
  it('wraps at both ends', () => {
    expect(wrapIndex(0, 3, 1)).toBe(1);
    expect(wrapIndex(2, 3, 1)).toBe(0);
    expect(wrapIndex(0, 3, -1)).toBe(2);
    expect(wrapIndex(1, 3, -1)).toBe(0);
    expect(wrapIndex(0, 1, 1)).toBe(0);
  });
  it('n = 0 → 0', () => {
    expect(wrapIndex(0, 0, 1)).toBe(0);
    expect(wrapIndex(0, 0, -1)).toBe(0);
  });
});

describe('folderMeta / inFolder', () => {
  it('Empty, 1 file, N files', () => {
    expect(folderMeta(0)).toBe('Empty');
    expect(folderMeta(1)).toBe('1 file');
    expect(folderMeta(2)).toBe('2 files');
    expect(folderMeta(12)).toBe('12 files');
  });
  it('root = files without a folder; folder = its members; order kept', () => {
    const docs = ['c', 'a', 'b', 'd'].map((slug) => ({ slug }));
    const membership = { a: 'f1', b: 'f2', d: 'f1', ghost: 'f1' };
    expect(inFolder(docs, membership, null).map((d) => d.slug)).toEqual(['c']);
    expect(inFolder(docs, membership, 'f1').map((d) => d.slug)).toEqual(['a', 'd']);
    expect(inFolder(docs, membership, 'f9')).toEqual([]);
  });
});

describe('sortDocs (Files page: Last edited / Name)', () => {
  const docs = [
    { slug: 'b', updatedAt: '2026-11-20T10:00:00.000Z' },
    { slug: 'a', updatedAt: '2026-11-21T10:00:00.000Z' },
    { slug: 'c', updatedAt: '2026-11-21T10:00:00.000Z' },
  ];
  it('edited: newest first, ties by name; name: alphabetical', () => {
    expect(byEdited(docs).map((d) => d.slug)).toEqual(['a', 'c', 'b']);
    expect(sortDocs(docs, 'edited').map((d) => d.slug)).toEqual(['a', 'c', 'b']);
    expect(sortDocs(docs, 'name').map((d) => d.slug)).toEqual(['a', 'b', 'c']);
    expect(sortDocs([{ slug: 'z', name: 'Alpha', updatedAt: 'x' }, { slug: 'a', name: 'Zulu', updatedAt: 'x' }, { slug: 'b', updatedAt: 'x' }], 'name').map((d) => d.slug)).toEqual(['z', 'b', 'a']);
  });
  it('parseSort: unknown value → edited', () => {
    expect(parseSort('name')).toBe('name');
    expect(parseSort('edited')).toBe('edited');
    expect(parseSort(null)).toBe('edited');
    expect(parseSort('size')).toBe('edited');
  });
});

describe('fileErrorText: daemon messages do not show in the UI', () => {
  const apiError = (code: string, message: string, retryable = false) => Object.assign(new Error(message), { code, retryable });
  const fallback = (e: unknown) => `fallback:${(e as Error).message}`;
  const daemonWords = /document|daemon|does not exist|in the archive/;
  it.each([
    ['rename', apiError('CONFLICT', 'document pricing already exists'), 'A file named “pricing” already exists. Choose another name.'],
    ['rename', apiError('CONFLICT', 'document pricing already exists in the archive'), 'An archived file is already named “pricing”. Choose another name, or delete it from Archive first.'],
    ['unarchive', apiError('CONFLICT', 'document pricing already exists'), 'A file named “pricing” is already in your files. Rename or delete it first, then unarchive.'],
    ['duplicate', apiError('CONFLICT', 'document pricing-copy was just created', true), 'Another file with this name was just created. Try again.'],
    ['delete', apiError('NOT_FOUND', 'document pricing does not exist'), '“pricing” no longer exists. It may have been renamed or deleted in another window.'],
    ['move', apiError('NOT_FOUND', 'folder f1 does not exist'), 'This folder or file no longer exists. It may have been deleted in another window.'],
    ['archive', apiError('EXEC_ERROR', 'internal daemon error: EPERM: operation not permitted, rename', true), 'Lakar couldn’t save this change (EPERM: operation not permitted, rename). Try again.'],
    ['create', apiError('SCHEMA_INVALID', 'name: invalid name'), 'That name or size isn’t valid. Use letters or numbers, and board sizes from 1 to 10000 px.'],
    ['archive', apiError('RENDER_FAILED', 'render failed'), 'Something went wrong (RENDER_FAILED). Try again.'],
  ] as const)('%s %#', (op, e, text) => {
    const out = fileErrorText(e, op, 'pricing', fallback);
    expect(out).toBe(text);
    expect(out).not.toMatch(daemonWords);
  });
  it('without a code (network/offline) → fallback; copy without a code → clipboard message', () => {
    expect(fileErrorText(new Error('Failed to fetch'), 'rename', 'a', fallback)).toBe('fallback:Failed to fetch');
    expect(fileErrorText(new Error('clipboard not available'), 'copy', 'a', fallback)).toBe('Couldn’t copy to the clipboard. Select the text and copy it manually.');
  });
});
