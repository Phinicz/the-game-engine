/**
 * Generate the interface's own sound set with ElevenLabs.
 *
 *   node scripts/sfx.mjs          # only makes what is missing
 *   node scripts/sfx.mjs --force  # regenerate everything
 *
 * These are the UI sounds of the game shell, not the assets the studio makes
 * for the player's project - those are generated at runtime by the Sound desk.
 * Output lands in public/audio/ and is committed; this never runs at request
 * time. Reads ELEVENLABS_API_KEY from .env.local.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";

const OUT = "public/audio";
mkdirSync(OUT, { recursive: true });

const key =
  process.env.ELEVENLABS_API_KEY ||
  readFileSync(".env.local", "utf8").match(/ELEVENLABS_API_KEY=(.+)/)?.[1]?.trim();
if (!key) throw new Error("no ELEVENLABS_API_KEY in env or .env.local");

const force = process.argv.includes("--force");
const XI = "https://api.elevenlabs.io/v1";

// Describe the SOUND, its length and its space - never the event that caused
// it. "player jumps" gets you nothing; "short springy cloth whoosh, dry" works.
const SFX = [
  ["click", "very short soft plastic button click, single tick, dry, no reverb, retro handheld UI", 0.5],
  ["select", "short bright two-note ascending blip, 8-bit menu confirm, square wave, dry", 0.6],
  ["pop", "tiny bright bubble pop with a soft chime tail, cheerful, 8-bit, dry", 0.6],
  ["task", "short cheerful three-note ascending chiptune jingle, task complete, square wave, dry", 1.4],
  ["ship", "triumphant 8-bit fanfare, five ascending notes then a held major chord, arcade game complete, bright, small room", 3],
  ["error", "short low buzzing error tone, two descending square-wave notes, dry, retro", 0.7],
];

const MUSIC = [
  [
    "theme",
    "Loopable relaxed 16-bit office management game background theme. Bright chiptune square-lead melody over soft warm bass and a light shuffling percussion loop, 100 bpm, major key, cheerful and unobtrusive, no vocals, ends on the same chord it starts on so it loops seamlessly.",
    45,
  ],
];

async function xi(endpoint, body, file) {
  if (!force && existsSync(file)) return console.log(`skip ${file} (exists)`);
  const r = await fetch(XI + endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "xi-api-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(240_000),
  });
  if (!r.ok) throw new Error(`${file}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  const buf = Buffer.from(await r.arrayBuffer());
  writeFileSync(file, buf);
  console.log(`${file}  ${(buf.length / 1024).toFixed(0)}KB`);
}

for (const [name, prompt, secs] of SFX)
  await xi(
    "/sound-generation",
    { text: prompt, duration_seconds: secs, prompt_influence: 0.45 },
    `${OUT}/${name}.mp3`,
  );

for (const [name, prompt, secs] of MUSIC)
  await xi("/music", { prompt, music_length_ms: secs * 1000 }, `${OUT}/${name}.mp3`);
