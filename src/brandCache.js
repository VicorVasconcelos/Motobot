// Last known tenant identity (name, segment, logo, colours), cached per tenant
// base path so the very first paint — the inline splash in index.html and the
// React LoadingScreen before /session answers — already shows the company's
// own brand instead of a generic "MotoBot / Carregando". The inline script in
// index.html reads the same key; keep the two in sync.
export const brandCacheKey = base => 'motobot:brand:' + (base || 'root');

const HEX = /^#[0-9a-f]{6}$/i;
const safeLogoSrc = src => typeof src === 'string' && (src.startsWith('/') || /^https:\/\//.test(src)) ? src : '';

// Accepts a session tenant ({name, profile, brand}), panel settings
// ({name, profile, brand}) or an already-normalised cache entry.
export function normalizeBrand(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) return null;
  const segment = raw.segment || raw.profile?.segment || '';
  const logoRaw = raw.logo || raw.brand?.logo || null;
  const src = safeLogoSrc(typeof logoRaw === 'string' ? logoRaw : logoRaw?.src);
  const colorsRaw = raw.colors || raw.brand?.colors || {};
  const colors = {};
  for (const key of ['primary', 'accent', 'focus']) {
    if (HEX.test(colorsRaw?.[key] || '')) colors[key] = colorsRaw[key].toUpperCase();
  }
  return {
    name,
    segment: typeof segment === 'string' ? segment : '',
    logo: src ? {src, alt: typeof logoRaw?.alt === 'string' ? logoRaw.alt.slice(0, 160) : '', width: logoRaw?.width || null, height: logoRaw?.height || null} : null,
    colors
  };
}

export function readBrandCache(storage, base) {
  try {
    const raw = storage?.getItem(brandCacheKey(base));
    return raw ? normalizeBrand(JSON.parse(raw)) : null;
  } catch { return null; }
}

export function saveBrandCache(storage, base, raw) {
  const brand = normalizeBrand(raw);
  if (!brand) return null;
  try { storage?.setItem(brandCacheKey(base), JSON.stringify(brand)); } catch { /* private mode: the splash just stays generic */ }
  return brand;
}

// Provisional display name from the tenant slug (/w/drogaria-nacional ->
// "Drogaria Nacional"), used only until the real name is known.
export function slugDisplayName(pathname) {
  const slug = /^\/w\/([a-z][a-z0-9-]{2,39})(?:\/|$)/.exec(pathname || '')?.[1];
  if (!slug) return '';
  return slug.split('-').filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
}

const preloaded = new Set();
export function preloadLogo(src) {
  if (!src || typeof document === 'undefined' || preloaded.has(src)) return;
  preloaded.add(src);
  const link = document.createElement('link');
  link.rel = 'preload'; link.as = 'image'; link.href = src;
  document.head.append(link);
  const img = new Image();
  img.src = src;
}

// Persist + reflect a known tenant brand: cache for the next first paint,
// tab title, favicon, theme colour and a logo preload so navigating between
// screens never flashes an empty logo slot.
export function applyBrand(raw, {base = '', title} = {}) {
  const brand = saveBrandCache(typeof localStorage === 'undefined' ? null : localStorage, base, raw) || normalizeBrand(raw);
  if (!brand || typeof document === 'undefined') return brand;
  if (title) document.title = title;
  if (brand.logo?.src) {
    preloadLogo(brand.logo.src);
    const icon = document.querySelector('link[rel="icon"]');
    if (icon && icon.getAttribute('href') !== brand.logo.src) icon.href = brand.logo.src;
  }
  if (brand.colors.primary) {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', brand.colors.primary);
  }
  return brand;
}
