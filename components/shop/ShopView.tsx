'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useScrollLock } from '@/lib/scroll-lock';
import Link from 'next/link';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import {
  TIERS,
  formatINR,
  type Saree,
} from '@/lib/sarees';
import type { Tier, Weave } from '@/lib/sarees';
import {
  productsApi,
  storefrontInitApi,
  backendToSaree,
  type BackendOccasion,
  type BackendPriceBucket,
} from '@/lib/api';
import ProductCard from './ProductCard';
import FilterRail, {
  EMPTY_FILTERS,
  CATEGORY_FLAGS,
  type FilterState,
} from './FilterRail';
import WishlistPanel from './WishlistPanel';
import BagPanel from './BagPanel';
import SaleHero from './SaleHero';
import CategoryStory from './CategoryStory';
import CategoryTiles from './CategoryTiles';
import ExploreMore from './ExploreMore';
import SeoContent from './SeoContent';
import TrustBanner from './TrustBanner';
import ExpertTips from './ExpertTips';

type Sort = 'curated' | 'price-asc' | 'price-desc' | 'name';

const SORT_LABELS: Record<Sort, string> = {
  curated: 'Featured',
  'price-asc': 'Price: Low to High',
  'price-desc': 'Price: High to Low',
  name: 'Name: A to Z',
};

// Items per page. 24 divides cleanly into the 2 / 3 / 4-column grid
// breakpoints (12 / 8 / 6 rows respectively) so no page ends on a ragged
// half-row. Big enough to feel like a browse, small enough to keep the
// initial scroll height manageable on phones.
const PAGE_SIZE = 24;

// "Sale" is controlled from the admin panel — a saree appears here only if
// the admin ticked the "Sale" flag on it.
const isOnSale = (s: Saree) => Array.isArray(s.flags) && s.flags.includes('sale');

// Convert a stored category/weave value into something readable for the
// UI. Admins sometimes save slugs like "fancy-sarees" or "soft_silk" as
// the Category name; show them as "Fancy Sarees" / "Soft Silk" without
// changing the raw value we use for URL / filter matching.
function humanizeWeave(raw: string): string {
  const parts = raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  return parts.map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');
}
// Avoid "Fancy Sarees Sarees" when the weave name already includes "saree".
function weaveHeading(raw: string): string {
  const nice = humanizeWeave(raw);
  return /sarees?$/i.test(nice) ? nice : `${nice} Sarees`;
}

// Legacy ?bracket=<id> → min/max map. Only consulted when the URL
// has no explicit minPrice/maxPrice, so old bookmarks and
// admin-created tiles that still carry a bracket id keep filtering.
const LEGACY_BRACKETS: Record<string, { min: number; max: number }> = {
  'under-5k': { min: 0, max: 5000 },
  '5-15k': { min: 5000, max: 15000 },
  '15-30k': { min: 15000, max: 30000 },
  '30-60k': { min: 30000, max: 60000 },
  'above-60k': { min: 60000, max: 0 },
};

function parseFiltersFromSearch(params: URLSearchParams): FilterState {
  const tierCsv = params.get('tier');
  const weaveCsv = params.get('weave');
  const minPriceRaw = params.get('minPrice');
  const maxPriceRaw = params.get('maxPrice');
  const sale = params.get('sale') === '1';
  const occasionCsv = params.get('occasion');
  const flagCsv = params.get('flag');
  const q = (params.get('q') ?? '').trim();

  const tiers = tierCsv
    ? (tierCsv.split(',').filter((t) => t in TIERS) as Tier[])
    : [];
  const weaves = weaveCsv
    ? (weaveCsv.split(',') as Weave[])
    : [];
  const occasions = occasionCsv ? occasionCsv.split(',').filter(Boolean) : [];
  const validFlags = new Set(CATEGORY_FLAGS.map((f) => f.key));
  const flags = flagCsv ? flagCsv.split(',').filter((f) => validFlags.has(f)) : [];
  // 0 (or missing / invalid) means "unbounded on that side". Negative
  // values are coerced to 0 so a stray ?minPrice=-1 can't mask the
  // "no lower bound" semantics.
  let minPrice = Math.max(0, Number(minPriceRaw) || 0);
  let maxPrice = Math.max(0, Number(maxPriceRaw) || 0);
  if (minPrice === 0 && maxPrice === 0) {
    const legacy = params.get('bracket');
    if (legacy && LEGACY_BRACKETS[legacy]) {
      minPrice = LEGACY_BRACKETS[legacy].min;
      maxPrice = LEGACY_BRACKETS[legacy].max;
    }
  }

  return { tiers, weaves, minPrice, maxPrice, sale, occasions, flags, q };
}

