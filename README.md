# Evalent

A mock interview held on a 3D interview floor floating in space. You pick an interviewer, the
camera flies you in (from space, round the table, down from above or on foot), and you sit down
across from them. Google Gemini decides what they say, they say it out loud with moving lips, and
you answer out loud. It runs on Vercel (site and backend together) with a Postgres database;
accounts are plain email and password, with reset codes sent by email.

**Status: Phase 1 + redesign + Phase 3 feedback + realism pass.** Fifteen-plus question roles,
streaming replies, five interviewers with their own personalities, panels of up to three,
follow-up questions on vague answers, resumes, coding and design rounds, voice-only answers,
delivery coaching, scored reports with spoken model answers, progress over time, and an admin
page with model cost and speed. Questions are picked to fit your resume and job description with
embeddings, and a scoring accuracy test measures how closely the model's scores match a person's.

```
Browser (React app in web/)
   │  the 3D floor (three.js) stays behind every page; pages float on top
   │  email + password ──► /api/auth ──► access token (reset codes by email over SMTP)
   │  interview turns stream as server-sent events (who speaks, then the words)
   │  each sentence ──► /voice/speech (ElevenLabs) or the browser's voice ──► the speaker's lips
   │  your answer: browser speech recognition ──► text, plus pace, pauses and fillers
   ▼
FastAPI (Vercel function at /api, or localhost:8000)
   ├─ accounts           (scrypt-hashed passwords, rotating sessions, emailed reset codes)
   ├─ interview engine   (code decides the next move, including one follow-up; Gemini words it)
   ├─ Gemini wrapper     (stream, retry once, block check, cost and latency log)
   ├─ voice              (ElevenLabs speech; keys never leave the server)
   └─ Postgres + pgvector (Supabase or Neon; the browser never reads it directly)
```

## The floor

One 3D scene (`web/src/world/`) stays behind every page for the whole visit; every page is text
floating over it, with no panels or top bar. It is an office floor on a station in orbit: five
tables along the back wall with an interviewer at each, a lounge, a coffee bar, and candidates
who walk about, chat in twos and threes, take calls, read their notes, get coffee and sit on the
sofas.

- **Landing:** the camera drifts above the floor (scrolling turns it). Click a name to fly to that
  interviewer, or **Walk in** to move in first person (WASD, mouse, Shift, Esc; **E** next to an
  interviewer).
- **Setup and waiting room:** the camera crosses the floor to frame whoever you pick. Setup also
  picks how you arrive (`web/src/world/shots.ts`): a drone from space in over the floor's open
  edge, an orbit round the table, a crane down from above, a walk in on foot, or a wait on the
  lounge sofa until the interviewer calls you over. Drone shots bank into turns and change lens as
  they arrive; walking bobs with each step. In the waiting room you can choose the interviewer's
  suit colour (a shader recolours only the fabric, so hands, shirt and tie keep theirs), the time
  of day, and a smooth or sharpest picture.
- **At the table:** the interview happens in the chair across from them. Everyone at your table
  keeps facing you the whole time (with small eye movements), blinks naturally, nods while you talk,
  looks thoughtful while preparing a reply, and gestures as they speak. Their face
  carries moods made of ARKit blendshapes (warm, interested, thinking, concerned) and their lips
  follow every sentence through 15 viseme blendshapes (`world/face.ts`). Long hair swings with
  head movement. In a panel, the others sit either side, and all of them look at you.
- **People:** Microsoft Rocketbox avatars (MIT licence) with Rocketbox's own motion capture: 76
  clips for sitting, idling, four walk styles, talking, listening, laughing, phone calls, drinking,
  reading and sofa sitting. Phones, cups and folders sit in their hands (`world/props.ts`).
- **Light and lens:** physically based materials with light scattering in skin, sheen on cloth
  and hair (`world/materials.ts`); an orbital day and night where the sun sweeps shadows across
  the floor and, in Earth's shadow, the pendant lamps take over (`world/sky.ts`); and a camera
  pipeline (`world/post.ts`) with ambient occlusion, bloom, filmic tone mapping, vignette, grain
  and sun flare. The picture is kept sharp throughout: no depth of field or motion blur.
- **Space:** ESO's Milky Way panorama (ESO/S. Brunier, CC BY 4.0), a moon with NASA-derived colour
  and height maps (via the three.js examples) lit by the sun, a procedural Earth (continents,
  oceans that catch the sun, clouds, atmosphere, city lights at night), and shooting stars. During
  an interview the sky turns so the moon rises in the window behind your interviewer.
