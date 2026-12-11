'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

export default function ProductScrollRestoration() {
  const pathname = usePathname();

  useEffect(() => {
    const key =
      `product-scroll:${pathname}${window.location.search}`;

    const saved = sessionStorage.getItem(key);

    if (!saved) return;

    const { scrollY, productId } = JSON.parse(saved);

    let observer: MutationObserver;
    let frame = 0;

    const restore = () => {
      const product = document.querySelector(
        `[data-product-id="${CSS.escape(productId)}"]`
      );

      if (!product) return;

      cancelAnimationFrame(frame);

      frame = requestAnimationFrame(() => {
        window.scrollTo({
          top: scrollY,
          behavior: 'instant',
        });

        sessionStorage.removeItem(key);
        observer?.disconnect();
      });
    };

    observer = new MutationObserver(restore);

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    restore();

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [pathname]);

  return null;
}