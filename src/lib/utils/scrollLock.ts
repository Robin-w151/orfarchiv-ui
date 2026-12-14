interface ScrollLock {
  count: number;
  oldOverflowValue: string;
}

const locks = new WeakMap<HTMLElement, ScrollLock>();

export function lockScroll(element: HTMLElement = document.documentElement): () => void {
  const lock = locks.get(element) ?? { count: 0, oldOverflowValue: element.style.overflow };
  if (lock.count === 0) {
    lock.oldOverflowValue = element.style.overflow;
    element.style.overflow = 'hidden';
  }
  lock.count++;
  locks.set(element, lock);

  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    lock.count--;
    if (lock.count === 0) {
      element.style.overflow = lock.oldOverflowValue;
    }
  };
}