- **Speed:** `tools/pack-people.mjs` packs each person into one small binary file (welded meshes,
  only the 66 face shapes used, stored sparsely, quantized), `tools/convert-animations.mjs` packs
  clips as 16-bit binary, and images decode off the main thread. Shaders compile and images upload
  before anyone appears. Static furniture is welded into a few dozen draw calls. The floor is
  ready about two seconds after the page opens (it was over five).
- **Quality:** `world/quality.ts` picks high, medium or low from the graphics chip, then watches
  the frame time and lowers the resolution (and then the costliest effects) if frames run slow.
  "Sharpest" in the waiting room never lowers the resolution. Phones draw less but at their own
  sharpness. The picture is never blurred on purpose: no depth of field or motion blur. The admin
  page shows how fast this browser drew the first picture and the people, and frames a second.
- **People:** ten people walk the floor on machines that can draw them (six on slower ones), the
  extra four in other colours. Lip-sync blends each mouth shape into the next, gives each shape its
  own strength and moves the jaw.
  
## Interviewers, feedback and memory

- **Personalities.** Each interviewer has a job, background and manner
  (`backend/app/personas.py`), which goes into the model's system prompt. The browser only sends an
  id, so it can never write instructions into the prompt.
- **Follow-up questions.** After each answer a quick structured check (`ASSESS_MODEL`, Haiku 5.5 by
  default, `backend/app/llm/prompts/assess.py`) judges it against the rubric. A vague or partial
  answer earns one follow-up on what it left out, if there is time; the engine decides, the model
  words it.
- **Your resume.** Paste it, or load a PDF, .txt or .md file on setup. PDFs are read by the model
  (`POST /resumes/extract`; nothing is stored until you book). The interviewer asks through your
  own projects and probes what the job description wants but the resume does not show.
- **Coding and design rounds.** A coding interview opens an editor beside the table; a system
  design interview opens a sketch pad where lines like `API -> Queue: jobs` become a diagram. What
  you write appears on the interviewer's laptop and goes with each spoken answer.
