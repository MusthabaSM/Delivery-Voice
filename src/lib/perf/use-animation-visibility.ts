'use client';

import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

function subscribeVisibility(callback: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  document.addEventListener('visibilitychange', callback);
  return () => document.removeEventListener('visibilitychange', callback);
}

function getDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return !document.hidden;
}

function getServerDocumentVisible(): boolean {
  return true;
}

/**
 * Shared subscription to the browser's Page Visibility API without registering
 * duplicate document listeners across animated components.
 */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    getDocumentVisible,
    getServerDocumentVisible
  );
}

/**
 * Tracks whether decorative animations inside `targetRef` should execute:
 * true only while the element is intersecting or within `rootMargin` (default 200px)
 * of the viewport AND the browser tab is visible.
 *
 * Components stay mounted so layout geometry and animation progress remain intact.
 */
export function useAnimationActive<T extends Element>(
  targetRef: RefObject<T | null>,
  rootMargin = '200px 0px'
): boolean {
  const [inRange, setInRange] = useState(true);
  const tabVisible = useDocumentVisible();

  useEffect(() => {
    const el = targetRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInRange(entry.isIntersecting);
      },
      { rootMargin, threshold: 0 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [targetRef, rootMargin]);

  return inRange && tabVisible;
}
