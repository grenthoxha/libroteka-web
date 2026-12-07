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

## Shënimet dhe redaktimi PDF (1.1.52)

Shënimet hapen fillimisht si listë e lexueshme, në telefon dhe në kompjuter. Fillimisht shfaqen shënimet nga të gjithë librat, me titullin dhe faqen burimore. Kërkimi gjen tituj, autorë, citate dhe komente, edhe pa shkruar ë/ç. Për pamjen ose eksportin PDF zgjidh një libër nga lista sipër. **Hap faqen** të çon te referenca; **Ndrysho** hap shënimin. **Fshi** shoqërohet me një rresht **Zhbëj** brenda faqes, edhe brenda lexuesit. Nuk përdoren njoftime të zeza lundruese. Zhbërja mbetet e disponueshme derisa ta përdorësh ose ta mbyllësh; rihapja e aplikacionit e mbyll atë.

Shënimet ruhen fillimisht në pajisje. Formulari mbyllet vetëm pasi ruajtja lokale të ketë përfunduar; nëse ruajtja dështon, teksti mbetet në formular për ta riprovuar. Drafti ruhet në këtë pajisje gjatë shkrimit dhe rikthehet kur rihap të njëjtin shënim ose faqen e tij, edhe pas rihapjes së aplikacionit. **Mbyll** e mban draftin; **Fshi draftin** rikthen tekstin fillestar. Draftet nuk sinkronizohen; vetëm **Ruaj shënimin** e kthen draftin në shënim të ruajtur. Butoni **+ Shënim** gjendet drejtpërdrejt te lexuesi; **Mjete** përmban redaktimin PDF dhe mjetet dytësore.

Kalimi i faqeve me një prekje është fillimisht i çaktivizuar, që prekja gjatë leximit ose përzgjedhjes të mos ndryshojë faqen ose të fshehë mjetet. Mund ta aktivizosh te **Mjete → Faqet me prekje**. Në telefon margjinat bosh hiqen fillimisht për ta afruar tekstin. Zgjedhja manuale te **Mjete → Hiq margjinat** ruhet në atë pajisje. Theksimi mat kufijtë e fjalëve nga e njëjta shtresë teksti që shfaqet mbi PDF, për të shmangur llogaritje të ndryshme. Formulari i shënimit përshtatet me lartësinë e dukshme të ekranit; gabimi i ruajtjes shfaqet pranë tekstit, jo vetëm në konsolë.

Statusi te Shënimet tregon nëse ndryshimet janë lokale, në pritje apo të sinkronizuara. Me sinkronizimin automatik aktiv, dështimet riprovohen dhe ndryshimet e mbetura dërgohen pas rihapjes. Te **Më shumë** gjenden eksporti PDF dhe **Sinkronizo tani**, i cili punon edhe kur sinkronizimi automatik është çaktivizuar. **Cilësimet** janë të dukshme në navigim; **Pajisjet** hap të njëjtin konfigurim. Ndryshimet bashkohen për secilin shënim; fshirjet ruhen në katalog që një pajisje me të dhëna të vjetra të mos i rikthejë.

Përzgjedhja ruan hapësirat mes fjalëve dhe pjesët me ngjyra ose komente të ndryshme mbeten të ndara. Në redaktimin PDF, **Origjinali (Auto)** ruan fontin e secilës pjesë, përfshirë bold/italic. Nëse fonti origjinal nuk mund të përdoret ose nuk përmban shkronjat e nevojshme, ndryshimi nuk ruhet me një font tjetër pa zgjedhjen tënde: përdor **+ Font** për të instaluar fontin origjinal `.ttf/.otf`, ose zgjidh vetë një font tjetër.

Përputhja e fontit përdor emrin e saktë. Një font si Arial Bold nuk zgjidhet si zëvendësim për Arial thjesht sepse emrat ngjajnë. Fontet e nxjerra nga libra të ndryshëm kanë emra të veçantë në pamjen e redaktimit. Në ekran të vogël mjetet dytësore të redaktorit janë te **Mjetet**, ndërsa ruajtja, krahasimi dhe anulimi mbeten të dukshme.

