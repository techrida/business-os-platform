'use client';

import { useEffect, type RefObject } from 'react';

/** Update on scrolling and resizing, including changes to the width of individual controls. */
export function useScrollEdge(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const update = () => {
      node.toggleAttribute(
        'data-overflow-end',
        node.scrollWidth - node.clientWidth - node.scrollLeft > 1,
      );
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    const observeChildren = () => {
      observer?.disconnect();
      observer?.observe(node);
      for (const child of node.children) observer?.observe(child);
      update();
    };
    const mutations = new MutationObserver(observeChildren);
    mutations.observe(node, { childList: true, subtree: true, characterData: true });
    observeChildren();
    node.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      mutations.disconnect();
      node.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  });
}
