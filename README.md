# Nordisk aktiescreener

En screeningsida för alla aktier på Stockholm, Oslo, Köpenhamn och Helsingfors (inkl. First North och Euronext Growth). Varje vardagskväll hämtar GitHub ny data från Yahoo, FRED och Finansinspektionen och uppdaterar sidan. Du behöver bara öppna den.

## Engångsinstallation (ca 10 minuter)

1. **Skapa ett gratis konto** på [github.com](https://github.com) om du inte har ett.
2. **Skapa ett nytt repo:** klicka på **+** uppe till höger → **New repository**. Ge det namnet `screener`, välj **Public** och klicka på **Create repository**. Gratis GitHub Pages kräver ett publikt repo; mer om det under "Bra att veta".
3. **Ladda upp filerna:** på repots sida klickar du på länken **uploading an existing file**. Dra in `index.html`, `hamta_data.py` och `README.md` från den uppackade mappen och klicka på **Commit changes**.
4. **Lägg till automatiken:** klicka på **Add file → Create new file**. Skriv filnamnet exakt så här: `.github/workflows/uppdatera.yml`. Öppna filen `uppdatera.yml` (den ligger direkt i den uppackade mappen) i en textredigerare, kopiera allt, klistra in det och klicka på **Commit changes**.
5. **Slå på sidan:** gå till **Settings → Pages**. Under **Build and deployment → Source** väljer du **GitHub Actions**.
6. **Kör första uppdateringen:** gå till fliken **Actions**, godkänn om GitHub frågar, klicka på **Uppdatera screener** och sedan på **Run workflow**. Första körningen tar 30–90 minuter, eftersom bolagsinfo och rapporter hämtas för alla cirka 1 600 bolag. Senare körningar går snabbare.
7. **Öppna sidan:** `https://DITT-ANVÄNDARNAMN.github.io/screener/`. Spara den som bokmärke, eller lägg den på hemskärmen i mobilen.

Efter det uppdateras allt automatiskt måndag–fredag kl 18:08 (19:08 sommartid).

## Bra att veta

- **Publikt repo:** alla som känner till adressen kan se sidan och koden. Datan är vanlig marknadsdata och innehåller inget om dig.
- **Efter 60 dagar utan aktivitet** stänger GitHub av schemalagda körningar i publika repon. Du får då ett mejl, och slår på dem igen med ett klick under fliken Actions. Det räcker också att ändra vilken fil som helst i repot då och då.
- **GitHubs schema kan bli försenat** 10–30 minuter vid hög belastning.
- **Om Yahoo spärrar** (fel 429 "Too Many Requests" i loggen) kör du om med **Run workflow** senare. Bolagsinfo sparas en vecka i taget, så en omkörning går snabbare.
- **Uppdatera direkt:** Actions → Uppdatera screener → Run workflow.
- **Egen bolagslista:** lägg en fil `tickers.txt` i repot med en Yahoo-ticker per rad (t.ex. `VOLV-B.ST`, `EQNR.OL`). Annars hämtas alla bolag på de fyra nordiska börserna automatiskt.
- **Inställningar** (vikter, gränser, sektortabell) ändras direkt på sidan och sparas i din webbläsare.

## Backtest och pappershandel

- **Backtest:** gå till Actions → **Backtest** → **Run workflow**. Den hämtar kurser sedan 2008, spelar upp reglerna vecka för vecka (med courtage, spread och växling) och visar resultatet under fliken **Resultat** på sidan. Det tar 30–90 minuter. Den körs också om automatiskt den 1:a varje månad.
- **Pappershandel:** sker automatiskt. Varje kväll sparas veckans köplista i `paper_log.json` i repot, och fliken Resultat visar hur köplistorna sedan gått jämfört med snittet av alla bolag.

Inte investeringsrådgivning.
