import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsv, rowToOffer, selectOffers, toPrice, merchantToChain } from './update-offers.mjs';

const csv = readFileSync(new URL('./fixtures/awin-sample.csv', import.meta.url), 'utf8');
const opts = { today: '2026-12-14', validDays: 7 };

test('CSV mit Quotes und Kommas wird korrekt gelesen', () => {
  const rows = parseCsv(csv);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].product_name, 'Kaffeevollautomat "Barista"');
  assert.equal(rows[3].product_name, 'Gartenstuhl, 2er Set');
});

test('Preise im deutschen und englischen Format', () => {
  assert.equal(toPrice('49,99'), 49.99);
  assert.equal(toPrice('1.299,00 €'), 1299);
  assert.equal(toPrice('1,299.00'), 1299);
});

test('Händler werden bekannten Ketten zugeordnet', () => {
  assert.equal(merchantToChain('Lidl DE'), 'lidl');
  assert.equal(merchantToChain('Kaufland.de'), 'kaufland');
  assert.equal(merchantToChain('Müller Drogerie'), 'muller-drogerie');
});

test('Nur echte, gültige Rabatte mit https-Link werden übernommen', () => {
  const offers = parseCsv(csv).map(r => rowToOffer(r, opts)).filter(Boolean);
  assert.deepEqual(offers.map(o => o.sourceId), ['1001', '1002', '1004']);
  const erdbeeren = offers.find(o => o.sourceId === '1002');
  assert.equal(erdbeeren.cat, 'obst');
  assert.equal(erdbeeren.ean, '4000000000001');
  assert.equal(erdbeeren.image, null);
  assert.equal(erdbeeren.validTo, '2026-12-20');
});

test('Auswahl begrenzt je Händler und sortiert nach Rabatt', () => {
  const offers = parseCsv(csv).map(r => rowToOffer(r, opts)).filter(Boolean);
  const sel = selectOffers(offers, { maxPerMerchant: 1, minDiscount: 10 });
  assert.equal(sel.length, 2);
  assert.equal(sel.find(o => o.chain === 'lidl').sourceId, '1002'); // 37,6 % > 33,3 %
});