function writeFiltersToSearch(
  params: URLSearchParams,
  filters: FilterState,
): URLSearchParams {
  const next = new URLSearchParams(params);
  if (filters.tiers.length) next.set('tier', filters.tiers.join(','));
  else next.delete('tier');
  if (filters.weaves.length) next.set('weave', filters.weaves.join(','));
  else next.delete('weave');
  if (filters.minPrice > 0) next.set('minPrice', String(filters.minPrice));
  else next.delete('minPrice');
  if (filters.maxPrice > 0) next.set('maxPrice', String(filters.maxPrice));
  else next.delete('maxPrice');
  if (filters.sale) next.set('sale', '1');
  else next.delete('sale');
  // Legacy params we no longer honor — drop them so old bookmarks
  // and stray links don't carry noise on the next URL write.
  next.delete('color');
  next.delete('bracket');
  if (filters.occasions.length) next.set('occasion', filters.occasions.join(','));
  else next.delete('occasion');
  if (filters.flags.length) next.set('flag', filters.flags.join(','));
  else next.delete('flag');
  if (filters.q) next.set('q', filters.q);
  else next.delete('q');
  return next;
}

type ShopViewProps = {
  initialCatalog?: Saree[];
  initialOccasions?: BackendOccasion[];
  initialPriceBuckets?: BackendPriceBucket[];
};

