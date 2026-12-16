# AETHER // Handelskern

Dunkles Handels-Dashboard für BTC, ETH, SOL, XRP, ADA und LINK. Öffentliche Kurse laufen ohne API-Schlüssel. Ein Server-Bot handelt standardmäßig nur auf einem Papierkonto. Live-Orders sind eingebaut, bleiben aber gesperrt, bis du selbst Börsenschlüssel auf dem Server setzt und den Modus in der Oberfläche ausdrücklich bestätigst.

In der Mitte sitzt ein Nervenkern: eine leuchtende Kugel, deren Knoten die Münzen sind. Kurse, Orderbücher und frische Polymarket-Preise fließen als Partikel hinein. Orders und Fills fließen hinaus, grün bei Gewinn und rot bei Verlust. Vor jedem neuen Kauf rechnet die Engine ein paar tausend Pfade aus den letzten Kursen oder, beim Muster-Agenten, aus der Analog-Verteilung. Im Papierhandel zeigt die Simulation standardmäßig nur an und blockiert nicht. Streng hält die alte Schwelle, Locker lässt einen Erwartungswert bis −0,05 % des Einsatzes zu. Live fällt von Nur anzeigen auf Streng zurück. Ein Quanten-Kern in der Mitte ist ein simulierter QAOA auf diesem Rechner, kein Quantencomputer. Er neigt nur die Positionsgröße und behauptet keinen Vorteil. Fehlt ein Wert, steht dort „—“ oder „n/a“.

**Keine Finanzberatung.** Die Strategien sind experimentell und können Geld verlieren. Vergangene Ergebnisse, auch das Kerzen-Nachspiel, sagen nichts über künftige Ergebnisse aus.

## Voraussetzungen

- Node.js 20 oder neuer
- Netzwerkzugriff auf mindestens eine öffentliche Kursquelle (Binance Vision, sonst OKX, Kraken oder Coinbase)

## Lokal starten

```bash
npm install
npm run dev
```

