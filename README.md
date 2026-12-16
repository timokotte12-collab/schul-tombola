# Schul-Tombola

Tombola-Verwaltung für Schulfeste. Node.js + Express + SQLite (better-sqlite3), Server-Sent Events, Vanilla-JS-Frontend, lokale Schriften (keine CDN-Aufrufe).

| Route | Zweck | Schutz |
|---|---|---|
| `/stand` | Ausgabe am Stand: Farbe tippen, Nummer per Numpad/Tastatur, Enter | Stand- oder Admin-PIN |
| `/admin` | Übersicht/Statistik, Preise & Sponsoren, Farben & Lose, Verteilung, Einstellungen | Admin-PIN |
| `/display` | Beamer: Hauptpreise im Topf, Live-Gewinn-Animation | öffentlich |
| `/forum` | Hauptpreise vorlesen: Name, Klasse, Preis, Beamer-Auflösung, Übergabe, Druckliste | Admin-PIN |
| `/admin/report` | Abschlussbericht (Drucken → PDF) | Admin-PIN |

Datenmodell: [schema.sql](schema.sql) (Farben, Kategorien, Preise mit Anzahl, Lose mit Status `open/won/issued/blank`, Ereignis-Protokoll, Einstellungen).

## Installation im Debian 12/13 LXC (Proxmox)

1. Container anlegen (Debian 12 oder 13, 1 CPU, 512 MB RAM, 4 GB Disk reichen), Netzwerk mit fester IP empfohlen.
2. Projekt direkt von GitHub holen (im Container):
   ```bash
   apt-get update && apt-get install -y git
   git clone https://github.com/timokotte12-collab/schul-tombola.git /root/schul-tombola
   ```
   Alternativ vom PC aus kopieren:
   ```bash
   scp -r schul-tombola root@<CT-IP>:/root/
   ```
   (ohne `node_modules` und `data`)
3. Im Container:
   ```bash
   cd /root/schul-tombola
   bash deploy/install.sh              # App auf Port 3000
   # oder mit Nginx auf Port 80:
   WITH_NGINX=1 bash deploy/install.sh
   ```
   Das Skript installiert Node.js 22 LTS, legt den Benutzer `tombola` an, kopiert die App nach `/opt/tombola`, Daten nach `/var/lib/tombola`, erzeugt `/etc/tombola/tombola.env` mit zufälligen PINs (werden am Ende angezeigt) und richtet den systemd-Dienst `tombola` ein (startet nach Container-Neustart automatisch).
4. Aufrufen: `http://<CT-IP>:3000/admin`

**Update per Knopf:** Admin → Einstellungen → **Update** zeigt installierte und neueste GitHub-Version und spielt das Update mit einem Klick ein. Die App startet dabei neu (ca. 1–2 Min.), Daten und PINs bleiben. Technisch legt die App nur eine Auftragsdatei an; `tombola-update.path` (systemd) startet daraufhin `/usr/local/sbin/tombola-update` als root – die App selbst hat keine Root-Rechte. Protokoll: `/var/lib/tombola/update.log`.

**Update per Konsole:** `cd /root/schul-tombola && git pull && bash deploy/install.sh` – damit wird auf älteren Installationen auch der Update-Knopf erstmals eingerichtet. Voraussetzung: `/root/schul-tombola` ist ein `git clone` (sonst einmalig neu klonen).

**PIN vergessen:** `tombola-cli set-pin admin 123456`

**Logs:** `journalctl -u tombola -f`

## Backup

- Proxmox-Snapshot/Backup des Containers (enthält `/var/lib/tombola/tombola.db` + `uploads/`).
- Zusätzlich im Admin: Übersicht → „DB-Backup" (konsistente SQLite-Kopie) und CSV-Exporte.

## Ablauf am Veranstaltungstag (Empfehlung)

