import { browser } from '$app/env';
import type { Bookmarks } from '#lib/models/bookmarks.ts';
import type { Story } from '#lib/models/story.ts';
import { liveQuery } from 'dexie';
import { writable, type Readable } from 'svelte/store';
import BookmarksDb from './persistence/bookmarksDb';

export interface BookmarkMergePlan {
  readonly toAdd: Array<Story>;
  readonly toMarkViewed: Array<string>;
}

export interface BookmarkMergeResult {
  readonly added: number;
  readonly markedViewed: number;
}

export interface BookmarksStore extends Readable<Bookmarks>, Partial<Bookmarks> {
  add: (story: Story) => void;
  remove: (story: Story) => void;
  removeAll: () => void;
  removeAllViewed: () => void;
  setIsViewed: (story: Story) => void;
  setIsNotViewed: (story: Story) => void;
  mergeFromRemote: (stories: ReadonlyArray<Story>) => Promise<BookmarkMergeResult>;
  setTextFilter: (textFilter: string) => void;
  resetAllFilters: () => void;
}

export function planBookmarkMerge(local: ReadonlyArray<Story>, remote: ReadonlyArray<Story>): BookmarkMergePlan {
  const localById = new Map(local.map((story) => [story.id, story]));
  const toAdd = new Map<string, Story>();
  const toMarkViewed = new Set<string>();

  for (const story of remote) {
    const existing = localById.get(story.id);
    if (!existing) {
      const planned = toAdd.get(story.id);
      if (!planned) {
        toAdd.set(story.id, { ...story, isBookmarked: 1, isViewed: story.isViewed === 1 ? 1 : 0 });
      } else if (story.isViewed === 1) {
        toAdd.set(story.id, { ...planned, isViewed: 1 });
      }
    } else if (story.isViewed === 1 && existing.isViewed !== 1) {
      toMarkViewed.add(story.id);
    }
  }

  return { toAdd: [...toAdd.values()], toMarkViewed: [...toMarkViewed] };
}

export function mergeBookmarks(db: BookmarksDb, remote: ReadonlyArray<Story>) {
  return db.transaction('rw', db.stories, async (): Promise<BookmarkMergeResult> => {
    const { toAdd, toMarkViewed } = planBookmarkMerge(await db.stories.toArray(), remote);
    if (toAdd.length > 0) {
      await db.stories.bulkAdd(toAdd);
    }
    if (toMarkViewed.length > 0) {
      await db.stories.where('id').anyOf(toMarkViewed).modify({ isViewed: 1 });
    }
    return { added: toAdd.length, markedViewed: toMarkViewed.length };
  });
}

let db: BookmarksDb | null = null;
const initialState = { stories: [], filteredStories: [], textFilter: '', isLoading: true };
const store = writable<Bookmarks>(initialState);
const { subscribe, update } = store;

if (browser) {
  db = new BookmarksDb();
  liveQuery(() => (db ? db.stories.toCollection().reverse().sortBy('timestamp') : [])).subscribe((stories) => {
    update((bookmarks) => {
      return {
        ...bookmarks,
        stories,
        filteredStories: filterStories(bookmarks.textFilter, stories),
        isLoading: false,
      };
    });
  });
}

function add(story: Story): void {
  const newStory = { ...story, isBookmarked: 1 };
  db?.stories.add(newStory, story.id);
}

function remove(story: Story): void {
  db?.stories.delete(story.id);
}

function removeAll(): void {
  db?.stories.toCollection().delete();
}

function removeAllViewed(): void {
  db?.stories.where('isViewed').equals(1).delete();
}

function setIsViewed(story: Story): void {
  db?.stories.where('id').equals(story.id).modify({ isViewed: 1 });
}

function setIsNotViewed(story: Story): void {
  db?.stories.where('id').equals(story.id).modify({ isViewed: 0 });
}

function mergeFromRemote(stories: ReadonlyArray<Story>): Promise<BookmarkMergeResult> {
  return db ? mergeBookmarks(db, stories) : Promise.resolve({ added: 0, markedViewed: 0 });
}

function setTextFilter(textFilter: string): void {
  update((bookmarks) => ({ ...bookmarks, textFilter, filteredStories: filterStories(textFilter, bookmarks.stories) }));
}

function filterStories(textFilter: string, stories: Array<Story>): Array<Story> {
  if (!textFilter) {
    return stories;
  }

  const textFilters = textFilter
    ?.split(/\s+/)
    .filter((text) => !!text)
    .map((text) => new RegExp(`${text}`, 'i'));

  const filterStoryWithTextFilters = filterStory.bind(null, textFilters);
  return stories.filter(filterStoryWithTextFilters);
}

function filterStory(textFilters: Array<RegExp>, story: Story): boolean {
  return textFilters.every((textFilter) => {
    const { title, category, source } = story;
    return (!!title && textFilter.test(title)) || (!!category && textFilter.test(category)) || textFilter.test(source);
  });
}

function resetAllFilters(): void {
  update((bookmarks) => ({ ...bookmarks, textFilter: '', filteredStories: bookmarks.stories }));
}

export default {
  subscribe,
  add,
  remove,
  removeAll,
  removeAllViewed,
  setIsViewed,
  setIsNotViewed,
  mergeFromRemote,
  setTextFilter,
  resetAllFilters,
} as BookmarksStore;
