import { describe, expect, test } from 'vitest';
import { lockScroll } from './scrollLock';

function createElement(overflow = ''): HTMLElement {
  return { style: { overflow } } as HTMLElement;
}

describe('lockScroll', () => {
  test('hides the overflow and restores the old value', () => {
    const element = createElement('auto');

    const unlock = lockScroll(element);
    expect(element.style.overflow).toBe('hidden');

    unlock();
    expect(element.style.overflow).toBe('auto');
  });

  test('keeps the lock until every overlapping lock is released', () => {
    const element = createElement();

    const unlockFirst = lockScroll(element);
    const unlockSecond = lockScroll(element);
    unlockFirst();
    expect(element.style.overflow).toBe('hidden');

    unlockSecond();
    expect(element.style.overflow).toBe('');
  });

  test('ignores repeated unlocks', () => {
    const element = createElement();

    const unlockFirst = lockScroll(element);
    const unlockSecond = lockScroll(element);
    unlockFirst();
    unlockFirst();
    expect(element.style.overflow).toBe('hidden');

    unlockSecond();
    expect(element.style.overflow).toBe('');
  });

  test('locks again after all locks were released', () => {
    const element = createElement('scroll');

    lockScroll(element)();
    const unlock = lockScroll(element);
    expect(element.style.overflow).toBe('hidden');

    unlock();
    expect(element.style.overflow).toBe('scroll');
  });
});
