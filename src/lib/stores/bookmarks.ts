import { browser } from '$app/env';
import type { Bookmarks } from '#lib/models/bookmarks.ts';
import type { Story } from '#lib/models/story.ts';
import { mergeBookmarks, type BookmarkMergeResult } from '#lib/services/sync/bookmarks/bookmarkSync.ts';
import { liveQuery } from 'dexie';
import { writable, type Readable } from 'svelte/store';
import BookmarksDb from './persistence/bookmarksDb';

export interface BookmarksStore extends Readable<Bookmarks>, Partial<Bookmarks> {
  add: (story: Story) => void;
  remove: (story: Story) => void;
  removeAll: () => void;
  removeAllViewed: () => void;
  setIsViewed: (story: Story) => void;
  setIsNotViewed: (story: Story) => void;
  getAll: () => Promise<Array<Story>>;
  mergeFromRemote: (stories: ReadonlyArray<Story>) => Promise<BookmarkMergeResult>;
  setTextFilter: (textFilter: string) => void;
  resetAllFilters: () => void;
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

async function getAll(): Promise<Array<Story>> {
  return db ? db.stories.toArray() : [];
}

async function mergeFromRemote(stories: ReadonlyArray<Story>): Promise<BookmarkMergeResult> {
  return db ? mergeBookmarks(db, stories) : { added: 0, markedViewed: 0 };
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
  getAll,
  mergeFromRemote,
  setTextFilter,
  resetAllFilters,
} as BookmarksStore;