1. Admin → Farben & Lose: Farben prüfen, Bulk-Generator (z. B. 1–200 für alle Farben).
2. Preise anlegen (Lagerplatz eintragen!), Hauptpreise ggf. fest zuweisen (Verteilung → Feste Zuweisung).
3. Verteilung → Zufallsverteilung (Vorschau zeigt Gewinnchance und Nieten).
4. Testlauf am Stand, danach Einstellungen → „Testdaten zurücksetzen" (2× bestätigen + Admin-PIN).
5. Beamer: `/display` im Browser öffnen, einmal klicken (Vollbild + Ton).
6. Gegen Ende: Übersicht → **Endspurt-Modus** einschalten (Banner läuft live auf dem Beamer).
7. Danach: Übersicht → **„Abschlussbericht erstellen (PDF)"** → im Druckdialog „Als PDF speichern".

## Demo-Version

Zum Ausprobieren oder Vorführen (z. B. bei der Schulleitung) – eigener Datenordner `demo-data/`, echte Daten bleiben unberührt:

```bash
npm run demo              # http://localhost:3001  (Stand-PIN 1357, Admin-PIN 246810)
npm run demo -- --reset   # Demo-Daten neu erzeugen
```

Die Demo enthält 4 Farben × 100 Lose, 13 Preise mit Sponsoren, Preis-Tags und Sortier-Zonen sowie 60 simulierte Einlösungen an Kasse 1–5. Alle Hauptpreise sind noch im Topf (Rot 77 = E-Bike). Die PINs stehen im Demo-Modus auf der Anmeldeseite – **nie mit `DEMO=1` produktiv betreiben**. Im Admin gibt es außerdem Einstellungen → Gefahrenzone → „Demo-Daten laden" (ersetzt alle Daten).

## Los-Verkauf, Glücksrad, Soundboard, Live-Check

- **Los-Verkauf am Handy:** `/verkauf` öffnen (Stand-PIN), Verkaufs-Kasse 1–9 wählen, über Teilen → „Zum Home-Bildschirm" als Vollbild-App. Pakete/Staffelpreise unter Admin → Einstellungen → „Los-Verkauf: Pakete". Preise rechnet immer der Server. Storno am Handy 10 s per Knopf (serverseitig bis 60 s), danach nur im Admin. Das Auge oben zeigt den Kassensturz des Geräts.
- **Modus pro Gerät:** In der Kassen-Auswahl oben „Preis-Ausgabe" oder „Los-Verkauf" tippen – das Gerät merkt sich den Modus.
- **Letzte Buchung rückgängig:** Nach „Ausgegeben" oder „Niete" erscheint am iPad 30 s lang unten ein Korrektur-Knopf. Jede Korrektur steht im Audit-Log und im Abschlussbericht.
- **Nieten-Glücksrad:** Knopf oben am Ausgabe-iPad. Segmente (Gewichtung, Bestand, Farbe) und „Nieten pro Dreh" im Admin → Einstellungen.
- **Geräte-Monitor:** Übersicht oben – grün = Signal in den letzten 30 s, rot = offline. Akku nur, wo der Browser ihn verrät (Chrome/Edge/Android). **Safari auf iPad/iPhone liefert keinen Akkustand** (Apple-Einschränkung), dort steht „k. A.".
- **Soundboard:** Übersicht → 4 Knöpfe, Ton kommt am Beamer-PC. Dort einmal „Audio aktivieren" klicken; Lautstärke/Stumm erscheinen unten links bei Mausbewegung. Die Töne werden im Browser erzeugt, es gibt keine Sound-Dateien.
- **QR-Schild:** Übersicht → „QR-Code-Schild drucken" (A4). Der QR-Code zeigt auf `/live` unter der Adresse, mit der du den Admin gerade geöffnet hast. Öffne den Admin deshalb über die Adresse, die auch Besucher-Handys erreichen.

## Stapel, Kasse, Musik, Status, Benachrichtigungen

