import { messageSurface } from "./usermedia.js";

const accents = {
  mention: [.11, 215], pdf: [.16, 24], word: [.136, 248],
  spreadsheet: [.134, 148], slides: [.134, 56], epub: [.16, 291],
};

function luminance(rgb) {
  const [r, g, b] = rgb.map(x => x <= 10 ? x / 3294.6 : ((x / 255 + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

// Preserve hue when an OKLCH accent falls outside the sRGB gamut.
function rgb(L, chroma, degrees) {
  const hue = degrees * Math.PI / 180;
  const linear = C => {
    const a = C * Math.cos(hue), b = C * Math.sin(hue);
    const l = (L + .3963377774 * a + .2158037573 * b) ** 3;
    const m = (L - .1055613458 * a - .0638541728 * b) ** 3;
    const s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621*l - 3.3077115913*m + .2309699292*s,
      -1.2684380046*l + 2.6097574011*m - .3413193965*s,
      -.0041960863*l - .7034186147*m + 1.707614701*s];
  };
  const fits = C => linear(C).every(x => x >= -.0001 && x <= 1.0001);
  let low = 0, high = chroma;
  if (!fits(chroma)) {
    while (high - low > .000001) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    chroma = low;
  }
  return linear(chroma).map(x => Math.round(255 * (x <= .0031308 ? 12.92*x : 1.055*x**(1/2.4) - .055)));
}

const cache = new Map();
export function chipInk(t, glyph, user) {
  const kind = glyph.slice(6);
  const accent = Object.hasOwn(accents, kind) ? kind : "mention";
  const key = [accent, user, t.background, t.surface, t.raised, t.foreground, t.message].join("/");
  if (cache.has(key)) return cache.get(key);
  const brightness = hex => /^#[\da-f]{6}/i.test(hex) ? luminance([1,3,5].map(i => parseInt(hex.slice(i,i+2),16))) : null;
  const surfaces = [t.background, t.surface, t.raised].map(brightness).filter(x => x != null);
  if (!surfaces.length) surfaces.push(0);
  const bubble = brightness(messageSurface(t));
  if (bubble != null && (bubble < .179) === (surfaces[0] < .179)) surfaces.push(bubble);
  else if (user && bubble != null) return { color: t.foreground, icon_color: t.foreground };
  const contrast = y => Math.min(...surfaces.map(x => (Math.max(x,y)+.05)/(Math.min(x,y)+.05)));
  const lighter = contrast(1) > contrast(0);
  const target = Math.min(5, contrast(lighter ? 1 : 0));
  const channels = l => rgb(l, ...accents[accent]);
  let from = .62, to = lighter ? 1 : 0;
  if (contrast(luminance(channels(from))) >= target) to = from;
  else for (let i = 0; i < 18; i++) {
    const mid = (from + to) / 2;
    if (contrast(luminance(channels(mid))) >= target) to = mid;
    else from = mid;
  }
  const ink = "#" + channels(to).map(x => x.toString(16).padStart(2,"0")).join("");
  const result = { color: accent === "pdf" ? t.foreground : ink, icon_color: ink };
  if (cache.size >= 64) cache.clear();
  cache.set(key, result);
  return result;
}