Die Oberfläche liegt auf [http://127.0.0.1:5173](http://127.0.0.1:5173). Der Handelskern hört auf `127.0.0.1:8787` und liefert `/api` sowie den WebSocket `/ws`. Vite leitet beides dorthin weiter.

Beim ersten Start lädt der Server Kerzen und Ticker. Das kann bis zu etwa 20 Sekunden dauern. Danach spielt er die geladenen geschlossenen 1-Minuten-Kerzen einmal durch den Papier-Bot (Nachspiel) und beginnt mit dem Live-Strom.

Produktion, ein Prozess, ein Port. Oberfläche, API und WebSocket kommen von demselben Server. `HOST=0.0.0.0` macht ihn im Netz erreichbar (anderes Gerät, Tunnel, iPhone). Ohne `HOST` bleibt es bei `127.0.0.1`.

```bash
npm install
npm run build
HOST=0.0.0.0 PORT=8787 ACCESS_TOKEN='dein-zugangstoken' npm start
```

Danach die Seite im Browser öffnen: `http://<rechner>:8787/?token=dein-zugangstoken`

Der erste Aufruf setzt ein HttpOnly-Cookie und leitet auf dieselbe Adresse ohne Token um. API und WebSocket lesen danach das Cookie. Ohne `ACCESS_TOKEN` gibt es kein Tor. Ein falsches oder fehlendes Token bekommt 401, die Oberfläche eine kurze Absage. Das Tor gilt für `npm start`, nicht für den Vite-Entwicklungsserver.

`PORT` ist frei wählbar, Standard 8787. Hinter einem HTTPS-Tunnel mit `X-Forwarded-Proto: https` wird das Cookie zusätzlich `Secure`.

Prüfen:

```bash
npm test
npm run typecheck
```

## Papierhandel

Papier ist der Standard. Startguthaben 10.000 USDT, Gebühr 10 Basispunkte, Schlupf 5 Basispunkte, maximale Order 1.000, Tagesverlust-Limit 400. Alles steht in den Einstellungen.

- Market-Kauf füllt zum Ask plus Schlupf, Market-Verkauf zum Bid minus Schlupf. Gebühr auf den Nominalwert.
- Raster-Limits füllen lokal, wenn der letzte Kurs die Stufe kreuzt, zum Limitpreis, ohne zusätzlichen Schlupf.
- Eigenkapital = Bargeld + Positionen, bewertet zum Bid nach geschätzter Ausstiegsgebühr und Schlupf.
- Realisiertes Ergebnis entsteht nur beim Verkauf (Durchschnittskosten). Unrealisiert ist der Rest.
- Der Zustand liegt in `data/state.json` (nicht im Git) und überlebt einen Neustart.
- **Zurücksetzen** (Einstellungen, Bestätigung) löscht Fills, Positionen, Orders und die Equity-Kurve und setzt das Bargeld auf das aktuelle Startkapital. Es spielt nicht automatisch noch einmal nach.
- **Kerzen nachspielen** geht nur auf einem leeren Papierkonto. Dieselben Regeln wie im Live-Strom, Herkunft der Fills: `Nachspiel`.

„Heute“ wird nach dem Nachspiel auf ungefähr null gesetzt. Realisiert und Ergebnis seit Start behalten das Nachspiel. Die Oberfläche erfindet keine Gewinne.

Spread über 1 % blockiert neue Einstiege. Mindestorder 10 USDT. Positionsgröße 1–50 % des Eigenkapitals, zusätzlich gedeckelt durch die maximale Order. Eine Mindesthaltedauer von 120 Sekunden gilt für Signale, nicht für Stop und Ziel.

## Strategien

Long only, Spot, Signale auf geschlossenen 1-Minuten-Kerzen. Pro Münze ein Agent. Die Regeln stehen auch in `server/src/bot/strategies.ts`.

| Strategie | Verhalten |
| --- | --- |
| Momentum (GD-Kreuz) | Kauf, wenn der schnelle SMA den langsamen von unten kreuzt. Verkauf beim umgekehrten Kreuz. Standard 8/21. |
| Mittelwert-Rückkehr | Kauf, wenn der Schluss mindestens `k` Standardabweichungen unter dem Fenster liegt. Verkauf bei Rückkehr zum Mittel (`z >= 0`). |
| Raster | Anker ist der Kurs, solange die Position flach ist. Kauf-Limit eine Stufe darunter, Verkauf der letzten Stufe eine Stufe darüber, höchstens `levels` Stufen. |

Stop-Loss und Take-Profit sitzen am Einstieg. Im Raster gewinnt der Stop, wenn Stop und Ziel in derselben Kerze liegen (erst Tief, dann Hoch). Das Tagesverlust-Limit stoppt neue Käufe, nicht Verkäufe, Stops oder Ziele. **Not-Aus** storniert lokale Orders und hält Signale, Stops und Ziele an. Positionen bleiben, bis du **Glattstellen** wählst. Fortsetzen hebt den Not-Aus auf, nicht das Tageslimit.

Standard-Agenten: BTC und ETH Momentum 8 %, SOL und XRP Mittelwert 6 %, ADA Raster 0,35 % / 4 Stufen, LINK Raster 0,40 %.

### Muster-Agent

Papierhandel auf kurzen Up/Down-Fragen: schließt die Münze am Fensterende über dem Open? Fenster 15 Minuten und 1 Stunde, Münzen BTC, ETH, SOL, XRP, LINK. ADA bleibt beim Raster.

Der Pfad sind standardisierte Log-Returns bis zu einem festen Checkpoint (15 Minuten: nach 10 Minuten, 1 Stunde: nach 40 Minuten). Dynamic Time Warping mit Sakoe-Chiba-Band 3 sucht ähnliche historische Fenster. Vorher werden Volatilität und Abstand zum Open gefiltert, danach höchstens 400 Kandidaten verglichen und die 60 günstigsten behalten. Nadaraya-Watson mit Bandbreite h (Standard 1) liefert p(Auf). Gehandelt wird nur, wenn die effektive Stichprobe N_eff mindestens 25 ist und p minus Ask die Mindest-Edge schlägt. Dieselbe Regel gilt spiegelbildlich für Ab.

Kurse der Kontrakte kommen von der öffentlichen Polymarket-Gamma- und CLOB-API, nur lesend, ohne Schlüssel. Fehlt der Markt (derzeit LINK) oder ist die API nicht erreichbar, steht ein simulierter Preis um 50 Cent, und die Oberfläche nennt die Quelle. Fill zum Ask. Die Abrechnung am Fensterende ist der Binance-Schluss gegen den Open, 1 oder 0, nicht die Polymarket-Resolution. Einsatz fest (Standard 25) oder ein gedeckelter Kelly-Bruchteil. Es werden keine Polymarket-Orders geschickt, auch nicht im Live-Modus. Der Muster-Agent schreibt ins Papierkonto.

Der Walk-forward-Backtest liegt in `server/pattern-backtest.json` und in der Oberfläche. Er nutzt echte Binance-1-Minuten-Kerzen, nur bereits geschlossene Fenster, und feste Einstiegspreise von 50 und 55 Cent, weil historische Orderbücher fehlen. Gebühr 10 bp. h, N_eff, Edge und die Vorfilter wurden vor dem Lauf fest gewählt und nicht am Testzeitraum angepasst. Die ersten 14 Tage sind nur Bibliothek.

Neu rechnen, ohne den Server zu starten:

```bash
npx tsx server/src/pattern-backtest.ts
```

## Weitere Münze

In `server/src/coins.ts` eine Zeile mit den Paaren für Binance, OKX, Kraken und Coinbase ergänzen, Server neu starten, in den Einstellungen einen Agenten für das Symbol anlegen. Höchstens 12 Agenten, genau einer je Symbol.

## Live-Modus

Live ist im Code vorhanden und ohne Schlüssel wirkungslos. Der Browser nimmt keine Schlüssel entgegen und bekommt sie nie zurück.

1. Kopiere `.env.example` nach `.env` (die Datei ist in `.gitignore`).
2. Setze dort, nicht im Frontend und nicht im Repository:

```bash
LIVE_TRADING_ENABLED=true
EXCHANGE_ID=binance
EXCHANGE_API_KEY=dein-schlüssel
EXCHANGE_API_SECRET=dein-geheimnis
EXCHANGE_QUOTE=USDT
```

`EXCHANGE_ID` ist eine ccxt-Börsen-ID (`binance`, `kraken`, `bybit`, `okx`, …). OKX und KuCoin brauchen zusätzlich `EXCHANGE_API_PASSWORD`. `EXCHANGE_SANDBOX=true` nur, wenn du das Testnet dieser Börse absichtlich willst. Spot only.

3. Server neu starten.
4. In der Oberfläche **Live** wählen. Der Dialog bleibt gesperrt, bis der Server `configured` meldet. Freigabe nur mit der exakten Phrase `LIVE HANDELN` und der Risiko-Checkbox.
5. Ein rotes **LIVE**-Band zeigt den scharfen Zustand.

Harte Grenzen, auch wenn die Oberfläche sie umgeht: maximale Ordergröße (der Broker lehnt mehr als 105 % davon ab), Tagesverlust-Limit, Live-Budget (internes Buch startet bei diesem Betrag und deckelt das eingesetzte Kapital), höchstens 40 Live-Käufe pro UTC-Tag, 2 Sekunden zwischen Live-Orders, 15 Sekunden Pause nach einem fehlgeschlagenen Order. Vor einem Kauf wird das freie Quote-Guthaben der Börse geprüft.

**Not-Aus** im scharfen Live-Modus versucht, alle offenen Orders der Börse zu stornieren, und stoppt den Bot. Er verkauft nicht. **Glattstellen** verlangt die Phrase `POSITIONEN SCHLIESSEN` und verkauft per Market-Order in Tranchen bis zur maximalen Ordergröße. **Fortsetzen** verlangt `BOT STARTEN`.

Nach einem Prozessneustart bleibt der gespeicherte Modus `live`, die Sitzung ist aber nicht scharf: keine Orders, bis du erneut bestätigst. Offene Börsenorders werden beim bloßen Stoppen des Prozesses nicht automatisch storniert — dafür den Not-Aus nutzen, solange die Sitzung scharf ist. Stirbt der Prozess mitten in einer Live-Order, startet er angehalten und bittet dich, die Börse zu prüfen.

Schlüssel stehen nicht in Logs. Tests setzen `NODE_ENV=test` und dürfen den echten ccxt-Broker nicht laden. Lege in Tests keine echten Orders an.

## Datenquellen

Zuerst Binance Vision (REST plus WebSocket, ohne Schlüssel). Ist die Quelle länger als 15 Sekunden still oder unerreichbar, wechselt der Hub zu OKX, dann Kraken, dann Coinbase (USD). Die Notierung in der Kopfzeile folgt der Quelle. Das Papierkonto bleibt in derselben Quote-Einheit.

## Risiken

- Papier bildet Gebühren und Schlupf ab, aber nicht Teilausführungen, Ablehnungen, Funding, Ausfälle oder ein echtes Orderbuch.
- Ein Nachspiel auf denselben Kerzen, mit denen die Regeln gebaut wurden, ist kein Nachweis, dass die Strategie Geld verdient.
- Live kann das gesamte eingesetzte Kapital verlieren, auch innerhalb der Limits.
- API-Schlüssel mit Handelsrecht sind ein hohes Risiko. Lege sie nur in der Server-Umgebung ab, nie in Git, nie im Browser. Entziehe ihnen Auszahlung, wenn die Börse das erlaubt.
- Der Bot ist long-only und kennt keine Steuern, keine Wallet und keine Beratung.

Der Hinweistext in der Fußzeile kommt vom Server und ist immer sichtbar.
