import { describe, expect, it } from 'vitest';
import { isTeamsJoinLink, safeMediaImage, safeMediaLink, validateMediaInput, type MediaInput } from './media';

const sample: MediaInput = {
  kind: 'event', title: 'Holiday lunch', category: 'Community', description: 'Join the team.',
  image: '', location: '', email: '', url: '', published: true, featured: false,
  start: '2026-12-23T20:00:00.000Z', end: '2026-12-23T21:00:00.000Z',
};

describe('media input validation', () => {
  it('permits a missing join link only with an explicit publication request for a meeting', () => {
    const requestId = 'cf521ac7-ab31-4371-9280-cd67fe44dfef';
    const meeting: MediaInput = { ...sample, eventType: 'meeting',
      audience: { people: ['p1'], roles: [], teams: [], branches: [] } };
    expect(validateMediaInput(meeting, requestId)).toBeNull();
    expect(validateMediaInput(meeting, requestId.toUpperCase())).toBeNull();
    for (const invalid of ['', 'random', requestId.replace('-4', '-0'), [requestId], 123, null]) {
      expect(validateMediaInput(meeting, invalid as string)).toBeTruthy();
    }
    expect(validateMediaInput({ ...meeting, published: false }, requestId)).toBeTruthy();
    expect(validateMediaInput({ ...meeting, audience: undefined }, requestId)).toContain('Choose who');
    expect(validateMediaInput({ ...meeting, url: 'https://teams.microsoft.com/meet/1234' }, requestId)).toBeTruthy();
    expect(validateMediaInput({ ...meeting, end: '' }, requestId)).toBeTruthy();
    expect(validateMediaInput(sample, requestId)).toBeTruthy();
  });

  it('requires a Teams join link and an audience for publishing meetings only', () => {
    const meeting: MediaInput = { ...sample, eventType: 'meeting',
      audience: { people: ['p1'], roles: [], teams: [], branches: [] } };
    expect(validateMediaInput({ ...meeting, published: false })).toBeNull();
    for (const url of ['https://teams.microsoft.com/meet/123456789?p=secret',
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_example%40thread.v2/0?context=%7B%7D',
      'https://teams.cloud.microsoft/meet/123456789', 'https://teams.live.com/meet/123456789']) {
      expect(isTeamsJoinLink(url)).toBe(true);
      expect(validateMediaInput({ ...meeting, url })).toBeNull();
      expect(validateMediaInput({ ...meeting, url, audience: undefined })).toContain('Choose who');
    }
    for (const url of ['', 'https://teams.microsoft.com/', 'https://teams.microsoft.com.evil.example/meet/123',
      'https://teams.microsoft.com@evil.example/meet/123', 'https://teams.microsoft.com/l/chat/0/0',
      'https://teams.microsoft.com:3030/meet/123', 'http://teams.microsoft.com/meet/123']) {
      expect(isTeamsJoinLink(url)).toBe(false);
      expect(validateMediaInput({ ...meeting, url })).toBeTruthy();
    }
  });

  it('accepts partial drafts but checks all required fields on publish', () => {
    expect(validateMediaInput(sample)).toBeNull();
    for (const kind of ['event', 'contact', 'resource'] as const) {
      const input = { ...sample, kind, end: '' };
      expect(validateMediaInput(input)).toBeTruthy();
      expect(validateMediaInput({ ...input, published: false })).toBeNull();
      expect(validateMediaInput({ ...input, published: false, title: '   ' })).toBeTruthy();
    }
  });

  it.each([
    { start: '2026-02-30T14:10:00Z' }, { start: '2026-12-23' }, { start: sample.end },
    { end: sample.start }, { title: 'a'.repeat(121) }, { description: 'a'.repeat(4001) },
    { email: 'staff@example.com?cc=outside@example.com' }, { location: 'a'.repeat(301) },
    { image: 'javascript:alert(1)' }, { kind: 'unknown' }, { title: null }, { featured: 1 },
  ])('rejects invalid input case $#', override => {
    expect(validateMediaInput({ ...sample, ...override } as MediaInput)).toBeTruthy();
  });

  it('only accepts HTTPS links without credentials', () => {
    for (const bad of ['http://a.test', 'javascript:alert(1)', 'https://any:pwd@a.test/',
      'https://a.test\nb.test', '//a.test', 'data:text/html,test', '/relative']) {
      expect(safeMediaLink(bad)).toBe(false);
    }
    expect(safeMediaLink('https://example.com/team?folder=Holiday%20photos')).toBe(true);
  });

  it('checks image signatures, upload size and server-generated cover paths', () => {
    const jpeg = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(614396);
    expect(safeMediaImage(jpeg)).toBe(true);
    expect(safeMediaImage(jpeg + 'AAAA')).toBe(false);
    expect(safeMediaImage('data:image/webp;base64,UklGRmAAAABXRUJQVlA4IAoA')).toBe(true);
    expect(safeMediaImage('data:image/webp;base64,' + 'A'.repeat(120))).toBe(false);
    expect(safeMediaImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(safeMediaImage('https://example.com/picture.svg?file=1')).toBe(false);
    expect(safeMediaImage('/api/media?cover=cf521ac7-ab31-4371-9280-cd67fe44dfef&v=1234')).toBe(true);
    expect(safeMediaImage('/api/loans?cover=cf521ac7-ab31-4371-9280-cd67fe44dfef&v=1234')).toBe(false);
  });
});