- **Feedback report.** `GET /interviews/{id}/report` scores a finished interview once and keeps
  it: per question a 0 to 10 score against the rubric, what was covered and missed, a comment and
  an outline of a strong answer (which you can hear read in your interviewer's voice); then
  strengths, things to work on and topics to revise, and **how you sounded**: pace, filler words,
  long or very short answers and pauses, measured in the browser (`web/src/call/delivery.ts`).
  One structured call (JSON output checked against a Pydantic model) to
  `GEMINI_REPORT_MODEL`. Without a model key the demo scorer only checks rubric words and length.
- **Memory.** A new interview with the same interviewer carries what they remember from your last
  finished one into the prompt, and questions from your last three interviews are avoided.
- **Admin.** `/admin` shows the last 500 model calls by purpose: success rate, time to first word,
  total time, tokens (and cached tokens) and cost, plus cost per interview. Open in the demo;
  otherwise only for the emails in `ADMIN_EMAILS`.
- Migrations: `0003_interviewers_and_reports.sql` adds interviewers and reports;
  `0004_resume_panel_coaching.sql` adds resumes, panels, delivery and speakers, and the coding type.

## Rounds and practice

- **Rounds:** technical, behavioural, mixed, system design, coding, debugging (broken code in the
  editor), SQL (queries run on a sample database), a project deep dive (paste notes or a public
  GitHub link), HR and salary, a "tell me about yourself" drill with coaching between tries, a
  full hiring loop (screening, technical, system design, HR) that ends in a hire or no-hire, a case
  study (a business problem reasoned out loud), a take-home review (paste what you submitted), a
  reverse interview (you ask, the hiring manager answers, and the feedback judges your
  questions), a salary negotiation drill against a recruiter who pushes back, and a group
  discussion where two more interviewers argue the topic with you.
- **Interviewer styles:** standard, friendly, strict, rapid-fire or pressure (sceptical, cuts in
  sooner, pushes back twice, panelists who disagree). "Preparing for" leans the interview toward a
  product company, an IT services company or a startup. Interviewers push back once on a strong
  answer, ask one curveball in longer interviews, cut in politely when an answer runs far too
  long, and hand over to each other by name on a panel.
- **While answering:** two hints per question and thinking time, both noted in the feedback; an
  accent setting for speech recognition; JavaScript runs in a locked-down worker and SQL on a
  fresh in-memory copy of the sample data. Python is talked through, not run.
- **Practice page:** readiness for a role from your recent scores, a question a day with a
  streak, questions to answer again (a weak answer comes back after 1, then 3, then 7 days until
  you answer it well), a weekly summary with filler words day by day and one thing to work on, a
  diary of your last ten interviews, your bank of prepared stories (tagged by theme and matched to
  the questions each answers best, by embeddings), a practice plan from your weakest topics, the
  question library, and every answer you have given to one question side by side.
- **Your own questions:** write up to ten and the interviewer asks those instead.
- **Report:** moments worth hearing again, a chart of each answer's length and pace, your weakest
  answer beside a stronger version, your resume against the job with lines you could add (if they
  are true), what the interview cost in model calls, a button to mark a score as unfair, save as
  PDF or download a one-page summary, and a replay: back in the chair, the interviewer says their
  lines again and your answers play from the recordings kept in your browser.
- **Your data:** My interviews downloads a copy of everything (interviews, transcripts, reports,
  stories) and reminds you when your last copy is a day old. One button deletes every interview,
  answer, report and story, and the recordings in your browser. Email addresses and phone numbers are removed from resumes and
  answers before they reach the model, and from the server's logs. Each person can start 20
  interviews a day (`DAILY_INTERVIEW_LIMIT`).

### Choosing questions

With a resume or job description, the question bank is ranked by how close each question is to
you (cosine similarity of embeddings), then spread out with maximal marginal relevance so the
interview does not dwell on one topic. With `VOYAGE_API_KEY` set the vectors come from Voyage AI;
without it, from a local hashed bag-of-words model that needs no network.

### How far to trust the scores

`backend/data/eval/answers.jsonl` holds 30 sample answers of deliberately varied quality. Score
each one yourself on the admin page, then run the test: the model scores the same answers through
the same prompt it uses for real interviews, and the page shows the average gap, how often the
two land within one point, and Pearson and Spearman correlation. Scores people mark as unfair
appear on the admin page; any of them can join the test, unscored, for you to score. Those are
real answers, so they go to `backend/data/eval/flagged.jsonl`, which git ignores. From the
command line:

```powershell
uv run --project backend python backend/scripts/run_eval.py
```

## Room sound and recordings

- The interviewer's voice is placed across the table with HRTF panning and given the echo of a
  small office, a boardroom or a glass hall (a generated impulse response), with quiet office
  sounds behind (`web/src/call/roomSound.ts`). This applies to the ElevenLabs voice;
  the browser's own speech voice cannot be routed through Web Audio, so in the free demo you hear
  the background sound but no echo.

## The call

- **Five interviewers.** Daniel, Marcus, Amara, Sofia and Arjun (`web/src/call/avatars.ts`), each
  a different person on the floor with a male or female voice. Chosen on setup or in the waiting
  room, and remembered in the browser.
- **Answers are spoken.** When you stop talking for about three seconds (`SILENCE_MS` in
  `web/src/pages/Interview.tsx`) the answer is sent and the interviewer replies. Muting the mic
  pauses that timer. Speech recognition needs Chrome or Edge; without it, or if it fails during
  the call, a box appears so you can type the answer instead (typed answers have no pace or filler
  words to measure). Keys: M mutes, T types, H asks for a hint, K takes time to think, C toggles
  captions, R the transcript. At the end you can save a picture from the table.
- **Questions.** Most come from the bank for your role, level and type. Each interview also has
  two or three about how you work and think ("How do you prefer to receive feedback…?"), with
  `qtype` `personal`; the first one opens the interview. The bank is every JSON file in
  `backend/data/questions/` (`seed.json`, `more.json`): AI, ML, frontend, backend, data and
  product roles, plus coding questions.

## How the interviewer sounds

| Keys in `.env`        | Voice                                                              |
|-----------------------|--------------------------------------------------------------------|
| `ELEVENLABS_API_KEY`  | Natural voice, placed across the table with the room's echo        |
| none                  | The browser's own voice (Chrome or Edge), with lip-sync but no echo |

`ELEVENLABS_VOICE_ID` is the men's voice and `ELEVENLABS_VOICE_FEMALE` the women's. ElevenLabs
bills per character. The Simli photoreal video face is no longer used: the interviewer is the
person at the table. Use Chrome or Edge: answering out loud uses the browser's speech
recognition, which those browsers process on their own speech service.

## Try it without any accounts

Needs [uv](https://docs.astral.sh/uv/) and Node.js.

```powershell
npm install --prefix web
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\run-demo.ps1
```

Then open <http://localhost:5173>. The demo uses a scripted interviewer, the browser's voice and
an in-memory store, so it costs nothing and forgets everything when you stop it.

## Put it on Vercel

The site and the backend deploy as one Vercel project: the site is built from `web/`, and
`api/index.py` serves the backend at `/api` on the same address (see `vercel.json`).

1. **Database.** Any Postgres with pgvector: Supabase (use the *Session pooler* connection
   string) or Neon (Vercel > Storage > Create > Neon). Create the tables once, from this folder,
   with `DATABASE_URL` in `.env`; run it again after updates that add migrations:

   ```powershell
   uv run --project backend python backend/scripts/apply_migrations.py
   ```

2. **Email.** Any SMTP service sends the password reset codes. With Gmail: turn on 2-Step
   Verification, make an App Password (Google Account > Security > App passwords) and use
   `smtp.gmail.com`, port `587`, your address and that App Password.
3. **Import the GitHub repo** in Vercel (Add New > Project). Leave the root folder, framework and
   build settings as they are; `vercel.json` sets them.
4. **Environment variables** (Project Settings > Environment Variables), then redeploy:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | the Postgres connection string |
   | `AUTH_SECRET` | a long random string: `python -c "import secrets; print(secrets.token_hex(32))"` |
   | `GEMINI_API_KEY` | your key from aistudio.google.com |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM` | your email service |
   | `ADMIN_EMAILS` | who may open `/admin` (optional) |
   | `SIMLI_API_KEY`, `ELEVENLABS_API_KEY` | the video interviewer (optional) |

   Nothing needs setting for the site itself; it finds the backend at `/api`.

## Run it on your computer

1. Fill in `.env` (copied from `.env.example`) as above, and create the tables.
2. Start both halves:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\run-backend.ps1
   ```

   ```powershell
   npm run dev --prefix web
   ```

## Checks

```powershell
powershell -ExecutionPolicy Bypass -File scripts\check.ps1
```

Runs lint, format check, backend tests, and the site's type-check and unit tests. The database
tests run the real migration against a throwaway in-process Postgres; enable them once with:

```powershell
npm install --prefix tools/pgtest
```

With the demo running, `tools/browser-check.mjs` opens every page in the Chrome or Edge already on
the computer (nothing is downloaded) at desktop and phone sizes, runs a whole interview, and lists
anything cut off, overlapping, wider than the screen, or logging an error:

```powershell
node tools/browser-check.mjs
```

## Layout

| Path                    | What it is                                                   |
|-------------------------|--------------------------------------------------------------|
| `backend/app/engine`    | Interview state machine                                      |
| `backend/app/services`  | One interview turn: save, decide, stream, commit             |
| `backend/app/llm`       | Gemini and Claude wrappers, prompts, fake model              |
| `backend/app/accounts.py` | Sign-up, sign-in, sessions and reset codes                 |
| `api/index.py`          | The backend as a Vercel function, under `/api`               |
| `backend/app/voice.py`  | Simli sessions and ElevenLabs speech, with per-user limits   |
| `backend/app/repos`     | Postgres and in-memory storage                               |
| `supabase/migrations`   | Database schema and access rules                             |
| `web/src/pages`         | Landing, sign-in, booking, history, the interview call       |
| `web/src/call`          | Interviewer presenters (video, voice, browser) and listening |

## How a turn stays safe

The candidate's message is saved before the model is called, but the interview only moves on when
the interviewer's reply is saved. If a call fails or the page closes mid-reply, **Try again**
produces the owed reply, and a resent message is never counted twice.

## Notes on the model calls

- Gemini is used whenever `GEMINI_API_KEY` is set (Claude otherwise, with `ANTHROPIC_API_KEY`).
  Models and how much they think are settings: `GEMINI_INTERVIEWER_MODEL`,
  `GEMINI_INTERVIEWER_THINKING` and so on (see `.env.example`).
- The calls go straight to Gemini's REST API; the key travels in a header, never in an address.
- Every call is recorded in `llm_calls` with tokens, latency and estimated cost. Speech and avatar
  minutes are not recorded there yet.