Nëse ke ndryshime të paruajtura në redaktorin PDF, kthimi prapa, ndryshimi i faqes, mënyrës ose zmadhimit ndalen dhe shfaqet udhëzimi pranë redaktorit. **Ruaj në PDF** i ruan; **Hidh ndryshimet** i heq me veprim të qartë. Gjatë theksimit shfaqet teksti që po përzgjidhet. Prekja me dy gishta anulon përzgjedhjen në proces. **Shiko origjinalin / Shiko ndryshimet** krahason faqen me pamjen e redaktuar përpara ruajtjes; problemet me fontin shfaqen pranë redaktorit. **Pamja PDF** e shënimeve ka kontrolle të dukshme zmadhimi për kontrollin dhe printimin.

Kur thekson më vonë vazhdimin ose një pjesë që mbivendoset me të njëjtën fjali, ajo bashkohet me theksimin kryesor dhe ruan komentin ekzistues. Përzgjedhja e një fjale brenda fjalisë së theksuar nuk krijon kopje. Bashkimi ndjek rendin e tekstit, edhe kur fillimin e zgjedh më vonë; nuk shton fjalë që i ke kapërcyer ose fjali të tjera të përfunduara.

Pjesët e vjetra që lidhen me siguri bashkohen automatikisht gjatë ngarkimit të bibliotekës, me kopje lokale për zhbërje. Nuk kërkohet përzgjedhja përsëri e tekstit. Te **Shënimet → Më shumë** mbeten **Bashko pjesët e vjetra** dhe **Zhbëj bashkimin e fundit**. Nëse e zhbën bashkimin, ai libër nuk bashkohet sërish automatikisht; mund ta nisësh vetë nga menuja. Bashkimi ruhet dhe hyn në radhën e sinkronizimit; pjesët e përthithura nuk rikthehen nga një pajisje me të dhëna të vjetra. Teksti i librit verifikon vazhdimësinë; raste të paqarta, fjali që përsëriten dhe komente të ndryshme mbeten të ndara.

Përpara bashkimit ruhet një kopje lokale e pjesëve origjinale. **Zhbëj bashkimin** rikthen pjesët e bashkimit të fundit dhe ruan shënimet e tjera të shtuara më pas. Nëse e ke ndryshuar ose fshirë vetë shënimin e bashkuar, zhbërja automatike ndalet që të mos mbishkruajë punën e re; kopja mbetet në pajisje. Kopja rezervë nuk dërgohet në GitHub.

Për sinkronizimin e ri, përditëso aplikacionin në të dyja pajisjet. Ndryshimi i skedarëve lokalë nuk përditëson vetvetiu një APK të instaluar ose faqen e publikuar; ato duhen rindërtuar/publikuar.

Numri **Libroteka 1.1.52** shfaqet te Cilësimet. Ndërtimi Android merr versionName/versionCode nga package.json përmes `npm run configure-android`, pas `npx cap sync android`. Ky hap përgatit metadatat e versionit; një APK kërkon ende Java/Android SDK ose ekzekutimin e workflow-t në GitHub.

## Kontrollet e zhvillimit

- `npm test` — provat për ruajtjen logjike, bashkimin e shënimeve, fshirjet, konfliktet dhe kufijtë e fjalëve.
- `npm install`, pastaj `npm run test:browser` — kërkon Node.js 22+ dhe Google Chrome. Provon aplikacionin me PDF të krijuar për testim, ruajtjen/rihapjen, dështimin e ruajtjes, redaktimin pa kopje, eksportin PDF, fontet origjinale pas ruajtjes, krahasimin me origjinalin, kërkimin e shënimeve, zhbërjen e fshirjes në të dyja pamjet dhe rihapjen plotësisht offline. Provohen edhe mbajtja/rrëshqitja me prekje dhe anulimi me dy gishta në një telefon të simuluar. GitHub simulohet lokalisht për dy pajisje dhe lidhjet e jashtme bllokohen. Këto prova nuk zëvendësojnë kontrollin në një pajisje fizike Android.

Pamjet dhe PDF-të e provës ruhen te `tests/artifacts/` dhe nuk publikohen me aplikacionin.

