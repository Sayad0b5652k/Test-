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