export default function ShopView({
  initialCatalog,
  initialOccasions,
  initialPriceBuckets,
}: ShopViewProps = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const mode = searchParams.get('wishlist') === '1'
    ? 'wishlist'
    : searchParams.get('bag') === '1'
    ? 'bag'
    : 'grid';

  const filters = useMemo(
    () => parseFiltersFromSearch(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  // Validate against SORT_LABELS so a stray `?sort=trending` (or anything
  // else not in the canonical set) falls back to the default instead of
  // leaving the trigger label blank.
  const rawSort = searchParams.get('sort');
  const sort: Sort =
    rawSort && rawSort in SORT_LABELS ? (rawSort as Sort) : 'curated';

  // Current page from the URL — 1-indexed. Non-numeric / <1 values collapse
  // to 1. Later effects re-clamp against `totalPages` so a filter change
  // that shrinks the result set can't orphan the user on an empty page.
  const requestedPage = Math.max(1, parseInt(searchParams.get('page') ?? '', 10) || 1);

  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  // Catalogue is 100% backend-driven — no static SAREES fallback. `null`
  // while the fetch is in flight; `[]` if the backend returns nothing or
  // errors, which renders the empty state. When the server component
  // supplies `initialCatalog`, state is seeded immediately and the useEffect
  // fetch below is skipped — first paint renders the full product grid.
  const [catalog, setCatalog] = useState<Saree[] | null>(initialCatalog ?? null);
  const [occasions, setOccasions] = useState<BackendOccasion[]>(initialOccasions ?? []);
  const [priceBuckets, setPriceBuckets] = useState<BackendPriceBucket[]>(initialPriceBuckets ?? []);
  useEffect(() => {
    if (initialCatalog) return;
    let cancelled = false;
    // Batch: products + storefront init (categories, occasions, price
    // buckets) in two parallel requests. Price buckets feed the Price
    // filter rail so admin changes flow through without a code change.
    Promise.all([productsApi.list(), storefrontInitApi.get().catch(() => ({ categories: [], occasions: [], banners: [], priceBuckets: [], coupons: [] }))])
      .then(([rows, init]) => {
        if (cancelled) return;
        const categoryMap: Record<string, string> = {};
        for (const c of init.categories) {
          if (c.id && c.name) categoryMap[c.id] = c.name;
        }
        setCatalog(rows.map((p) => backendToSaree(p, categoryMap)));
        setOccasions(init.occasions);
        setPriceBuckets(init.priceBuckets);
      })
      .catch(() => {
        if (!cancelled) setCatalog([]);
      });
    return () => {
      cancelled = true;
    };
  }, [initialCatalog]);

  // Lock body scroll (with Lenis cooperation — see lib/scroll-lock.ts) and
  // listen for Escape while the mobile filter drawer is open. The overlay
  // is tagged with `data-lenis-prevent` so Lenis doesn't drive the page
  // underneath while the user is scrolling the filter list.
  useScrollLock(filterDrawerOpen);
  useEffect(() => {
    if (!filterDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filterDrawerOpen]);

  const updateUrl = useCallback(
    (next: URLSearchParams) => {
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [pathname, router],
  );

  const onFilterChange = useCallback(
    (next: FilterState) => {
      const params = writeFiltersToSearch(
        new URLSearchParams(searchParams.toString()),
        next,
      );
      // Filter changes narrow or widen the result set; stay on page 1 so
      // the user doesn't land past the end of the new results.
      params.delete('page');
      updateUrl(params);
    },
    [searchParams, updateUrl],
  );

  const onClearFilters = useCallback(() => {
    onFilterChange(EMPTY_FILTERS);
  }, [onFilterChange]);

  const onSortChange = useCallback(
    (s: Sort) => {
      const params = new URLSearchParams(searchParams.toString());
      if (s === 'curated') params.delete('sort');
      else params.set('sort', s);
      // A re-sort shuffles the whole list; same reasoning as a filter change.
      params.delete('page');
      updateUrl(params);
    },
    [searchParams, updateUrl],
  );

  // Ref targeted by the page-change scroll. Living on the grid wrapper
  // (not the window) keeps the browser-nav scrollRestoration behaviour
  // intact for back/forward navigation — we only override on explicit
  // pager clicks.
  const gridTopRef = useRef<HTMLDivElement | null>(null);

  const goToPage = useCallback(
    (n: number) => {
      const params = new URLSearchParams(searchParams.toString());
      if (n <= 1) params.delete('page');
      else params.set('page', String(n));
      updateUrl(params);
      // Defer so the URL update + re-render settles before we scroll;
      // otherwise the scroll runs against the pre-paged DOM and lands
      // slightly off. `requestAnimationFrame` is enough — a full tick
      // would feel laggy on fast devices.
      requestAnimationFrame(() => {
        gridTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },
    [searchParams, updateUrl],
  );

  // ── Filter + sort the catalog ─────────────────────────────────────────
  const filtered = useMemo(() => {
    let items: Saree[] = (catalog ?? []).slice();

    if (filters.tiers.length) {
      items = items.filter((s) => filters.tiers.includes(s.tier));
    }
    if (filters.weaves.length) {
      items = items.filter((s) => filters.weaves.includes(s.weave));
    }
    if (filters.minPrice > 0 || filters.maxPrice > 0) {
      // Half-open range: >= min, < max — matches how the "Shop by
      // price" tiles are labelled ("Under ₹5,000" means price < 5000).
      items = items.filter((s) => {
        if (filters.minPrice > 0 && s.price < filters.minPrice) return false;
        if (filters.maxPrice > 0 && s.price >= filters.maxPrice) return false;
        return true;
      });
    }
    if (filters.sale) {
      items = items.filter(isOnSale);
    }
    if (filters.occasions.length) {
      // Product records may store either an occasion's id (what the
      // admin Products form saves — <option value={o.id}>) or its name
      // (older data or storefront-created links). URL params can also
      // arrive as either. Expand every filter value into both its id
      // and name via the backend occasion list so a click on ANY tile
      // matches products regardless of which form was stored.
      const wanted = new Set<string>();
      for (const val of filters.occasions) {
        const match = occasions.find((o) => o.id === val || o.name === val);
        if (match) {
          if (match.id) wanted.add(match.id);
          if (match.name) wanted.add(match.name);
        } else {
          wanted.add(val);
        }
      }
      items = items.filter((s) => s.occasion && wanted.has(s.occasion));
    }
    if (filters.flags.length) {
      items = items.filter((s) => Array.isArray(s.flags) && filters.flags.some((f) => s.flags!.includes(f)));
    }
    if (filters.q) {
      // Free-text search from the navbar. Match every space-separated
      // token against the saree's name, weave, occasion and tier so
      // multi-word queries ("red kanjivaram") narrow instead of OR-ing.
      const tokens = filters.q.toLowerCase().split(/\s+/).filter(Boolean);
      items = items.filter((s) => {
        const hay = `${s.name} ${s.weave ?? ''} ${s.occasion ?? ''} ${s.tier ?? ''}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }

    switch (sort) {
      case 'price-asc':
        items.sort((a, b) => a.price - b.price);
        break;
      case 'price-desc':
        items.sort((a, b) => b.price - a.price);
        break;
      case 'name':
        items.sort((a, b) => a.name.localeCompare(b.name));
        break;
      default:
        break;
    }

    // Push out-of-stock sarees to the end of the grid regardless of
    // the active sort — in-stock items stay first in their current
    // order, OOS items keep their relative order among themselves.
    // `stock === undefined` is treated as in-stock (static demo rows).
    const isOOS = (s: Saree) => typeof s.stock === 'number' && s.stock <= 0;
    const inStock: Saree[] = [];
    const outOfStock: Saree[] = [];
    for (const s of items) (isOOS(s) ? outOfStock : inStock).push(s);
    return inStock.concat(outOfStock);
  }, [filters, sort, catalog]);

  // ── Pagination ────────────────────────────────────────────────────────
  // `totalPages` is at least 1 so the "Page X of Y" label never shows
  // "Page 1 of 0" on an empty filter state. `page` clamps the URL value
  // against the live result count so a stale ?page=5 bookmark still
  // renders something sensible.
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const paged = useMemo(
    () => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [filtered, page],
  );
  // If the URL says ?page=5 but filters have shrunk the results to two
  // pages, rewrite the URL to the last real page so a reload or share
  // link doesn't dump the visitor into an empty view.
  useEffect(() => {
    if (requestedPage > totalPages) {
      const params = new URLSearchParams(searchParams.toString());
      if (totalPages <= 1) params.delete('page');
      else params.set('page', String(totalPages));
      updateUrl(params);
    }
  }, [requestedPage, totalPages, searchParams, updateUrl]);

  // ── Pre-computed counts for the filter rail ───────────────────────────
  const counts = useMemo(() => {
    const tierCounts: Record<Tier, number> = {
      bridal: 0,
      festive: 0,
      everyday: 0,
    };
    const weaveCounts: Record<string, number> = {};
    const occasionCounts: Record<string, number> = {};
    const flagCounts: Record<string, number> = {};
    let saleCount = 0;
    (catalog ?? []).forEach((s) => {
      if (s.tier in tierCounts) tierCounts[s.tier] += 1;
      if (s.weave) weaveCounts[s.weave] = (weaveCounts[s.weave] ?? 0) + 1;
      if (isOnSale(s)) saleCount += 1;
      if (s.occasion) occasionCounts[s.occasion] = (occasionCounts[s.occasion] ?? 0) + 1;
      if (Array.isArray(s.flags)) {
        s.flags.forEach((f) => { flagCounts[f] = (flagCounts[f] ?? 0) + 1; });
      }
    });
    return { tier: tierCounts, weave: weaveCounts, occasion: occasionCounts, flag: flagCounts, sale: saleCount };
  }, [catalog]);

  // ── Page heading derived from filter state ────────────────────────────
  const heading = useMemo(() => {
    if (mode === 'wishlist') return { title: 'Wishlist', sub: '' };
    if (mode === 'bag') return { title: 'Shopping Bag', sub: '' };
    if (filters.q) return { title: `Results for “${filters.q}”`, sub: '' };
    if (filters.sale) return { title: 'Sarees on Sale', sub: '' };
    if (filters.tiers.length === 1) {
      const t = TIERS[filters.tiers[0]];
      return { title: `${t.sub} Sarees`, sub: '' };
    }
    if (filters.weaves.length === 1) {
      return { title: weaveHeading(filters.weaves[0]), sub: '' };
    }
    return { title: 'All Sarees', sub: '' };
  }, [filters, mode]);

  // SaleHero only on the default browse view — promoting the sale on top
  // of an already-filtered view (e.g. ?sale=1 or ?weave=Banarasi) is noise.
  const hasPriceFilter = filters.minPrice > 0 || filters.maxPrice > 0;
  const isDefaultBrowse =
    mode === 'grid' &&
    !filters.tiers.length &&
    !filters.weaves.length &&
    !hasPriceFilter &&
    !filters.sale &&
    !filters.occasions.length &&
    !filters.flags.length &&
    !filters.q;

  // Filter-active flag — true when at least one filter chip is on. Drives
  // the "Filtered by:" chip row inside the header.
  const hasActiveFilters =
    filters.tiers.length > 0 ||
    filters.weaves.length > 0 ||
    hasPriceFilter ||
    filters.sale ||
    filters.occasions.length > 0 ||
    filters.flags.length > 0 ||
    !!filters.q;

  // Chip label for the active price range. "Under ₹X" when only max is
  // set, "₹X and above" when only min, otherwise "₹X – ₹Y".
  const priceChipLabel = (() => {
    if (!hasPriceFilter) return '';
    const { minPrice, maxPrice } = filters;
    if (minPrice > 0 && maxPrice > 0) return `${formatINR(minPrice)} – ${formatINR(maxPrice)}`;
    if (maxPrice > 0) return `Under ${formatINR(maxPrice)}`;
    return `${formatINR(minPrice)} and above`;
  })();

  // ──────────────────────────────────────────────────────────────────────
  if (mode === 'wishlist') return <WishlistPanel heading={heading} />;
  if (mode === 'bag') return <BagPanel heading={heading} />;

  return (
    <div className="bg-white min-h-screen text-gray-900">
      {isDefaultBrowse && <SaleHero />}
      {isDefaultBrowse && <CategoryTiles />}

      {/* Category story — only when viewing a single weave and no other
          filters are layered on. Keeps the heritage copy from showing up
          on "Sale" or multi-weave views where it would read as noise. */}
      {filters.weaves.length === 1 &&
        !filters.tiers.length &&
        !hasPriceFilter &&
        !filters.sale && (
          <CategoryStory weave={filters.weaves[0]} />
        )}

      {/* Page header */}
      <header className="border-b border-gray-200 bg-white">
        <div className="max-w-[1720px] mx-auto px-4 lg:px-8 py-4 lg:py-5">
          <nav aria-label="Breadcrumb" className="text-xs text-gray-500 mb-2">
            <Link href="/home" className="hover:text-gray-900">Home</Link>
            <span className="mx-1.5">/</span>
            <span className="text-gray-900">{heading.title}</span>
          </nav>
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <h1 className="text-xl md:text-2xl font-bold text-gray-900 leading-tight">
              {heading.title}
              <span className="ml-2 text-sm text-gray-500 font-normal tabular-nums">
                ({filtered.length} {filtered.length === 1 ? 'item' : 'items'})
              </span>
            </h1>
          </div>

          {hasActiveFilters ? (
            <div className="mt-3 flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-bold text-gray-500 uppercase tracking-wide mr-1">
                Filtered by:
              </span>
              {filters.q && (
                <FilterChip
                  label={`Search: “${filters.q}”`}
                  onRemove={() => onFilterChange({ ...filters, q: '' })}
                />
              )}
              {filters.tiers.map((t) => (
                <FilterChip
                  key={`tier-${t}`}
                  label={TIERS[t].sub}
                  onRemove={() => onFilterChange({ ...filters, tiers: filters.tiers.filter((x) => x !== t) })}
                />
              ))}
              {filters.weaves.map((w) => (
                <FilterChip
                  key={`weave-${w}`}
                  label={humanizeWeave(w)}
                  onRemove={() => onFilterChange({ ...filters, weaves: filters.weaves.filter((x) => x !== w) })}
                />
              ))}
              {hasPriceFilter && (
                <FilterChip
                  label={priceChipLabel}
                  onRemove={() => onFilterChange({ ...filters, minPrice: 0, maxPrice: 0 })}
                />
              )}
              {filters.sale && (
                <FilterChip
                  label="On sale"
                  onRemove={() => onFilterChange({ ...filters, sale: false })}
                />
              )}
              {filters.occasions.map((oid) => {
                const label = occasions.find((o) => o.id === oid)?.name ?? oid;
                return (
                  <FilterChip
                    key={`occasion-${oid}`}
                    label={label}
                    onRemove={() => onFilterChange({ ...filters, occasions: filters.occasions.filter((x) => x !== oid) })}
                  />
                );
              })}
              {filters.flags.map((fid) => {
                const label = CATEGORY_FLAGS.find((x) => x.key === fid)?.label ?? fid;
                return (
                  <FilterChip
                    key={`flag-${fid}`}
                    label={label}
                    onRemove={() => onFilterChange({ ...filters, flags: filters.flags.filter((x) => x !== fid) })}
                  />
                );
              })}
              <button
                type="button"
                onClick={onClearFilters}
                className="text-xs font-bold text-[#75001F] hover:underline ml-1 uppercase"
              >
                Clear All
              </button>
            </div>
          ) : null}
        </div>
      </header>

      {/* Sort + filter bar */}
      <div className="border-b border-gray-200 sticky top-0 z-20 bg-white/95 backdrop-blur-sm">
        <div className="max-w-[1720px] mx-auto px-4 lg:px-8 py-2.5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setFilterDrawerOpen(true)}
            className="lg:hidden flex items-center gap-1.5 border border-gray-300 px-3 py-1.5 text-sm font-bold text-gray-900 hover:border-gray-900"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M3 6h18M6 12h12M10 18h4" strokeLinecap="round" />
            </svg>
            FILTERS
          </button>
          <div className="hidden lg:block text-sm text-gray-600">
            <strong className="text-gray-900 font-bold">{filtered.length}</strong> {filtered.length === 1 ? 'item' : 'items'}
          </div>

          <div className="flex items-center gap-2 text-sm ml-auto">
            <span className="text-gray-600 hidden sm:inline font-medium">Sort by:</span>
            <SortSelect value={sort} onChange={onSortChange} />
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="max-w-[1720px] mx-auto px-4 lg:px-8 py-5 lg:py-6">
        <div className="flex gap-6 lg:gap-8 items-start">
          {/* Filter rail — `top-[180px]` parks it just below the fixed
              site nav (~176px tall on lg) so it's actually visible when
              stuck, not hidden behind the nav. `overflow-x-hidden`
              suppresses the horizontal scrollbar that the CSS spec
              auto-promotes whenever `overflow-y` is `auto`, which was
              clipping the filter counts on the right. */}
          <div className="hidden lg:block w-[260px] shrink-0 sticky top-[180px] max-h-[calc(100vh-200px)] overflow-y-auto overflow-x-hidden pr-1">
            <FilterRail
              filters={filters}
              counts={counts}
              occasions={occasions}
              priceBuckets={priceBuckets}
              onChange={onFilterChange}
              onClear={onClearFilters}
            />
          </div>

          {/* scroll-mt offsets the sticky "Sort + filter bar" (~52px tall)
              so the page-change scroll lands at the first product card
              instead of under the bar. */}
          <div className="flex-1 min-w-0 scroll-mt-20" ref={gridTopRef}>
            {filtered.length === 0 ? (
              (() => {
                // "Coming Soon" panel fires only when the user is looking at
                // a single weave with nothing else applied — i.e. they picked
                // a category from the nav / rail and it has no products yet.
                // Any other empty state (weave + price + occasion, etc.) is
                // more likely an over-filtered view, so we keep the generic
                // "adjust filters" copy for those cases.
                const isSoloWeave =
                  filters.weaves.length === 1 &&
                  filters.tiers.length === 0 &&
                  filters.occasions.length === 0 &&
                  filters.flags.length === 0 &&
                  !hasPriceFilter &&
                  !filters.sale &&
                  !filters.q;
                if (isSoloWeave) {
                  const weaveName = filters.weaves[0];
                  return (
                    <div className="text-center py-16 max-w-md mx-auto">
                      <div className="eyebrow text-[0.65rem] tracking-[0.4em] text-maroon/75 mb-3 font-semibold uppercase">
                        {weaveName} · Unwrapping soon
                      </div>
                      <h2 className="font-display text-2xl md:text-3xl font-semibold text-ink mb-3">
                        Almost ready to drape.
                      </h2>
                      <p className="text-sm text-ink/65 leading-relaxed mb-6">
                        Our {weaveName} collection is still on the loom. Check
                        back soon — or unfold the rest of the atelier in the
                        meantime.
                      </p>
                      <button
                        type="button"
                        onClick={onClearFilters}
                        className="inline-block bg-gray-900 text-white px-6 py-2.5 text-sm font-bold uppercase tracking-wide hover:bg-[#75001F] transition-colors"
                      >
                        Explore all sarees
                      </button>
                    </div>
                  );
                }
                return (
                  <div className="text-center py-16 max-w-md mx-auto">
                    <h2 className="text-lg font-bold text-gray-900 mb-2">No results found</h2>
                    <p className="text-sm text-gray-600 mb-5">
                      Try adjusting your filters to see more sarees.
                    </p>
                    <button
                      type="button"
                      onClick={onClearFilters}
                      className="inline-block bg-gray-900 text-white px-6 py-2.5 text-sm font-bold uppercase tracking-wide hover:bg-[#75001F] transition-colors"
                    >
                      Clear All Filters
                    </button>
                  </div>
                );
              })()
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-x-3 gap-y-6 lg:gap-x-4 lg:gap-y-7">
                  {paged.map((saree, i) => (
                    <Fragment key={saree.id}>
                      <ProductCard saree={saree} priority={i < 4} />
                      {/* TrustBanner was previously a one-time reassurance
                          woven into the first viewport of cards. Keep that
                          behaviour on the first page only — repeating it on
                          every paged view would read as noise. */}
                      {page === 1 && i === 7 && filtered.length > 8 && <TrustBanner />}
                    </Fragment>
                  ))}
                </div>
                <PageNav page={page} totalPages={totalPages} onChange={goToPage} />
              </>
            )}
          </div>
        </div>
      </div>

      {/* On a filtered view the category tiles render here, BELOW the grid,
          so the visitor sees their actual results first. */}
      {!isDefaultBrowse && <CategoryTiles />}

      {/* Bottom sections — shown on every URL for cross-nav and SEO. */}
      <ExploreMore />
      <ExpertTips />
      <SeoContent />

      {/* Filter drawer — mobile */}
      {filterDrawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex" data-lenis-prevent>
          <button
            type="button"
            aria-label="Close filters"
            className="flex-1 bg-black/40 backdrop-blur-sm"
            onClick={() => setFilterDrawerOpen(false)}
          />
          <div className="w-[320px] max-w-[85vw] bg-white h-full overflow-y-auto px-4 py-4">
            <div className="flex items-center justify-between mb-3">
              <div className="text-base font-bold text-gray-900 uppercase tracking-wide">Filters</div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setFilterDrawerOpen(false)}
                className="w-8 h-8 flex items-center justify-center text-gray-500 hover:text-gray-900"
              >
                ✕
              </button>
            </div>
            <FilterRail
              filters={filters}
              counts={counts}
              occasions={occasions}
              priceBuckets={priceBuckets}
              onChange={onFilterChange}
              onClear={onClearFilters}
            />
            <button
              type="button"
              onClick={() => setFilterDrawerOpen(false)}
              className="mt-4 w-full bg-gray-900 text-white py-3 text-sm font-bold uppercase tracking-wide hover:bg-[#75001F] transition-colors"
            >
              Show {filtered.length} {filtered.length === 1 ? 'item' : 'items'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shop grid pager. Hidden when everything fits on one page; otherwise
 * renders Prev / windowed numbers (with ellipsis gaps) / Next. The "…"
 * gaps appear only when there's actually a jump in the number sequence
 * so a 4-page site shows "1 2 3 4" rather than "1 … 2 3 4".
 */
function PageNav({
  page,
  totalPages,
  onChange,
}: {
  page: number;
  totalPages: number;
  onChange: (n: number) => void;
}) {
  if (totalPages <= 1) return null;

  // Window of page numbers to render: first, last, current, and current±1.
  // A set drops duplicates near the edges (e.g. page=2 would otherwise
  // repeat "1").
  const windowed: number[] = [...new Set([1, totalPages, page, page - 1, page + 1])]
    .filter((n) => n >= 1 && n <= totalPages)
    .sort((a, b) => a - b);

  return (
    <nav
      aria-label="Shop pagination"
      className="mt-8 lg:mt-10 flex items-center justify-center gap-2 flex-wrap text-sm"
    >
      <button
        type="button"
        onClick={() => onChange(page - 1)}
        disabled={page === 1}
        className="px-3 py-1.5 border border-gray-300 font-semibold text-gray-900 hover:border-gray-900 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-gray-300"
      >
        ‹ Prev
      </button>
      {windowed.map((n, i) => {
        const gap = i > 0 && n - windowed[i - 1] > 1;
        return (
          <Fragment key={n}>
            {gap && <span aria-hidden className="px-1 text-gray-500">…</span>}
            <button
              type="button"
              onClick={() => onChange(n)}
              aria-current={n === page ? 'page' : undefined}
              className={
                n === page
                  ? 'min-w-[2.25rem] px-3 py-1.5 bg-gray-900 text-white font-bold'
                  : 'min-w-[2.25rem] px-3 py-1.5 border border-gray-300 font-semibold text-gray-900 hover:border-gray-900'
              }
            >
              {n}
            </button>
          </Fragment>
        );
      })}
      <button
        type="button"
        onClick={() => onChange(page + 1)}
        disabled={page === totalPages}
        className="px-3 py-1.5 border border-gray-300 font-semibold text-gray-900 hover:border-gray-900 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:border-gray-300"
      >
        Next ›
      </button>
    </nav>
  );
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 bg-gray-100 border border-gray-300 px-2 py-1 text-xs font-medium text-gray-900">
      {label}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove filter ${label}`}
        className="text-gray-500 hover:text-[#75001F] text-base leading-none ml-0.5"
      >
        ×
      </button>
    </span>
  );
}

/**
 * Custom sort dropdown — replaces a native <select>. Native <option>
 * elements ignore Tailwind text-sm on mobile (Safari/Chrome render the
 * picker with the system font size, which made the options balloon to
 * ~24px on phones while the rest of the page stayed at 13px). Rendering
 * the panel as plain HTML keeps the option font-size consistent across
 * breakpoints. The trigger button mirrors the previous <select>'s
 * styling so desktop is visually unchanged.
 */
function SortSelect({
  value,
  onChange,
}: {
  value: Sort;
  onChange: (s: Sort) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex items-center justify-between gap-2 bg-white border border-gray-300 pl-3 pr-3 py-1.5 text-sm font-semibold text-gray-900 hover:border-gray-900 cursor-pointer focus:outline-none focus:border-gray-900 min-w-[140px]"
      >
        <span className="truncate">{SORT_LABELS[value]}</span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className={`text-gray-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden
        >
          <path d="M3 4.5 6 8l3-3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul
          role="listbox"
          className="absolute right-0 top-full mt-1 min-w-[180px] bg-white border border-gray-200 shadow-lg z-30 py-1"
        >
          {(Object.keys(SORT_LABELS) as Sort[]).map((s) => {
            const selected = s === value;
            return (
              <li key={s}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onChange(s);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3 py-2 text-sm transition-colors ${
                    selected
                      ? 'bg-gray-100 font-semibold text-gray-900'
                      : 'text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {SORT_LABELS[s]}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