- **Stapel (Ausgabe):** oben „Stapel“ antippen, Lose wie gewohnt eingeben (Enter legt sie in den Stapel), dann „Alle prüfen“. Danach kommt eine Liste mit allen Gewinnen und Lagerplätzen.
- **Wechselgeld-Kasse (Verkauf):** Kassen-Symbol oben. Startbestand eintragen, am Ende den gezählten Betrag eintragen, dann zeigt die App die Differenz. Übersicht aller Kassen im Admin unter „Verkauf“.
- **Musik (Beamer):** Admin › Übersicht › Musik. Dateien hochladen (mp3, m4a, ogg, wav), dann vom Handy aus abspielen, pausieren und die Lautstärke regeln. Am Beamer einmal „Audio aktivieren“ klicken. Die Dateien liegen in `data/music`.
- **Countdown:** Admin › Übersicht › Beamer-Steuerung, Uhrzeit von heute. Läuft oben auf dem Beamer (Uhr des Beamer-PCs), pulsiert in den letzten 5 Minuten, verschwindet 20 Minuten nach Beginn.
- **Durchsage:** Admin › Übersicht, Text (max. 120 Zeichen) für 5–60 s groß mit Gong auf dem Beamer. Wartet, falls gerade eine Gewinn-Show läuft.
- **Abholung vergessen:** Gewinne, die seit 30 Minuten nicht abgeholt wurden, sind am iPad und im Losraum rot markiert und laufen auf dem Beamer als „Bitte am Stand abholen“ durch (keine geheimen Hauptpreise).
- **Beamer-Seiten:** Hauptseite, Glücksrad und Preistafel wechseln sich ab. Die Preistafel zeigt die Los-Pakete aus den Einstellungen samt Ersparnis gegenüber Einzellosen und ändert sich sofort mit. Unten bleibt auf jeder Zwischenseite ein Hauptpreis stehen. Takt, Seiten und „jetzt zeigen“: Admin › Übersicht › Beamer-Steuerung.
- **Server-Status:** `/status` (Admin): Laufzeit, Last, Speicher, Plattenplatz, Geräte, letzte Fehler. Aktualisiert sich alle 10 s.
- **Benachrichtigungen aufs Handy:** auf `/status` einrichten. Am einfachsten mit der App **ntfy**: ein Thema mit schwer zu ratendem Namen abonnieren und `https://ntfy.sh/<thema>` eintragen. Alternativ Telegram-Bot-Token und Chat-ID. Gemeldet werden Hauptpreis, Gerät offline (> 90 s), Akku < 15 % und Server-Fehler.
- **Testlauf-Simulator:** spielt ein Fest im Zeitraffer nach. **Schreibt echte Daten**, also vorher ein DB-Backup ziehen und es danach wieder einspielen:
  ```powershell
  node scripts/simulate.mjs --url http://localhost:3001 --pin 1357 --visitors 200 --minutes 10
  ```
  Für den echten Server kommt `--force` dazu, aber nur vor dem Fest.

## Windows-App

