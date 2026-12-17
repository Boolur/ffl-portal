import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBisuPublicDirectory, getBisuStaffDirectory } from './bisuPublicDirectory';

vi.mock('server-only', () => ({}));

const website = 'https://www.bisuhomeloans.com';
const contact = 'sample.officer@bisuhomeloans.com';
const photo = '/_next/image?url=%2Fofficers%2Fsample-person.png&amp;w=256&amp;q=75';

function card(href = '/officer/sample-person', image = photo, email = contact) {
  return '<a href="' + href + '"><div>' +
    (image ? '<img alt="Example" src="' + image + '">' : '<span>SP</span>') +
    '<div><svg></svg>NMLS #<!-- -->1234567</div><h3>Sample Person</h3>' +
    '<p>Loan Officer &amp; Manager</p><p><svg></svg><span>' + email + '</span></p>' +
    '<p>Example biography.</p></div></a>';
}

function page(html: string) {
  const request = vi.fn().mockResolvedValue(new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  vi.stubGlobal('fetch', request);
  return request;
}

describe('BISU public contact cards', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('uses one fixed cached request with no account fields and extracts only card information', async () => {
    const request = page(card(undefined, undefined, ' Sample.Officer&#64;BisuHomeLoans.com ') +
      card(website + '/officer/second', '/officers/second.jpg', 'second@bisuhomeloans.com'));
    expect(await getBisuPublicDirectory()).toEqual({
      [contact]: {
        email:contact, name:'Sample Person', bio:'Example biography.',
        profileUrl: website + '/officer/sample-person',
        photoUrl: website + '/_next/image?url=%2Fofficers%2Fsample-person.png&w=256&q=75',
        title: 'Loan Officer & Manager', nmls: '1234567',
      },
      'second@bisuhomeloans.com': {
        email:'second@bisuhomeloans.com', name:'Sample Person', bio:'Example biography.',
        profileUrl: website + '/officer/second',
        photoUrl: website + '/officers/second.jpg',
        title: 'Loan Officer & Manager', nmls: '1234567',
      },
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(website + '/officer', {
      redirect: 'error', credentials: 'omit', next: { revalidate: 600 }, signal: expect.any(AbortSignal),
    });
  });
  it('recognizes only visible staff cards, gives an individual link priority and rejects duplicate names', async () => {
    const leader = (name: string, slug: string) => '<button><div><img alt="' + name + '" src="/team/' + slug +
      '.png"></div><div></div><div><div><svg></svg>Partner</div><div><div><h3>' + name +
      '</h3><p>Leadership bio.</p></div></div></div></button>';
    const operator = '<a href="/operations/example-person"><h3>Example Person</h3><p>Partner</p><p>Operations bio.</p></a>';
    const pages = new Map([
      [website + '/team', '<div id="founders">' + leader('Sample Founder','sample-founder') +
        '<section id="leadership">' + leader('Example Person','example-person') +
        leader('Other Leader','other-leader') + leader('Wrong Person','someone-else') + '</section></div>'],
      [website + '/operations', operator + '<a href="/operations/sample-operator"><h3>Sample Operator</h3><p>Processor</p></a>'.repeat(2)],
    ]);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(pages.get(url), {headers:{'content-type':'text/html'}})));
    const staff = await getBisuStaffDirectory();
    expect(staff.get('sample founder')?.profileUrl).toBe(website + '/team#founders');
    expect(staff.get('other leader')?.profileUrl).toBe(website + '/team#leadership');
    expect(staff.get('example person')?.profileUrl).toBe(website + '/operations/example-person');
    expect(staff.get('wrong person')).toBeUndefined();
    expect(staff.get('sample operator')).toBeNull();
  });

  it('rejects ambiguous emails, out-of-domain addresses, and absent contact fields', async () => {
    page(card() + card('/officer/other') + card('/officer/third') +
      card('/officer/outside', photo, 'other@example.org') + card('/officer/blank', '', ''));
    expect(await getBisuPublicDirectory()).toEqual({});
  });

  it('ignores hidden elements, scripts, markup imitating cards, and non-profile links', async () => {
    page('<script>' + card() + '</script><template>' + card() + '</template>' +
      '<div hidden>' + card() + '</div><div class="hidden">' + card() + '</div>' +
      '<div aria-hidden="true">' + card() + '</div><div style="display:none">' + card() + '</div>' +
      '<a href="/officer/non-card"><script><p>title</p><p>' + contact + '</p></script></a>' +
      card('/officer') + card('/officer/bad/other') + card('https://www.bisuhomeloans.com.example.org/officer/test') +
      card('//example.org/officer/test') + card('/officer/../settings') + card('/officer/bad%2Fpath'));
    expect(await getBisuPublicDirectory()).toEqual({});
  });

  it.each(['', 'javascript:void(0)', '//example.org/photo.png', '/officers/../private.png',
    'https://outside.test/officers/file.png', '/_next/image?url=https://outside.test/officers/head.jpg&w=128&q=75',
    '/_next/image?url=%2Fofficers%2Ffile.jpg&url=%2Fofficers%2Fother.jpg',
    '/_next/image?url=%2Fofficers%2F..%2Fimg.png', '/officers/a.svg', '/officers/file.png?next=other',
  ])('keeps the verified profile and initials when the photo is unavailable or unsafe (%s)', async image => {
    page(card('/officer/linked', image));
    const result = (await getBisuPublicDirectory())[contact];
    expect(result.profileUrl).toBe(website + '/officer/linked');
    expect(result.photoUrl).toBeUndefined();
  });

  it('degrades to an empty enrichment on errors, timeouts, and non-HTML content', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response(card(), { status: 503, headers: { 'content-type': 'text/html' } }))
      .mockResolvedValueOnce(new Response(card(), { headers: { 'content-type': 'text/plain' } }));
    vi.stubGlobal('fetch', request);
    for (let i = 0; i < 3; i++) expect(await getBisuPublicDirectory()).toEqual({});
  });
});
