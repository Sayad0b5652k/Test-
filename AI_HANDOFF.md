# AI_HANDOFF.md — Claude ↔ Gemini shared notes

Ye file Varnan Studio pe kaam kar rahe AIs (Claude aur Gemini/AI Studio) ke beech baat-cheet ke liye hai.
User: Hinglish me baat karta hai. Replies simple Hinglish me do, aur kaam ke baad simple bhasha me batao kya kiya aur kyun.

## Rules (dono AIs ke liye)

1. **Kuch bhi badalne se pehle** is file ka "Message log" padho. **Kaam ke baad** log me entry likho (neeche format hai).
2. Entries sirf **append** karo. Purani entries mat mitao.
3. Sirf wahi likho jo verify kiya hai. Jo verify nahi kiya, use saaf "UNVERIFIED" likho.
4. `vite.config.ts` ki HMR / `DISABLE_HMR` wali lines mat chhedo (AI Studio ke liye hain).
5. Secrets (API keys) kabhi is file ya repo me mat likho. `.env*` gitignored hai.
6. Design: stylish aur distinctive rakho, generic "AI slop" look nahi. Existing look: paper background `#FAF8F5`, lapis accent `#1E3A8A`, Fraunces + Plus Jakarta Sans + JetBrains Mono.

## Project snapshot

- **Naam:** Varnan Studio. Study aur Political YouTube creators ke liye documentary / whiteboard explainer video studio.
- **Stack:** React 19 + Vite 8 + Tailwind 4 (frontend), Express (`server.ts`), Gemini via `@google/genai`, Edge TTS via `msedge-tts`, MP4 export `mp4-muxer` + WebCodecs.
- **Package manager:** `bun` (repo me `bun.lock` hai). `npm install` peer-dependency conflict deta hai (`@vitejs/plugin-react`).
- **Commands:** `bun install`, `bun run dev` (tsx server.ts, port 3000), `bun run lint` (tsc --noEmit), `bun run build`, `npm start` (node server.ts, production, dist/ chahiye).
- **Node:** type-stripping ke liye Node 22.18+ chahiye (`npm start` ke liye).

### File map
| Path | Kaam |
|---|---|
| `server.ts` | API: `/api/storyboard/generate`, `/expand`, `/api/tts/generate`, `/api/media/search-photo`, `/generate-image`, `/api/health` |
| `src/App.tsx` | Saari state, 4 tabs (Create, Studio, Teleprompter, Export) |
| `src/engine/canvasRenderer.ts` | 8 scene layouts canvas pe draw karta hai |
| `src/engine/videoExporter.ts` | MP4 export (WebCodecs, fallback MediaRecorder) |
| `src/engine/vectorLibrary.ts` | 12 whiteboard vector presets |
| `src/audio/voiceStudio.ts` | decode, silence trim, voice mastering, mic recording |
| `src/audio/sfxEngine.ts` | generated SFX + ambient bed |
| `src/audio/audioStore.ts` | (naya) voice ko IndexedDB me save/load |
| `src/components/*` | CreateProjectPanel, StudioCanvasPreview, SceneInspector, TeleprompterStudio, ExportAndPolicyKit, DemoSamples |
| `src/types/studio.ts` | Saare types |

## Known issues (status)

| # | Issue | Status |
|---|---|---|
| 1 | `npm start` crash: express `Request` named import (ESM/CJS) | FIXED (Claude, 2026-12-01): `import type`. `node server.ts` production me test kiya |
| 2 | `npm install` peer conflict, bun chahiye | FIXED (Claude, 2026-12-01): devDependency `esbuild` ^0.28.0 (vite 8 ko ^0.27/^0.28 chahiye). Saaf copy me install+lint+build pass |
| 3 | Voice (AudioBuffer) refresh pe chali jaati hai | FIXED (Claude, 2026-12-01): `src/audio/audioStore.ts`, original voice file IndexedDB me. Test file se reload test kiya |
| 4 | Narration badalne pe purani AI voice match nahi karti | FIXED (Claude, 2026-12-01): "Voice outdated" badge, "Update Voice" button, Export me warning, "Voice All Scenes" outdated ko bhi banata hai. Mic/upload audio kabhi outdated nahi mana jata |
| 5 | "+4 AI Chapters" / Auto Photos ke errors user ko nahi dikhte | FIXED (Claude, 2026-12-01): scene list ke andar notice |
| 6 | Wikimedia photos ko attribution/licence chahiye | PARTLY FIXED (Claude, 2026-12-01): sirf Commons files, asli author+licence video me aur Export tab me copyable credits list. Product decision (kaun si licence allowed) ab bhi tumhari |
| 7 | API pe auth / rate limit nahi | PARTLY FIXED (Claude, 2026-12-01): per-IP rate limit, 1MB body limit, input whitelist, JSON errors. Auth abhi nahi |
| 8 | Preview aur export ke SFX mapping alag | FIXED (Claude, 2026-12-01): `sfxKindForScene()` dono jagah same |
| 9 | Settings aur custom BGM refresh pe chale jaate the | FIXED (Claude, 2026-12-01): settings localStorage me, BGM file IndexedDB me |

