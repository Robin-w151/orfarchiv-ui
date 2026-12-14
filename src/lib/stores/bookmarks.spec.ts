import 'fake-indexeddb/auto';
import type { Story } from '#lib/models/story.ts';
import { mergeBookmarks, planBookmarkMerge } from '#lib/stores/bookmarks.ts';
import BookmarksDb from '#lib/stores/persistence/bookmarksDb.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function story(id: string, overrides: Partial<Story> = {}): Story {
  return {
    id,
    title: `Titel ${id}`,
    url: `https://orf.at/stories/${id}`,
    timestamp: '2026-11-30T10:00:00.000Z',
    source: 'news',
    isBookmarked: 1,
    isViewed: 0,
    ...overrides,
  };
}

describe('planBookmarkMerge', () => {
  it.each([
    {
      name: 'adds unknown stories',
      local: [story('A')],
      remote: [story('A'), story('B'), story('C')],
      toAdd: ['B', 'C'],
      toMarkViewed: [],
    },
    {
      name: 'marks a local story viewed when the remote one is viewed',
      local: [story('A', { isViewed: 0 })],
      remote: [story('A', { isViewed: 1 })],
      toAdd: [],
      toMarkViewed: ['A'],
    },
    {
      name: 'marks a local story without flag viewed when the remote one is viewed',
      local: [story('A', { isViewed: undefined })],
      remote: [story('A', { isViewed: 1 })],
      toAdd: [],
      toMarkViewed: ['A'],
    },
    {
      name: 'keeps a viewed local story viewed',
      local: [story('A', { isViewed: 1 })],
      remote: [story('A', { isViewed: 0 })],
      toAdd: [],
      toMarkViewed: [],
    },
    {
      name: 'never overwrites local title, url or timestamp',
      local: [story('A', { title: 'X' })],
      remote: [story('A', { title: 'Y', url: 'https://orf.at/other', timestamp: '2020-01-01T00:00:00.000Z' })],
      toAdd: [],
      toMarkViewed: [],
    },
    {
      name: 'adds stories that were deleted locally again',
      local: [],
      remote: [story('A')],
      toAdd: ['A'],
      toMarkViewed: [],
    },
    {
      name: 'changes nothing for identical lists',
      local: [story('A'), story('B', { isViewed: 1 })],
      remote: [story('A'), story('B', { isViewed: 1 })],
      toAdd: [],
      toMarkViewed: [],
    },
    {
      name: 'adds duplicate remote ids once',
      local: [],
      remote: [story('A'), story('A', { isViewed: 1 })],
      toAdd: ['A'],
      toMarkViewed: [],
    },
  ])('$name', ({ local, remote, toAdd, toMarkViewed }) => {
    const plan = planBookmarkMerge(local, remote);

    expect(plan.toAdd.map((entry) => entry.id)).toEqual(toAdd);
    expect(plan.toMarkViewed).toEqual(toMarkViewed);
  });

  it.each([
    [1, 1],
    [0, 0],
    [undefined, 0],
  ])('adds a story with remote isViewed %s as bookmarked with isViewed %s', (remoteViewed, isViewed) => {
    const { toAdd } = planBookmarkMerge([], [story('A', { isBookmarked: 0, isViewed: remoteViewed, title: 'Y' })]);

    expect(toAdd).toEqual([story('A', { isBookmarked: 1, isViewed, title: 'Y' })]);
  });

  it('keeps a duplicate remote id viewed if any copy is viewed', () => {
    const { toAdd } = planBookmarkMerge([], [story('A'), story('A', { isViewed: 1 })]);

    expect(toAdd[0].isViewed).toBe(1);
  });
});

describe('mergeBookmarks', () => {
  let db: BookmarksDb;

  beforeEach(() => {
    db = new BookmarksDb();
  });

  afterEach(async () => {
    await db.delete();
  });

  async function storedStories() {
    return db.stories.orderBy('id').toArray();
  }

  it('adds missing stories and marks viewed ones', async () => {
    await db.stories.bulkAdd([story('A', { title: 'X' }), story('B')]);

    const result = await mergeBookmarks(db, [
      story('A', { title: 'Y', isViewed: 1 }),
      story('B'),
      story('C', { isViewed: 1 }),
    ]);

    expect(result).toEqual({ added: 1, markedViewed: 1 });
    expect(await storedStories()).toEqual([
      story('A', { title: 'X', isViewed: 1 }),
      story('B'),
      story('C', { isViewed: 1 }),
    ]);
  });

  it('writes nothing for identical lists', async () => {
    const stories = [story('A'), story('B', { isViewed: 1 })];
    await db.stories.bulkAdd(stories);
    const creating = vi.fn();
    const updating = vi.fn();
    db.stories.hook('creating', creating);
    db.stories.hook('updating', updating);

    const result = await mergeBookmarks(db, stories);

    expect(result).toEqual({ added: 0, markedViewed: 0 });
    expect(creating).not.toHaveBeenCalled();
    expect(updating).not.toHaveBeenCalled();
  });

  it('runs as one transaction and leaves the table unchanged when a write fails', async () => {
    await db.stories.bulkAdd([story('A')]);
    const before = await storedStories();
    db.stories.hook('updating', () => {
      throw new Error('write failed');
    });

    await expect(mergeBookmarks(db, [story('A', { isViewed: 1 }), story('B'), story('C')])).rejects.toThrow();

    expect(await storedStories()).toEqual(before);
  });

  it('merges 2000 stories in a single transaction', async () => {
    await db.stories.add(story('0000'));
    const transaction = vi.spyOn(db, 'transaction');
    const remote = Array.from({ length: 2000 }, (_, index) => story(String(index).padStart(4, '0')));

    const result = await mergeBookmarks(db, remote);

    expect(result).toEqual({ added: 1999, markedViewed: 0 });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(await db.stories.count()).toBe(2000);
  });
});
