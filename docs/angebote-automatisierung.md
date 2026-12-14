# Angebote automatisch aktualisieren

Die Angebote auf deal-radar.space kommen aus `data/offers.json`. Diese Datei
erzeugt `scripts/update-offers.mjs` automatisch per GitHub Actions
(`.github/workflows/update-offers.yml`) am **Montag, Mittwoch, Donnerstag und
Samstag** um 05:00 UTC. Jeder Commit löst wie bisher ein Vercel-Deployment aus.

## Datenquellen

| Quelle | Wofür | Lizenz |
|---|---|---|
| Awin-Produktfeeds (z. B. Lidl-Partnerprogramm) | Angebote, Preise, Produktbilder, Affiliate-Link | Awin-Publisher-Bedingungen des jeweiligen Programms |
| Open Food Facts | Bild-Ergänzung per EAN, wenn der Feed kein Bild hat | CC BY-SA, Bildnachweis wird angezeigt |

Filial-Prospektangebote werden **nicht** ausgelesen. Dafür gibt es keine
offizielle Lizenzquelle; die Seite verlinkt auf die Original-Prospekte.

## Einrichtung (einmalig)

1. Awin-Publisher-Konto anlegen: https://ui.awin.com/publisher-signup
2. Bei den gewünschten Partnerprogrammen bewerben (z. B. Lidl Online-Shop).
3. Nach Freigabe in Awin unter *Toolbox → Create-a-Feed* einen CSV-Feed
   erstellen. Empfohlene Spalten: `aw_product_id, merchant_name, product_name,
   aw_deep_link, merchant_image_url, aw_image_url, search_price, rrp_price,
   product_price_old, merchant_category, ean, in_stock, valid_from, valid_to`.
   Kompression gzip ist in Ordnung.
4. Die Download-URL(s) im Repo unter *Settings → Secrets and variables →
   Actions* als Secret **`AWIN_FEED_URLS`** speichern (mehrere URLs durch
   Komma oder Zeilenumbruch trennen). Die URL enthält den API-Key, deshalb
   nie in den Code schreiben.
5. Unter *Actions → Angebote aktualisieren → Run workflow* einmal manuell
   starten und prüfen.

Optionale Repository-Variablen: `MAX_PER_MERCHANT` (Standard 40),
`MIN_DISCOUNT` in Prozent (Standard 10).

## Sicherheitsnetze

- Angebote ohne echten Rabatt, ohne https-Link, ausverkauft oder abgelaufen
  werden verworfen; Rabatte über 90 % gelten als Datenfehler.
- Liefert kein Feed Daten, bleibt die alte Datei stehen und der Lauf schlägt
  sichtbar fehl (GitHub schickt eine E-Mail).
- Ist `expiresAt` (Import + 7 Tage) überschritten, zeigt die Seite keine
  Preise mehr an, sondern verweist auf die Prospekte.
- Hinweis: GitHub pausiert geplante Workflows, wenn 60 Tage lang kein Commit
  im Repo erfolgt. Solange Angebote importiert werden, passiert das nicht.

## Lokal testen

```bash
node --test scripts/update-offers.test.mjs
AWIN_FEED_URLS="https://…" OUTPUT=/tmp/offers.json node scripts/update-offers.mjs
```