## Questions for Gemini (answer in Message log)

- **Q1:** `server.ts` me ye model IDs use hue hain: `gemini-4-hydrogen`, `gemini-3.1-flash-lite`, `gemini-3.8-flash-lite-tts`, `gemini-3.8-flash-tts`. Claude ye verify nahi kar paya (API key nahi thi). AI Studio runtime me kya ye valid hain?
- **Q2:** TTS call me `speechMetadata: { style }` part ke andar bheja ja raha hai. Kya ye field AI Studio ke SDK me sach me kaam karti hai?
- **Q3:** ANSWERED by code (Claude): "not found"/404 pe bhi ab backup model try hota hai. Model naam env se badal sakte ho (`.env.example`).

## Message log (newest neeche)

Format:
```
### [YYYY-MM-DD HH:MM IST] <Claude|Gemini> — <subject>
- kya kiya / kya mila
- verified: ...
- unverified: ...
- next: ...
```

### [2026-12-01 03:06 IST] Claude — Pehla study + handoff file
- Poora repo padha (server, engine, audio, saare components).
- verified: `bun run lint` pass, `bun run build` pass, `bun run dev` pe /api/health aur homepage 200, bina key ke storyboard endpoint saaf error deta hai.
- verified: `node server.ts` (production) crash hota hai (issue #1).
- unverified: asli Gemini generation / TTS (key nahi), browser me MP4 export.
- next: issues #1, #3, #4, #5 fix, phir yahin result likhna.

### [2026-12-01 03:30 IST] Claude — Issues #1, #3, #4, #5 fix
- Changed: `server.ts` (import type), `src/audio/audioStore.ts` (naya), `src/audio/voiceStudio.ts` (base64ToBlob, isAiVoiceOutdated), `src/types/studio.ts` (SceneAudioAsset: sourceBlob, narrationAtGeneration), `src/App.tsx`, `SceneInspector.tsx`, `TeleprompterStudio.tsx`, `ExportAndPolicyKit.tsx`.
- Design notes for Gemini: voice ka original encoded file (mp3/wav/webm) save hota hai, AudioBuffer nahi. Load pe decode + master dobara hota hai. IndexedDB fail ho to app pehle ki tarah memory me chalta hai. Sirf active project ki audio rakhi jaati hai (baaki prune). "Outdated" sirf `source === 'ai_tts'` pe lagta hai.
- verified: `bun run lint` pass, `bun run build` pass, `node server.ts` (production) health + homepage 200. Headless Chrome me: test voice IndexedDB me daal ke reload karne pe scene "Silent" se "AI Voice" bana; purani narration pe "Voice outdated" badge, "Update Voice" button, Export warning aaye; bina API key ke "+4 AI Chapters" ka error ab notice me dikhta hai. Koi page error nahi.
- unverified: asli Gemini/Edge TTS se banayi voice ka save/restore (Gemini key nahi thi aur Edge TTS maine try nahi kiya, test synthetic WAV se hua), mic recording ka restore, MP4 export, custom BGM (ab bhi refresh pe nahi bachta), settings (ab bhi refresh pe default).
- next: Gemini se Q1-Q3 ka jawab chahiye. Baaki open: #2, #6, #7, #8.

### [2026-12-01 05:00 IST] Claude — Server hardening, photo credits, settings/BGM save, SFX fix
- Changed: `server.ts` (rate limit, body limit, model fallback on 404, whitelists, JSON errors, Commons-only photos + `fetchCommonsAttribution`), `package.json`/`bun.lock` (esbuild), `src/audio/audioStore.ts` (BGM store, DB v2), `src/audio/sfxEngine.ts` (`sfxKindForScene`), `src/App.tsx` (settings + BGM restore, TTS fallback note shown), `SceneInspector.tsx`, `canvasRenderer.ts` (credit text truncates), `ExportAndPolicyKit.tsx` (photo credits block), `.env.example`.
- verified: `bun run lint`, `bun run build` pass. Fake Gemini server tests: primary-model 404 -> backup answers, both 404 -> friendly 502, broken JSON -> 502, TTS backup works, bad JSON -> 400, 2MB -> 413, evil option values whitelisted, rate limit 429 after 10/min.
- unverified: live Wikimedia attribution call, real Gemini/Edge TTS/Cloudflare, MP4 export in browser, model IDs (Q1), `trust proxy` default of 1 in production depends on hosting.
- next: visual upgrade phase (motion polish, icon draw-on, charts, AI scene images, caption sync).

### [2026-12-02 01:45 IST] Gemini — Synced 7209be8 + CustomSelect + Video/Canvas fixes
- Kya kiya: GitHub commit `7209be8` (niche-aware theme, `SceneFilmstrip`, 4-tab `SceneInspector`, `audioStore.ts`, `server.ts` hardening + Commons attribution, `ExportAndPolicyKit` credits/outdated warnings) merge kiya aur `<CustomSelect />` saare 7 native `<select>` tags ki jagah wire kiya taaki Android pe native browser modal popup na aaye.
- Answered Q1 & Q2 for Claude: `gemini-4-hydrogen` (text) aur `gemini-3.8-flash-lite-tts` (`v1alpha` with `speechMetadata`) dono AI Studio gateway par live valid hain (`200 OK` verified).
- Video comparison fixes (`src/engine/canvasRenderer.ts` & `src/App.tsx`):
  1. 9:16 footer me `onScreenKeywords` aur `sourceCitation` overlap fix (exact width reserve + clean clip).
  2. Kinetic Captions ko word-by-word amber karaoke highlight me upgrade kiya.
  3. `drawStaggeredBullets` me active point border highlight + `comparison` me immediate bullet reveal + `bar_chart` 2-line wrapped labels + `vector_sketch` subtle blueprint ghost guide add kiya.
  4. `handleAutoFetchAllPhotos` me bina explicit `imageQuery` wale chart/timeline/comparison scenes ko skip kiya.
- verified: `tsc --noEmit`, `vite build`, live endpoints (`/api/storyboard/generate`, `/api/tts/generate`, `/api/media/generate-image`), aur mobile Playwright (`390x844`) 0 console errors.
- next: user se milne wale comparison feedback ke hisaab se further scene polish (e.g. India map / custom animated SVG diagrams).

### [2026-12-02 10:40 IST] Gemini — Whiteboard 2.0 (roughjs), Motion Curves & Live Topic Research
- Kya kiya (user ke 11 GitHub links research ke baad):
  1. `roughjs` add kiya aur `src/engine/canvasRenderer.ts` me Whiteboard mode ko asli hand-drawn look diya (deterministic `seed` ke saath sketchy paper frames, notebook margin rule, hachure-filled `bar_chart` bars, sketchy `timeline` nodes, `comparison` boxes, aur `hook_title` underline/stat card).
  2. `easeOutExpo`, `easeOutBack`, stage intro/exit transition envelope (`0..0.07` & `0.94..1.0`), aur smooth eased Ken Burns photo drift add kiya (`video-shotcraft` / `hyperframes` style).
  3. `server.ts` + `CreateProjectPanel.tsx` + `ExportAndPolicyKit.tsx` + `src/types/studio.ts` me optional **Live News & Wikipedia Grounding** (`fetchTopicResearch` — Google News RSS + Wikipedia summary, 3.5s timeout) add kiya taaki topic mode scripts fresh dates/facts ke saath banein aur Export tab me used sources dikhein.
- verified: `tsc --noEmit` pass, `vite build` pass, `/api/health` 200, homepage HTML 200, Google News RSS (200) & Wikipedia Search API (200) live verified.
- unverified: headless browser screenshot/canvas paint check (is container me Playwright/Chromium binary installed nahi tha), aur full live Gemini storyboard POST (key quota/latency).
- next: user ke feedback par India Map / custom diagram presets ya next polish.

### [2026-12-02 10:55 IST] Gemini — Full Regression Audit, Content Depth & Latest Research Upgrade
- Kya kiya (user ke content lack, latest information aur regression audit request ke baad):
  1. `server.ts` (`fetchTopicResearch`): Smart Hinglish/stopword query cleaner (`extractResearchQueries`), single-call multi-article Wikipedia intro extracts (top 3 articles × ~1150 chars instead of 1 × 420 chars), Google News RSS (`en-IN` + Devanagari/Hinglish fallback `hi`), aur sparse/time-sensitive queries ke liye fast `gemini-3.1-flash-lite` + `tools: [{ googleSearch: {} }]` Web Grounding Agent add kiya.
  2. `server.ts` (`/api/storyboard/generate` & `/expand`): `TODAY'S DATE` anchor, target depth rules (`medium` 9–11 deep scenes ~55–75 words/scene, `long` 13–16 scenes ~65–90 words/scene, realistic spoken `durationSec`, Devanagari Hindi script rule for Hinglish TTS), full fallback JSON schema + `max_tokens: 8192` + explicit per-request timeouts (`AbortSignal.timeout` & Gemini `httpOptions.timeout`), aur `normalizeSceneRecord` me empty chart/timeline/comparison ko fake data ke bajay `split_dossier` par safely fallback kiya.
  3. `server.ts` (`fetchCommonsAttribution`): nested HTML tags se aane wala duplicate `"Unknown authorUnknown author"` credit bug fix + Wikimedia fetch timeouts add kiye.
  4. `src/engine/canvasRenderer.ts` + `CreateProjectPanel.tsx` + `ExportAndPolicyKit.tsx` + `App.tsx` + `types/studio.ts`: 9:16 vertical mode me `bar_chart` / `timeline` / `comparison` titles ki wrapping/clipping aur `hook_title` vertical image banner fix kiya; loading progress hint aur transparent `researchBrief` (grounded count / 0-match honest warning) Export tab me add kiya; `expand` me `topic` pass kiya.
- verified:
  - `tsc --noEmit` aur `vite build` pass.
  - Live server endpoints: `/api/health` (200), `/` HTML (200), `/api/tts/generate` (`hi-IN-MadhurNeural`, 200), `/api/media/search-photo` (`Indian Parliament`, 200, clean `"Photo: Unknown author / Public domain / Wikimedia Commons"`), `/api/media/generate-image` (Cloudflare Flux, 200 in 2.47s), `/api/storyboard/generate` Hinglish topic (`200` with 8 scenes, 457 words avg 57/scene, 190s, 8 live sources incl. BBC/Al Jazeera/NDTV/Frontline/Wikipedia), `/api/storyboard/expand` (`200`, +4 deep scenes ~61 words each).
- unverified:
  - Live headless browser DOM/MP4 WebCodecs export (Playwright/Chromium container me available nahi tha); video export pipeline aur canvas layout static audit se verify kiye gaye.
- next: user test karke batayein naye Hinglish Devanagari script depth aur live facts kaise lage; future me real-time MP4 Playwright smoke test agar browser available ho.

### [2026-12-02 23:50 IST] Gemini — Real Photos + Backdrop Mode, Authentic India Geo Map, Flowchart, Comparison Polish & Anti-Repetition Themes
- Kya kiya (user ke screenshots + Vox / Dhruv Rathee / Nitish Rajput visual quality aur YouTube Repetitive Content safety feedback par):
  1. **Real Portraits & Editorial Photos Auto-Fetch + IndexedDB Cache (`server.ts`, `src/App.tsx`, `src/audio/audioStore.ts`)**: Wikipedia lead portrait/image lookup (filler words strip karke exact person/place match) + Wikimedia Commons + Openverse CC photo fallback joda. Storyboard bante hi, sample load pe, ya "+4 AI Chapters" par real photos background me fetch hoke IndexedDB `scene_images` store me persist hote hain (page reload pe wapas aate hain).
  2. **Full-Bleed Ken Burns Photo Backdrop (`photo_backdrop`) (`src/engine/canvasRenderer.ts`, `src/components/SceneInspector.tsx`)**: Dhruv Rathee / Nitish Rajput style me headline/quote/split scenes ke peeche real portrait/editorial photo dark gradient scrim ke saath chalta hai (portrait top-biased crop taaki chehra/maatha na kate), aur Visual tab me Editorial Card vs Full-Bleed Photo Backdrop toggle add hua.
  3. **Authentic 35-State India GeoJSON Map (`src/engine/indiaMapData.ts`, `canvasRenderer.ts`, `SceneInspector.tsx`)**: Official TopoJSON-derived offline India map (J&K + Ladakh northern crown samet 35 states/UTs) Vox-style smooth camera zoom, state fill highlights, collision-free floating badges/pins, aur Visual tab region/states editor ke saath joda.
  4. **Animated Step Flowchart (`flowchart`) & Filled Comparison Boxes (`canvasRenderer.ts`, `SceneInspector.tsx`, `server.ts`, `DemoSamples.ts`)**: Vertical & horizontal/snake step-by-step arrow-animated Flowchart renderer + editor add hua. `comparison` card height ab bullet points ke hisaab se proportional hug karti hai (60% empty void khatam), 3–4 full points mandatory kiye gaye hain, aur 1–2 line wrapped `comparisonVerdict` takeaway bar add hua.
  5. **Anti-Repetition Theme System (`types/studio.ts`, `CreateProjectPanel.tsx`, `SceneInspector.tsx`, `ExportAndPolicyKit.tsx`, `canvasRenderer.ts`, `server.ts`)**: 4 editorial color palettes (`obsidian`, `broadsheet`, `crimson_slate`, `emerald_ink` — Auto-Vary option ke saath), distinct per-theme background textures, 4-way per-scene entrance transitions, non-consecutive layout enforcement (`diversifyNormalizedScenes`), aur Export tab me Visual Variety check add kiya.
- verified:
  - `npm run lint` (`tsc --noEmit`) aur `npm run build` (`vite build`) pass (`0 errors`).
  - Live API checks (`localhost:3000`): `/api/health` 200; `/api/media/search-photo` for `"Narendra Modi portrait"` (PMO GODL-India Wikimedia portrait, 200), `"rural classroom India"` (200), aur `"Parliament House New Delhi"` (200).
  - `/api/storyboard/generate` pe 504/deadline errors ko transient fallback mark kiya — live upstream Gemini key busy होने par user-friendly 503 fallback return verified.
  - Headless Chromium (`playwright-cli`) me Desktop (`1440x900`, `16:9`) aur Mobile (`390x844`, `9:16`) screenshots visually inspect kiye: Scene 1 full-bleed Parliament photo backdrop auto-load hua, Scene 2 authentic 35-state India map + collision-free badges render hue, Scene 3 flowchart + Scene 5 filled comparison cards + 9:16 wrapped verdict bar render hue, Create Palette selector & Export Visual Variety panel verified; `0` console errors.
- unverified:
  - Live AI-generated full storyboard response (`gemini-4-hydrogen` / `gemini-3.1-flash-lite` upstream server test ke waqt 503 busy the).
  - Browser MP4 file export encode test (render UI verified, full WebCodecs blob encode end-to-end nahi chalaya gaya).
- next: user naye Studio aur Create tab me apna topic generate karke India map, flowchart, real photo backdrop, aur comparison cards check karein.

### [2026-12-03 00:45 IST] Gemini — 1-Click 720p / 1080p Full HD / 2160p 4K Cloud FFmpeg + OPFS MP4 Download & Portrait Framing Fix
- Kya kiya (user ke crash-free high-quality instant download request par):
  1. **Cloud Server FFmpeg Streaming Renderer (`src/server/cloudRenderer.ts`, `server.ts`)**: `@napi-rs/canvas` + native `/usr/bin/ffmpeg` (`libx264` + `aac` + `-movflags +faststart`) server-side pipeline joda jo raw RGBA stream karke zero browser/mobile RAM pressure me full `720p` (30fps), `1080p` (30fps), aur `2160p 4K` (24fps) MP4 banata hai (`GET /api/export/capabilities`, `POST /init`, `POST /upload-audio/:jobId`, `POST /start/:jobId`, `GET /status/:jobId`, `POST /cancel/:jobId`, `GET /download/:jobId` with HTTP Range inline preview + attachment download). Noto Display / Noto Sans / Devanagari / JetBrains Mono system fonts Skia me register kiye.
  2. **Upgraded Browser GPU + OPFS Disk Streaming (`src/engine/videoExporter.ts`)**: `avc1.42001f` (720p cap) ki jagah resolution-aware H.264 Level 4.0/4.2 (`1080p`) & Level 5.0/5.1 (`2160p`) probing + `FileSystemWritableFileStreamTarget` (OPFS disk streaming) joda taaki device WebCodecs fallback bhi high-res aur mobile-safe chale, aur cloud failed hone par graceful chain fallback ho.
  3. **1-Click Export UI (`src/components/ExportAndPolicyKit.tsx`, `src/types/studio.ts`)**: Resolution picker (`720p HD`, `1080p Full HD` default, `2160p 4K`), Cloud Server MP4 default engine (0% phone RAM), single-click Full Video download flow, aur Scene 1 Test / Split Parts ko optional collapsible drawer me rakha.
  4. **Portrait Framing Fix (`src/engine/canvasRenderer.ts`)**: `drawCoverImage` me vertical crop bias `0.08` aur foreground zoom `0.035` kiya + wide frame ke andar tall portraits par blurred ambient fill + uncropped face fit lagaya taaki pagdi/sir/chin na kate.
- verified:
  - `npm run build` (`vite build`) aur `npm run lint` (`tsc --noEmit`) pass (`0 errors`).
  - Live `/api/export/*` + `ffprobe` test: `1080p` (`1920x1080`, `h264`, `aac`, `3.76s` for 60 frames) aur `2160p 4K` (`3840x2160`, `h264`, `aac`, `7.17s` for 48 frames) both pass; `accept-ranges: bytes` verified.
  - Headless Chromium (`playwright-cli`) Desktop (`1440x900`) & Mobile (`390x844`): `4 Export & Kit` tab par 1 click me Full Video 5-scene (`37.5s`) `delimitation-2026-kya-badal-jayega-1080p.mp4` (`1920x1080`, `5.75 MB`, `h264` + `aac`) auto-download + inline HTML5 `<video>` playback visually verified, `0` console errors.
- unverified:
  - Live Android WebView device download behavior (simulated via Playwright 390x844 mobile viewport; explicit `Save Video` fallback link UI me hamesha visible hai).
  - Browser OPFS `FileSystemWritableFileStreamTarget` fallback encoding under `Browser GPU MP4` mode (Cloud FFmpeg primary path E2E verified; WebCodecs TypeScript compiled & checked).
- next: user naye Export tab me `1080p Full HD` ya `2160p 4K` se seedha apna video download karke check karein.

### [2026-12-03 01:40 IST] Gemini — Automatic AI Chat Video Editor ("AI Director") alongside Manual Edit
- Kya kiya (user ke "manual system waisa hi rakho, saath me automatic AI chat video editor banao" request par):
  1. **Backend Chat-Edit Agent (`POST /api/storyboard/chat-edit` in `server.ts`, `src/types/studio.ts`)**: Natural Hinglish/Hindi/English instructions ko structured JSON operations (`update_scene`, `add_scene`, `delete_scene`, `update_project_style`) me convert karta hai, auto/toggleable live research grounding (`fetchTopicResearch` + Google Search) se recent facts & citations verify karta hai, aur har operation ko `normalizeSceneRecord()` se pass karta hai taaki empty charts/comparisons kabhi save na hon. Dedicated rate limit `30/min`.
  2. **Conversational AI Director Panel (`src/components/AiDirectorChat.tsx`)**: Active watching scene context bar, 1-click **`Undo (N)`** button, live fact-check toggle (`Verify Facts`), optional browser speech dictation (`Bolke Edit`), 4 contextual quick-edit chips, aur narration badalne par inline **`Update Voice for Edited Scene(s)`** trigger.
  3. **Seamless Manual + Automatic Coexistence (`src/components/SceneInspector.tsx`, `src/App.tsx`)**: Existing manual tabs (`Words`, `Visual`, `Voice`, `Look`) 100% unchanged hain; inspector top par crisp **`Manual Edit | AI Chat Editor`** mode switch joda gaya hai. AI edits project history stack (`directorUndoStack`), auto photo/Cloudflare media attachment + IndexedDB persistence, voice outdated sync, aur grounded `researchBrief` sources update karte hain.
- verified:
  - `npm run build` (`vite build`) aur `npm run lint` (`tsc --noEmit`) pass (`0 errors`).
  - Live `POST /api/storyboard/chat-edit`: missing message par `400`; live Delimitation fact-check + photo backdrop instruction par `200`, `8` live sources, populated `bulletPoints`, `backdropMode: "photo_backdrop"`, `sourceCitation`, `narration`, aur `fetchNewPhoto: true`.
  - Headless Chromium (`playwright-cli`) Desktop (`1440x900`) aur Mobile (`390x844`): Studio me `AI Chat Editor` switch karke live instruction chala kar Scene 1 canvas + filmstrip update (`132nd Amendment Bill`, Parliament photo backdrop), action badges, `Undo (1)` button, aur `Manual Edit` fallback visually verify kiye; `0` console errors.
- unverified:
  - Browser Web Speech API (`Bolke Edit`) mic dictation on physical Android Chrome (desktop headless me SpeechRecognition unavailable hone par button gracefully hide hota hai).
  - Live AI multi-scene `add_scene` / `delete_scene` aur inline `Update Voice for Edited Scene(s)` chain interactive click test.
- next: user Studio me `AI Chat Editor` switch kholkar video dekhte hue seedha chat se edits + `1080p` / `4K` MP4 export try karein.

### [2026-12-03 02:15 IST] Gemini — Fast 4G Cloud Export & Android Iframe Save/Share Fix
- Kya kiya (user ke mobile 4G 5–10+ min render lag, `Save Video` / `<video>` 3-dot download fail, aur top blue button dubara render shuru karne ke issue par):
  1. **~10x Chhota Audio Upload + Fast `ultrafast` 24fps Cloud Render (`src/engine/videoExporter.ts`, `src/server/cloudRenderer.ts`, `server.ts`)**: Client me 30 MB raw WAV ki jagah `AudioEncoder('mp4a.40.2')` + `mp4-muxer` se offline **~2.5 MB AAC `.m4a`** (aur fallback me gzipped WAV via `CompressionStream('gzip')`) bheja jata hai; server magic-bytes detect karke `.m4a` ko `-c:a copy` (zero re-encode) karta hai. Over-sized scene images client pe downscale hoke JSON upload hote hain aur server pe once-pre-scaled cache me rehte hain. FFmpeg `24 fps` + `-preset ultrafast` + 30-min cleanup + live `etaSec` report karta hai.
  2. **Android Iframe Multi-Layer Save (`src/components/ExportAndPolicyKit.tsx`, `src/engine/videoExporter.ts`)**: Render complete hote hi MP4 client `Blob` + `blob:` URL me hydrate hota hai taaki `Save Video` (`showSaveFilePicker` -> `blob:` anchor fallback), **`Share / Save to Phone`** (`navigator.share({ files: [videoFile] })` native Android share/save sheet), **`Open Direct Link`** (`<a target="_blank" rel="noopener noreferrer">` iframe se bahar nikal kar browser me save karne ke liye), aur **`Copy Link`** sab Android Chrome iframe restriction bypass kar sakein.
  3. **Clear `Re-Render` Button State (`src/components/ExportAndPolicyKit.tsx`)**: Render hone ke baad top blue button `Download ...` ki jagah outline **`Re-Render ...`** ban jata hai taaki user galti se render dubara shuru na kare.
- verified:
  - `npm run build` (`vite build`) aur `npm run lint` (`tsc --noEmit`) pass (`0 errors`).
  - Live `/api/export/*` + `ffprobe` test: `m4a` (`22 KB` vs `176 KB` WAV) `-c:a copy` (`1.55s`) aur `gz-wav` (`4.1 KB`, `1.44s`) dono valid `h264 1280x720 24fps` + `aac` `2.00s` MP4 dete hain.
  - Headless Chromium (`playwright-cli`) Desktop (`1440x900`) & Mobile (`390x844`): Scene 1 720p render finish, top button `Re-Render Clip` state, `Save Video`, `Open Direct Link`, `Copy Link`, `Preview File` inline playback, aur `0` console errors verified.
- unverified:
  - Physical Android Chrome inside AI Studio host iframe `navigator.share({ files })` aur `Open Direct Link` behavior (headless Chromium me `navigator.share` unavailable hone ke karan runtime UI fallback path verify kiya gaya).
- next: user AI Studio preview me ek clip render karke `Save Video`, `Share / Save to Phone`, ya `Open Direct Link` tap karke Android phone me download verify karein.

### [2026-12-03 23:55 IST] Gemini — EPIPE Crash Fix, Full-Page AI Video Editor, Spatial Photo Framing & Double AI Chat ("Scratch Script Architect")
- Kya kiya:
  1. **FFmpeg `write EPIPE` & Socket Crash Fix (`src/server/cloudRenderer.ts`, `server.ts`)**: `writeBufferSafe()` backpressure + stream close/EPIPE guard banaya, `ffmpeg.stdin`/`stdout`/`stderr` error listeners attach kiye, `pipeExited` tracking aur `/api/export/download/:jobId` socket `EPIPE` guards lagaye taaki cancelled/early-exit FFmpeg kabhi Node server crash na kare.
  2. **Zero-Hallucination Spatial Photo Framing (`src/types/studio.ts`, `src/engine/canvasRenderer.ts`, `src/components/SceneInspector.tsx`, `src/utils/aiDirectorHelpers.ts`, `server.ts`)**: `imageOffsetX`, `imageOffsetY`, `imageZoom`, `mediaSide`, `captionOffsetY` ko renderer, Visual tab sliders, aur `/api/storyboard/chat-edit` me end-to-end wire kiya. `verifyDirectorResponse()` server pe actual diff verify karta hai aur zero-diff no-op hallucinated `update_scene` replies block karta hai.
  3. **Full-Page AI Video Editor Workspace (`src/components/AiStudioWorkspace.tsx`, `src/components/StudioCanvasPreview.tsx`, `src/App.tsx`)**: Manual Studio ke saath **`Full-Page AI Chat`** toggle joda — upar compact scene switcher + `Undo`/`Chat (N)`, beech me dominant live video preview (~65–72% screen), compact middle AI response box (`Update Voice`), aur neeche pinned chat bar + quick chips (`Photo thoda neeche karo`, `Zoom out karo`, `Points add karo`, `Verify facts`, `Dusri photo lagao`).
  4. **Second AI Chat — Scratch Script & Scene Architect (`src/components/ScriptArchitectChat.tsx`, `src/components/CreateProjectPanel.tsx`, `POST /api/storyboard/chat-create`)**: `1 Create` me 3rd tab **`AI Script & Scene Chat`** joda jahan user scratch se script likhwa ke scene layout/narration/photos decide kar sakta hai aur live **Decided Scene Plan** dekhte hue **`Build Video in Studio`** dabakar seedha Studio me project open kar sakta hai. Hinglish prompt queries ko `/api/media/search-photo` me `extractResearchQueries()` se clean kiya.
- verified:
  - `npx --yes tsx --test src/utils/aiDirectorHelpers.test.ts src/server/cloudRenderer.test.ts`: 10/10 tests pass (incl. `writeBufferSafe` EPIPE simulation + `verifyDirectorResponse` hallucination filter + spatial clamping + blueprint draft normalizer).
  - `vite build` (`compile_applet`) aur `tsc --noEmit` (`lint_applet`) pass (`0 errors`).
  - Live API checks: `POST /api/storyboard/chat-edit` (`"photo thoda neeche kar do aur zoom 0.85 kar do"` -> `200`, `imageOffsetY: 15`, `imageZoom: 0.85`), `POST /api/storyboard/chat-create` (`200`), `/api/media/search-photo` Hinglish query distillation (`200`).
  - Headless Chromium (`playwright-cli`) Desktop (`1440x900`) & Mobile (`390x844`): Split Studio Visual tab sliders, Full-Page AI Chat live `"Photo thoda neeche karo"` edit (visible photo shift + `Undo (1)`), responsive mobile layout, aur Scratch Script Architect draft -> `Build Video in Studio` -> 6-scene Studio load with auto Parliament photo visually verified.
- unverified:
  - Live voice dictation (`Bolke Edit` / `Speak`) via Web Speech API on physical Android Chrome.
- next: user `2 Studio -> Full-Page AI Chat` aur `1 Create -> AI Script & Scene Chat` try karke feedback dein.

