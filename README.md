# MMM-Kermis v2.1.1

MagicMirror²-module met automatische, regionale weergave van kermissen via
[Kermis.nl MCP](https://kermis.nl/voor-ontwikkelaars/). De bestaande kaartjes,
datumweergave, kleurindicatie, afteller en drie emoji-iconen zijn behouden.

## Voor ingebruikname

Kermis.nl biedt de openbare MCP-koppeling voor vraaggestuurd gebruik; structureel
vullen of herpubliceren van een eigen agenda/databank is volgens de voorwaarden
niet toegestaan. Vraag eerst toestemming via **info@kermis.nl** voor periodieke
weergave op je MagicMirror. Zet daarna `mcpAllowed: true`. De module doet zonder
die instelling geen externe verzoeken. Standaard bewaart hij de resultaten
tijdelijk in het geheugen. Voor lokale opslag in `kermisdata.json` is aparte
toestemming nodig: zet na die toestemming ook `persistCache: true`. Er is geen
sleutel of account nodig. Iedere titel linkt naar de detailpagina en de
bronvermelding blijft zichtbaar.

## Installatie

Plaats de bestanden in `~/MagicMirror/modules/MMM-Kermis` (bij een bestaande
installatie eerst een back-up maken). Gebruik Node.js 18 of nieuwer, in de
praktijk de Node-versie die je MagicMirror vereist.

```bash
cd ~/MagicMirror/modules/MMM-Kermis
npm ci --ignore-scripts
npm test
```

Er zijn geen npm-runtimeafhankelijkheden. Voor de oorspronkelijke emoji-iconen
op Linux moet het pakket `fonts-noto-color-emoji` aanwezig zijn. Indien nodig:

```bash
sudo apt install fonts-noto-color-emoji
```

## Configuratie

Voorbeeld: Helmond en maximaal 25 km eromheen. Pas `place` aan naar je eigen
zoekgebied. Zet `mcpAllowed` pas na toestemming op true.

```javascript
{
    module: "MMM-Kermis",
    position: "top_left",
    header: "Mijn Kermissen",
    config: {
        mcpAllowed: false, // true na toestemming van Kermis.nl
        persistCache: false, // true na toestemming voor lokale opslag
        place: "Helmond",
        province: "",
        radiusKm: 25,
        daysAhead: 90,
        refreshInterval: 12 * 60 * 60 * 1000,
        showMaxItems: 5,
        sizeOverrides: {}
    }
},
```

| Optie | Standaard | Betekenis |
| --- | --- | --- |
| mcpAllowed | false | Alleen true na toestemming voor periodieke weergave |
| persistCache | false | Bewaar het laatste zoekresultaat in kermisdata.json, na toestemming voor lokale opslag |
| place | "" | Naam van plaats, als exacte zoekterm of middelpunt |
| province | "" | Optioneel: provincie zoeken, desgewenst ook exacte place. Bij een provincie wordt de straal niet gebruikt |
| radiusKm | 25 | 1–50 km rondom place, of null voor alleen die plaats |
| daysAhead | 90 | Vooruitkijkperiode, 1–366 dagen |
| refreshInterval | 43200000 | Extern verversinterval in ms, minimaal 6 uur, ook met oudere configuraties |
| showMaxItems | null | Maximaal zichtbare kermissen (null = geen extra limiet) |
| sizeOverrides | {} | Een formaat per exacte kermis-URL, evenementnaam of plaatsnaam |

De MCP-koppeling geeft maximaal 25 resultaten. Bij zoeken binnen een straal
zijn die resultaten eerst geselecteerd op afstand; de module sorteert de
ontvangen lijst vervolgens op begindatum. Gebruik een kleiner zoekgebied voor
een gerichtere selectie. Geen bulkexport of paginering.

## Iconen

| Formaat | Icoon | Kleur |
| --- | --- | --- |
| klein | 🎪 | groen |
| middel | 🎠 | oranje |
| groot | 🎡 | rood |
| onbekend (null) | 🎟️ | grijs |

De API geeft het veld `omvang`, maar gebruikt niet altijd een van deze drie
formaten (bijvoorbeeld de generieke waarde "kermis"). De module neemt een
expliciet klein/middel/groot over en gebruikt voor `null` of een onbekende
waarde een kaartjesicoon met grijze rand. De gegevens in kermisdata.json
worden niet gewijzigd door de weergave. Via `sizeOverrides` kan het formaat
voor specifieke kermissen worden aangepast. Laat de instelling leeg (`{}`)
als je de omvang uit de bron wilt gebruiken zonder handmatige correcties.
Een exacte detail-URL heeft voorrang op een naam, die weer voorrang heeft op
een plaatsnaam. De getoonde titel blijft de plaatsnaam.

## Verversen en storingen

Een klein zoekresultaat wordt standaard om de 12 uur opgehaald, met een minimum
van 6 uur. De weergave/afteller wordt iedere minuut bijgewerkt, zonder extra
API-verzoek zolang het geheugenresultaat geldig is. Bij een storing blijft een
eerder succesvol resultaat maximaal 48 uur zichtbaar, met een melding dat dit
de laatst opgehaalde gegevens zijn. De module wacht minstens een uur voor een
nieuwe poging en respecteert een langere Retry-After van de server.

## Bestandscache (nieuw in v2.1.0)

Met `mcpAllowed: true` én `persistCache: true` schrijft de module na een
succesvolle ophaalactie het bestand
`~/MagicMirror/modules/MMM-Kermis/kermisdata.json`.
Het JSON-object bevat bron, `fetchedAt` (UTC), zoekinstellingen, eventuele
afkapping en de genormaliseerde lijst onder `items`. Er wordt geen historie
bijgehouden. Bij meerdere module-instanties staat alleen het laatst succesvol
opgeslagen zoekgebied in het bestand; de andere zoekgebieden hebben hun eigen
geheugencache.

Na een herstart wordt de bestandscache gebruikt als de zoekinstellingen
overeenkomen en de ophaaldatum maximaal 48 uur oud is. De module respecteert
vervolgens het ingestelde verversinterval. Verlopen kermissen worden niet
getoond. Bij een netwerkfout blijven eerdere resultaten maximaal 48 uur na
het ophalen bruikbaar. Het bestand zelf blijft staan tot een geslaagde
verversing of totdat je het handmatig verwijdert. Een andere regio leest de
oude gegevens niet in. Met `persistCache: false` wordt het bestand niet
gelezen, gewijzigd of automatisch verwijderd.

De module vervangt het cachebestand atomair. Een oud handmatig JSON-bestand of
onbekend/beschadigd formaat krijgt vóór vervanging een unieke
`kermisdata.json.backup-*.bak`-kopie. Bij een schrijffout blijft de
geheugencache bruikbaar. Bekijk het bestand met:

```bash
cd ~/MagicMirror/modules/MMM-Kermis
cat kermisdata.json
```

## Upgrade vanaf v1.1.1 of v2.0.0

De oude beheerinterface op poort 3001 wordt niet meer gestart. Bewaar je oude
JSON-bestand als je handmatig ingevoerde kermissen wilt bewaren. De ZIP bevat
bewust geen leeg kermisdata.json-bestand. De oorspronkelijke CSS-regels en
icoonkeuzes blijven intact. Er is alleen een compacte verplichte bronvermelding
en de plaatsnaam is een link geworden. Na aanpassing van config.js, herstart
MagicMirror (bijvoorbeeld met `pm2 restart MagicMirror` wanneer dat de naam is
van je PM2-proces).

## Tests

`npm test` voert offline tests uit op MCP-verzoek/antwoord, configuratie,
foutafhandeling, cache, kaartweergave en datumlogica, zonder verzoeken naar
Kermis.nl. Een stateloze JSON-RPC tools/call is ook live gecontroleerd tijdens
ontwikkeling.