Im Ordner `desktop/` liegt eine Windows-App (Electron). Sie öffnet die Tombola in einem eigenen Fenster, ohne Browser.
- Strg+1 bis Strg+5 wechseln zwischen Admin, Ausgabe, Verkauf, Losraum und Status. Beim Start öffnet sich der zuletzt benutzte Bereich.
- Strg+B öffnet den Beamer als eigenes Fenster, im Vollbild auf dem zweiten Bildschirm (Beamer). F11 schaltet Vollbild um.
- Musik und Töne laufen ohne „Audio aktivieren“.
- Die Server-Adresse steht unter Tombola › Server-Adresse (Standard: https://tombola.kotte-truenas.de).

Bauen und installieren (ohne Admin-Rechte):
```powershell
cd desktop; npm install; npm run package; npm run install-app
```

## Team-Konten (Kürzel + PIN)

- Admin → Einstellungen → **Team & Zugänge**: Namen eintragen (Komma oder eine pro Zeile), Kürzel (erste 3 Buchstaben) und 4-stellige PIN werden erzeugt. Mit `Name;Kürzel;PIN` pro Zeile lassen sich feste Werte übernehmen.
- Anmeldung: Kürzel + PIN auf `/login`. Jede Einlösung, Ausgabe, Korrektur, jeder Tausch und Verkauf wird mit der Person gespeichert (CSV Protokoll, CSV Verkäufe, Abschlussbericht, Aktivität in der Team-Tabelle).
- „Alle Zugänge (PDF)“ = Liste mit Unterschriftsspalte, „Ausschneide-Zettel (PDF)“ = 12 Zettel pro A4-Seite mit QR-Code zur Anmeldung. ✂ in einer Zeile druckt nur den Zettel dieser Person.
- „Neue PIN“ oder „Sperren“ meldet die Person sofort auf allen Geräten ab. Schalter **Nur persönliche Anmeldung** deaktiviert die gemeinsame Stand-PIN (Admin-PIN bleibt).

## Kassen, Vier-Augen-Check, Notfall-Tausch

- **Kasse 1–5:** Jedes iPad fragt beim ersten Start, welche Kasse es ist (oben rechts änderbar). Einlösungen und Ausgaben werden pro Kasse gezählt und im Abschlussbericht aufgeschlüsselt.
- **Hauptpreise in der Turnhalle** (Standard, abschaltbar auf `/forum` → Einstellungen): Am Stand, im Losraum, auf Beamer, Handys und in Benachrichtigungen steht nur „Hauptpreis“, der Server gibt den Preis dort nicht heraus. Am iPad werden Name und Klasse eingetragen, das Los geht zurück an den Gewinner. Auf `/forum` liest die Standleitung vor, löst auf dem Beamer auf (ohne Namen) und hakt die Übergabe ab. Nicht eingelöste Hauptpreis-Lose stehen dort mit Nummer. Am iPad wird gefragt, ob der Name vorgelesen werden darf (sonst nur die Losnummer), und es gibt einen Gewinner-Zettel ohne Preis (`/slip?id=…`, leer zum Vorab-Drucken: `/slip`). „Auf dem Beamer zeigen“ spielt erst 3 s Trommelwirbel, dann kommt der Preis. Danach „Alle Namen und Klassen löschen“; DB-Backups von vorher enthalten die Namen weiterhin.
- **Hauptpreis-Check** (nur bei ausgeschalteter Geheimhaltung): Für Kategorien mit Haken „4-Augen" (Einstellungen → Kategorien; Hauptpreis ist vorbelegt) ist „Preis übergeben (Abhaken)" gesperrt, bis die Standleitung am iPad die **Admin-PIN** eingibt. Die Freigabe wird mit Zeit und Kasse protokolliert.
- **Preis tauschen (Notfall):** Auf dem Gewinn-Bildschirm, Admin-PIN nötig. Zeigt freie Preise derselben Kategorie (optional alle). Der alte Preis wird als „fehlend / zu prüfen" markiert und im Audit-Log festgehalten. Taucht er wieder auf: Preise → „1× wiedergefunden".
- **Preis-Tag:** Etikett-Kürzel je Preis (z. B. `H-07`), wird am Stand neben der Sortier-Zone (Lagerplatz) groß angezeigt.

Datenbank-Änderungen laufen als Migration beim Start (`PRAGMA user_version`); vorher legt die App automatisch eine Sicherung `pre-migration-v…db` im Datenordner an.

Tastatur am Stand: Buchstabe auf dem Farbfeld = Farbe, Ziffern, Enter. Ein Barcode-Scanner, der z. B. `R123⏎` sendet, funktioniert damit direkt.

## iPad am Stand

- In Safari `http://<CT-IP>:3000/stand` öffnen → Teilen → **Zum Home-Bildschirm**. Dann startet die Tombola als Vollbild-App ohne Safari-Leisten.
- Die iPad-Tastatur klappt am Stand und beim PIN nie auf: Eingabe läuft über das eigene Ziffernfeld. Eine Hardware-Tastatur (Magic Keyboard) funktioniert trotzdem: Buchstabe = Farbe, Ziffern, Enter.
- Der Bildschirm bleibt wach, solange Ausgabe oder Beamer geöffnet sind (iPadOS ≥ 16.4).
- Ton: Der **Stummschalter/Fokus-Modus** des iPads schaltet auch die Tombola-Töne stumm.
- Der Admin-Knopf oben rechts am Stand fragt die Admin-PIN ab; „Zur Ausgabe" führt zurück.
- Empfehlung: Einstellungen → Bildschirmzeit/Bedienungshilfen → **Geführter Zugriff**, damit Helfer die App nicht verlassen.

## Lokal entwickeln (Windows)

```powershell
npm install; $env:ADMIN_PIN='<eigene-PIN>'; $env:STAND_PIN='<eigene-PIN>'; npm run dev
```
Daten landen in `./data`.
