#!/usr/bin/env node
/**
 * Deal Radar – automatischer Angebots-Import
 *
 * Holt Produktdaten ausschließlich aus offiziell lizenzierten Quellen:
 *   1. Awin-Produktfeeds (CSV, optional gzip) der Partnerprogramme, bei denen
 *      Deal Radar freigeschaltet ist (z. B. Lidl Online-Shop).
 *   2. Open Food Facts als Bild-Ergänzung für Produkte mit EAN, aber ohne
 *      Feed-Bild (Lizenz CC BY-SA, Quellenangabe wird mitgespeichert).
 *
 * Ergebnis: data/offers.json, das index.html beim Laden einliest.
 *
 * Umgebungsvariablen:
 *   AWIN_FEED_URLS   Eine oder mehrere Awin-Feed-Download-URLs (Komma oder
 *                    Zeilenumbruch getrennt). Enthält den Awin-API-Key, daher
 *                    nur als GitHub-Secret hinterlegen.
 *   MAX_PER_MERCHANT Höchstzahl Angebote je Händler (Standard 40)
 *   MIN_DISCOUNT     Mindestrabatt in Prozent (Standard 10)
 *   VALID_DAYS       Wie lange ein Import als aktuell gilt (Standard 7)
 *   OUTPUT           Zielpfad (Standard data/offers.json)
 *   OFF_LOOKUPS      Max. Open-Food-Facts-Abfragen je Lauf (Standard 60, 0 = aus)
 *
 * Keine Fremd-Abhängigkeiten, läuft mit Node >= 18.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';

const USER_AGENT = 'DealRadarBot/1.0 (+https://www.deal-radar.space)';

// ── Händler-Zuordnung ────────────────────────────────────────────────────────
// Bekannte Händler bekommen die Ketten-ID, die index.html bereits kennt.
const MERCHANT_MAP = [
  [/aldi\s*s(ü|ue|u)d/i, 'aldi-sued'],
  [/aldi\s*nord/i, 'aldi-nord'],
  [/lidl/i, 'lidl'],
  [/kaufland/i, 'kaufland'],
  [/netto/i, 'netto'],
  [/penny/i, 'penny'],
  [/rewe/i, 'rewe'],
  [/edeka/i, 'edeka'],
  [/tegut/i, 'tegut'],
  [/globus/i, 'globus'],
  [/alnatura/i, 'alnatura'],
  [/denn'?s/i, 'denns'],
];

export function merchantToChain(name) {
  const n = String(name || '').trim();
  for (const [re, id] of MERCHANT_MAP) if (re.test(n)) return id;
  const slug = n.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'shop';
}

// ── Kategorien ───────────────────────────────────────────────────────────────
const CAT_RULES = [
  ['obst', /apfel|äpfel|banane|beere|orange|traube|birne|kiwi|mango|obst|zitrone/i],
  ['gemuese', /gemüse|gemuese|tomate|gurke|paprika|salat|kartoffel|zwiebel|möhre|karotte|zucchini|brokkoli/i],
  ['milch', /milch|butter|käse|kaese|joghurt|quark|sahne|frischkäse/i],
  ['fleisch', /fleisch|wurst|schinken|hähnchen|haehnchen|steak|hack|salami|pute/i],
  ['fisch', /fisch|lachs|thunfisch|forelle|garnele/i],
  ['getraenke', /wasser|cola|bier|wein|saft|drink|kaffee|tee|espresso|limo|sekt/i],
  ['sues', /schoko|bonbon|gummi|kuchen|keks|chips|snack|riegel|praline/i],
  ['haushalt', /wasch|spül|spuel|reiniger|putz|toilettenpapier|küche|kueche|haushalt/i],
];
const CAT_EMOJI = {
  obst: '🍎', gemuese: '🥦', milch: '🥛', fleisch: '🥩', fisch: '🐟',
  getraenke: '🥤', sues: '🍫', haushalt: '🧽', sonstiges: '🛒',
};

export function inferCategory(...texts) {
  const t = texts.filter(Boolean).join(' ');
  for (const [cat, re] of CAT_RULES) if (re.test(t)) return cat;
  return 'sonstiges';
}

// ── CSV ──────────────────────────────────────────────────────────────────────
export function parseCsv(text) {
  // RFC-4180-Parser: Anführungszeichen, doppelte Quotes, Zeilenumbrüche in Feldern.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.slice(0, text.indexOf('\n') >>> 0);
  const delim = [',', ';', '|', '\t']
    .map(d => [d, firstLine.split(d).length])
    .sort((a, b) => b[1] - a[1])[0][0];

  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }

  const [header, ...body] = rows;
  if (!header) return [];
  const keys = header.map(h => h.trim().toLowerCase());
  return body.map(r => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

// ── Feed-Zeile → Angebot ─────────────────────────────────────────────────────
function pick(row, ...keys) {
  for (const k of keys) if (row[k]) return row[k];
  return '';
}

export function toPrice(v) {
  if (!v) return NaN;
  let s = String(v).replace(/[^\d.,-]/g, '');
  if (s.includes(',') && s.includes('.')) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else s = s.replace(',', '.');
  return Number.parseFloat(s);
}

function isoDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function httpsOnly(url) {
  return /^https:\/\//i.test(url || '') ? url : null;
}

export function rowToOffer(row, { today, validDays }) {
  const name = pick(row, 'product_name', 'title', 'name');
  const merchant = pick(row, 'merchant_name', 'advertiser_name', 'brand_name');
  const url = httpsOnly(pick(row, 'aw_deep_link', 'deeplink', 'link'));
  const pricew = toPrice(pick(row, 'search_price', 'store_price', 'display_price', 'price'));
  const pricea = toPrice(pick(row, 'rrp_price', 'product_price_old', 'base_price', 'was_price'));
  const inStock = pick(row, 'in_stock', 'is_for_sale');
  if (!name || !merchant || !url) return null;
  if (!(pricew > 0) || !(pricea > pricew)) return null;
  if (inStock && /^(0|false|no|nein)$/i.test(inStock)) return null;

  const cat = inferCategory(name, pick(row, 'merchant_category', 'category_name'));
  const validFrom = isoDate(pick(row, 'valid_from')) || today;
  const fallbackTo = new Date(`${today}T00:00:00Z`);
  fallbackTo.setUTCDate(fallbackTo.getUTCDate() + validDays - 1);
  const validTo = isoDate(pick(row, 'valid_to')) || fallbackTo.toISOString().slice(0, 10);
  if (validTo < today) return null;

  const image = httpsOnly(pick(row, 'merchant_image_url', 'aw_image_url', 'large_image', 'image_url'));
  return {
    sourceId: pick(row, 'aw_product_id', 'merchant_product_id', 'product_id') || url,
    chain: merchantToChain(merchant),
    merchant,
    name: name.slice(0, 120),
    cat,
    emoji: CAT_EMOJI[cat],
    pricew: Math.round(pricew * 100) / 100,
    pricea: Math.round(pricea * 100) / 100,
    validFrom,
    validTo,
    weekOnly: true,
    url,
    ean: pick(row, 'ean', 'product_gtin', 'gtin', 'upc').replace(/\D/g, '') || null,
    image,
    imageCredit: image ? merchant : null,
    source: 'awin',
  };
}

export function selectOffers(offers, { maxPerMerchant, minDiscount }) {
  const seen = new Set();
  const byChain = new Map();
  for (const o of offers) {
    const pct = (1 - o.pricew / o.pricea) * 100;
    if (pct < minDiscount || pct > 90) continue; // >90 % ist fast immer ein Datenfehler
    const key = `${o.chain}|${o.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!byChain.has(o.chain)) byChain.set(o.chain, []);
    byChain.get(o.chain).push({ ...o, _pct: pct });
  }
  const result = [];
  for (const list of byChain.values()) {
    list.sort((a, b) => b._pct - a._pct);
    result.push(...list.slice(0, maxPerMerchant));
  }
  return result.map(({ _pct, ...o }) => o);
}

// ── Open Food Facts (Bild-Ergänzung) ─────────────────────────────────────────
async function enrichImagesFromOpenFoodFacts(offers, maxLookups) {
  let lookups = 0;
  for (const o of offers) {
    if (o.image || !o.ean || lookups >= maxLookups) continue;
    lookups++;
    try {
      const res = await fetch(
        `https://world.openfoodfacts.org/api/v2/product/${o.ean}.json?fields=image_front_small_url,image_front_url`,
        { headers: { 'User-Agent': USER_AGENT } },
      );
      if (!res.ok) continue;
      const json = await res.json();
      const img = httpsOnly(json?.product?.image_front_small_url || json?.product?.image_front_url);
      if (img) {
        o.image = img;
        o.imageCredit = 'Open Food Facts (CC BY-SA)';
        o.imageLink = `https://world.openfoodfacts.org/product/${o.ean}`;
      }
    } catch {
      // Bild ist optional – Emoji bleibt als Fallback.
    }
    await new Promise(r => setTimeout(r, 700)); // Rate-Limit von OFF respektieren
  }
  return lookups;
}

// ── Feeds laden ──────────────────────────────────────────────────────────────
async function loadFeed(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`Feed antwortete mit HTTP ${res.status}`);
  let buf = Buffer.from(await res.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  return parseCsv(buf.toString('utf8'));
}

function redact(url) {
  return url.replace(/(apikey\/)[^/]+/i, '$1***').replace(/([?&](api_?key|token)=)[^&]+/i, '$1***');
}

export async function main(env = process.env) {
  const feeds = String(env.AWIN_FEED_URLS || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  const output = env.OUTPUT || 'data/offers.json';
  const validDays = Number(env.VALID_DAYS || 7);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  if (!feeds.length) {
    console.log('AWIN_FEED_URLS ist nicht gesetzt – nichts zu tun, offers.json bleibt unverändert.');
    return { written: false };
  }

  const rows = [];
  let failed = 0;
  for (const url of feeds) {
    try {
      const r = await loadFeed(url);
      console.log(`Feed ${redact(url)}: ${r.length} Zeilen`);
      rows.push(...r);
    } catch (e) {
      failed++;
      console.error(`Feed ${redact(url)} fehlgeschlagen: ${e.message}`);
    }
  }

  const candidates = rows.map(r => rowToOffer(r, { today, validDays })).filter(Boolean);
  const offers = selectOffers(candidates, {
    maxPerMerchant: Number(env.MAX_PER_MERCHANT || 40),
    minDiscount: Number(env.MIN_DISCOUNT || 10),
  });

  if (!offers.length) {
    // Lieber den letzten gültigen Stand behalten (die Seite blendet ihn nach
    // VALID_DAYS selbst aus) als eine leere Datei zu veröffentlichen.
    console.error(`Keine gültigen Angebote gefunden (${failed}/${feeds.length} Feeds fehlgeschlagen).`);
    process.exitCode = 1;
    return { written: false };
  }

  const lookups = await enrichImagesFromOpenFoodFacts(offers, Number(env.OFF_LOOKUPS ?? 60));

  const fmt = iso => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.';
  const merchants = new Map();
  offers.forEach((o, i) => {
    o.id = i + 1;
    o.label = `${fmt(o.validFrom)} – ${fmt(o.validTo)}`;
    if (!merchants.has(o.chain)) merchants.set(o.chain, o.merchant);
  });

  const expires = new Date(now);
  expires.setUTCDate(expires.getUTCDate() + validDays);
  const payload = {
    generatedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    source: 'awin',
    count: offers.length,
    merchants: [...merchants].map(([id, name]) => ({ id, name })),
    offers,
  };

  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(payload, null, 1) + '\n');
  const withImg = offers.filter(o => o.image).length;
  console.log(`${offers.length} Angebote geschrieben (${withImg} mit Bild, ${lookups} OFF-Abfragen) → ${output}`);
  return { written: true, payload };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e); process.exit(1); });
}
