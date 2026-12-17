import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchBisuProfileDetails } from './bisuProfileDetails';

vi.mock('server-only', () => ({}));

const website = 'https://www.bisuhomeloans.com';
const officer = website + '/officer/sample-person';
const operations = website + '/operations/sample-person';
const email = 'sample@bisuhomeloans.com';
const name = 'Sample Person';
const contact = '<a href="mailto:Sample@BisuHomeLoans.com">Contact Sample</a>';
const phone = '<a href="tel:12025550123">Call</a>';
const load = (url = officer) => fetchBisuProfileDetails(url, email, name);

function fixture(links: string, content = '', heading = name) {
  const html = '<header><a href="tel:2025550198">Company</a></header>' +
    '<main><section><nav>Find an officer</nav><div><h1>' + heading + '</h1>' +
    '<div>' + links + '</div></div></section><section>' + content + '</section></main>' +
    '<footer><a href="mailto:' + email + '">Email</a><a href="tel:2025550199">Call</a>' +
    '<span>Company NMLS #98765</span></footer>';
  const fetchPage = vi.fn().mockResolvedValue(new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  vi.stubGlobal('fetch', fetchPage);
  return fetchPage;
}

describe('BISU individual profile details', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('loads one public page and only exposes personal contact fields after the email matches', async () => {
    const request = fixture(contact + phone + '<span><svg></svg> NMLS #<!-- -->001234</span>' +
      '<span>Irvine, CA</span><span>10+ years experience</span><span>500 loans closed</span>',
      '<h2>About Sample</h2><p>Purchases &amp; refinancing.</p>' +
      '<h3>Specialties</h3><div><span>Purchase</span><span>Refinance</span></div>' +
      '<h3>Languages</h3><div><span>Spanish</span></div><h3>Licensed states</h3><div><span>CA</span></div>');
    expect(await load()).toEqual({
      phone: '2025550123', nmls: '001234', city: 'Irvine, CA', bio: 'Purchases & refinancing.',
      specialties: ['Purchase', 'Refinance'], languages: ['Spanish'], licensedStates: ['CA'],
    });
    expect(request).toHaveBeenCalledWith(officer, {
      credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal), next: { revalidate: 600 },
    });
  });

  it('never borrows routing numbers, hidden text or unrelated NMLS identifiers', async () => {
    fixture(contact + '<script>' + phone + '</script><div hidden>' + phone + '</div>' +
      '<span aria-hidden="true">NMLS #111111</span><div style="display:none">' + phone + '</div>',
      '<a href="tel:2025550133">General inquiries</a><span>NMLS #444444</span>');
    expect(await load()).toEqual({});
  });

  it('rejects an officer with missing, conflicting or mismatched mail links', async () => {
    for (const mail of ['', '<a href="mailto:other@bisuhomeloans.com">Mail</a>',
      contact + '<a href="mailto:someone@example.test">Another</a>']) {
      fixture(mail + phone + '<span>NMLS #1234</span>');
      expect(await load()).toEqual({});
    }
  });

  it('uses the verified full operations name and focus areas without inventing contact information', async () => {
    fixture('', '<h3>Focus areas</h3><div><span>Loan setup</span></div>', ' Sample  Person ');
    expect(await load(operations)).toEqual({ specialties: ['Loan setup'] });
    fixture(phone, '', 'Another Person');
    expect(await load(operations)).toEqual({});
    fixture('<a href="mailto:other@bisuhomeloans.com">Mail</a>' + phone);
    expect(await load(operations)).toEqual({});
  });

  it('discards malformed or ambiguous phone numbers', async () => {
    for (const links of [phone + '<a href="tel:2025550100">Other</a>', '<a href="tel:2025550123;ext=1">Other</a>']) {
      fixture(contact + links);
      expect(await load()).toEqual({});
    }
  });

  it('will not send account details or request unsupported domains and paths', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    for (const url of [website + '/team#leadership', officer + '?x=1', officer + '/../staff',
      officer + '%2Floan', officer.replace('.com/', '.com.example.test/'), officer.replace('https:', 'http:')]) {
      expect(await load(url)).toEqual({});
    }
    expect(await fetchBisuProfileDetails(officer, 'external@example.test', name)).toEqual({});
    expect(request).not.toHaveBeenCalled();
  });

  it('falls back to the existing profile when the public request fails or returns non-HTML', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('{"phone":"2025550123"}', { headers: { 'Content-Type': 'application/json' } })));
    for (let i = 0; i < 3; i++) expect(await load()).toEqual({});
  });
});
