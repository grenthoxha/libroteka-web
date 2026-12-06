# Libroteka — Biblioteka & Kërkimi PDF (PC + Android + GitHub DB)

Aplikacion web (PWA) i shpejtë dhe pa nevojë për build (`zero-build`) ku mund të:
- **Ngarkosh libra PDF** nga kompjuteri ose telefoni Android (drag & drop ose zgjedhje skedari).
- **Lexosh librat** në dy mënyra: **Pamja PDF** (me zoom, swipe me gisht në Android dhe highlight mbi tekst) dhe **Pamja Tekst** (e përshtatshme për ekranin e telefonit me madhësi shkrimi dhe tema *Dritë / Sepia / Natë*).
- **Kërkosh në të gjithë librat njëkohësisht** ose **brenda një libri specifik** (me mbështetje fleksibël për shkronjat shqipe `ë` / `ç`, kontekst të nënvizuar dhe kalim direkt në faqen e saktë).
- **Përdorësh GitHub-in si databazë** (repository publik ose privat) për sinkronizim automatik mes PC-së dhe telefonit Android, me ruajtje offline (IndexedDB).

---

## 1. Hapja lokale në kompjuter (Windows)

Kliko dy herë mbi `start.bat`, ose hap terminalin në këtë dosje dhe ekzekuto:

```bash
python -m http.server 8080 --bind 0.0.0.0
```

Pastaj hap në shfletues: `http://localhost:8080`
*(Nëse telefoni Android është në të njëjtin Wi-Fi, mund ta hapësh edhe nga telefoni duke përdorur IP-në lokale të kompjuterit, p.sh. `http://192.168.1.x:8080`.)*

---

## 2. Publikimi falas në GitHub Pages (për ta hapur nga Android kudo!)

Meqenëse aplikacioni nuk ka nevojë për Node.js apo build, publikimi merr vetëm 2 minuta:

1. Krijo një repository të ri publik në GitHub (p.sh. `libroteka-app`).
2. Ngarko të gjithë skedarët e kësaj dosjeje në atë repository (mund t'i bësh drag & drop direkt te **Add file → Upload files** në GitHub.com).
3. Shko te **Settings → Pages → Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: **main** / `/ (root)` → kliko **Save**.
4. Pas ~1 minute aplikacioni do të jetë live te `https://EMRI-YT.github.io/libroteka-app/`.
5. **Instaloje si aplikacion në Android:** Hape linkun në Chrome në telefonin Android → menuja `⋮` → **Add to Home screen / Install app**.

---

## 3. Lidhja e GitHub si Databazë për Librat e tu

Rekomandohet të krijosh një repository **PRIVAT** veçmas për librat e tu (p.sh. `librat-e-mi-db`):

1. Krijo një **Personal Access Token** në GitHub:
   - Shko te **GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - Te **Repository access**, zgjidh **Only select repositories** dhe selekto `librat-e-mi-db`.
   - Te **Repository permissions → Contents**, zgjidh **Read and write**.
   - Kopjo tokenin e gjeneruar.
2. Hap aplikacionin **Libroteka** → skeda **GitHub Databaza** → vendos:
   - **GitHub Username / Owner**
   - **Emri i Repository-t** (`librat-e-mi-db`)
   - **Branch** (`main`)
   - **Personal Access Token**
3. Kliko **Ruaj, Testo & Sinkronizo**.

### Si ruhen të dhënat në GitHub?
- `library/index.json` — Katalogu i librave, kopertinat e vogla, faqja ku ke mbetur dhe faqerojtësit.
- `library/texts/<id>.json` — Teksti i nxjerrë faqe-për-faqe (disa KB), që telefoni Android të mund të kërkojë menjëherë në **të gjithë librat** pa shkarkuar qindra MB PDF.
- `library/pdfs/<id>.pdf` — Skedari PDF (shkarkohet në telefon vetëm kur hap atë libër dhe ruhet në cache offline).
