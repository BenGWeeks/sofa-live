import { describe, expect, it } from 'vitest';
import { parseFollows, followFilter, MAX_FOLLOWS } from '../src/lib/live/follows.ts';
import { displayName, newestProfiles, parseProfile, profileFilters } from '../src/lib/live/profiles.ts';
import { signedEvent } from '../src/lib/nostr/reader.ts';
import { followsEvent, forged, NOW, person, profileEvent } from './fixtures.ts';

const alice = person(), bob = person();

describe('profiles (kind 0)', () => {
  it('a short plain name and a public https picture', () => {
    expect(parseProfile(profileEvent(alice, { display_name: 'Alice‮🎙', name: 'alice', picture: 'https://nostr.build/a.png' }))).toMatchObject({ name: 'Alice🎙', picture: 'https://nostr.build/a.png' });
    expect(parseProfile(profileEvent(alice, { name: 'a'.repeat(100), picture: 'http://nostr.build/a.png' }))).toMatchObject({ picture: '' });
    expect([...parseProfile(profileEvent(alice, { name: 'a'.repeat(100) }))!.name].length).toBeLessThanOrEqual(40);
    expect(parseProfile(profileEvent(alice, 'not json'))).toBeNull();
    expect(parseProfile(profileEvent(alice, '[1,2]'))).toBeNull();
  });

  it('the newest signed profile of each wanted key; others and forgeries ignored', () => {
    const events = [
      profileEvent(alice, { name: 'Old Alice' }, NOW - 5000),
      profileEvent(alice, { name: 'New Alice' }, NOW - 100),
      forged(profileEvent(alice, { name: 'Forged' }, NOW - 10), { content: JSON.stringify({ name: 'Forged!' }) }),
      profileEvent(bob, { name: 'Bob' }),
    ];
    const got = newestProfiles(events, new Set([alice.pk]), NOW, signedEvent);
    expect(got.get(alice.pk)?.name).toBe('New Alice');
    expect(got.has(bob.pk)).toBe(false);
  });

  it('asks in batches of 100 authors', () => {
    const keys = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(64, '0'));
    expect(profileFilters(keys).map((f) => f.authors!.length)).toEqual([100, 100, 50]);
  });

  it('with no name, a short npub', () => {
    expect(displayName(alice.pk, null)).toMatch(/^npub1.{5}….{4}$/);
    expect(displayName(alice.pk, { name: 'Alice', picture: '', lud16: '', at: 0 })).toBe('Alice');
  });
});

describe('follow list (kind 3)', () => {
  it('reads who the signed-in person follows, from their newest signed list', () => {
    const events = [followsEvent(alice, [bob.pk], NOW - 5000), followsEvent(alice, [bob.pk, 'f'.repeat(64)], NOW - 100), followsEvent(bob, [alice.pk])];
    expect([...parseFollows(events, alice.pk, NOW, signedEvent)!]).toEqual([bob.pk, 'f'.repeat(64)]);
    expect(followFilter(alice.pk)).toEqual([{ kinds: [3], authors: [alice.pk], limit: 2 }]);
  });

  it('ignores forged lists, other people’s, and tags that are not keys (a key in upper case is still that key)', () => {
    const real = followsEvent(alice, [bob.pk], NOW - 500);
    const fake = forged(followsEvent(alice, [bob.pk], NOW - 10), { tags: [['p', 'e'.repeat(64)]] });
    expect([...parseFollows([real, fake], alice.pk, NOW, signedEvent)!]).toEqual([bob.pk]);
    expect(parseFollows([followsEvent(bob, [alice.pk])], alice.pk, NOW, signedEvent)).toBeNull();
    expect([...parseFollows([followsEvent(alice, ['nope', bob.pk.toUpperCase()])], alice.pk, NOW, signedEvent)!]).toEqual([bob.pk]);
  });

  it('caps a huge list', () => {
    const keys = Array.from({ length: MAX_FOLLOWS + 50 }, (_, i) => i.toString(16).padStart(64, '0'));
    expect(parseFollows([followsEvent(alice, keys)], alice.pk, NOW, signedEvent)!.size).toBe(MAX_FOLLOWS);
  });
});
