import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedConfig } from './config';
import { healNote, readHeals } from './heals';
import { ollamaUrl } from './llm';

/**
 * Lightweight RAG: before each step, the AI gets the few notes about your application that fit the step best.
 *   - Notes are .md and .txt files in the knowledge folder, plus the fixes the AI found before (heals.json)
 *   - Search 'keywords' needs nothing extra. Search 'ollama' finds notes by meaning, with a local embedding model.
 *   - Embeddings are saved in .testwhisper/knowledge-index.json, so each note is embedded only once.
 */
type Note = { source: string; text: string };

const STOP_WORDS = new Set('the and for with that this from into then when have has are was were you your our will can not but all any its use click type page check open'.split(' '));
const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length > 2 && !STOP_WORDS.has(word));

/** Splits files into notes of about one paragraph. Headings stay with their text. */
export function readNotes(projectDir: string, config: ResolvedConfig, stateDir: string): Note[] {
  const folder = path.resolve(projectDir, config.knowledge.folder);
  const notes: Note[] = [];
  if (fs.existsSync(folder)) {
    const files = fs
      .readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(md|txt)$/i.test(entry.name) && !/^readme\./i.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name));
    for (const file of files) {
      const source = path.relative(projectDir, file);
      let heading = '';
      for (const block of fs.readFileSync(file, 'utf8').split(/\r?\n\s*\r?\n/)) {
        const text = block.trim();
        if (!text) continue;
        if (/^#{1,6}\s/.test(text) && !text.includes('\n')) {
          heading = text.replace(/^#+\s*/, '');
          continue;
        }
        notes.push({ source, text: (heading ? `${heading}: ` : '') + text.slice(0, 1200) });
      }
    }
  }
  for (const heal of readHeals(stateDir)) if (heal.status !== 'rejected') notes.push({ source: 'past fixes', text: healNote(heal) });
  return notes;
}

function keywordSearch(notes: Note[], query: string, topK: number): Note[] {
  const queryWords = new Set(words(query));
  if (!queryWords.size) return [];
  const documents = notes.map((note) => words(note.text));
  const scored = notes.map((note, index) => {
    let score = 0;
    for (const word of queryWords) {
      const count = documents[index].filter((w) => w === word).length;
      if (!count) continue;
      const inNotes = documents.filter((document) => document.includes(word)).length;
      // Rare words count more (idf), long notes do not win only by being long
      score += (count / (count + 1)) * Math.log(1 + notes.length / inNotes);
    }
    return { note, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, topK).map((s) => s.note);
}

async function embed(texts: string[], config: ResolvedConfig): Promise<number[][]> {
  const response = await fetch(`${ollamaUrl()}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: config.knowledge.embeddingModel, input: texts }),
    signal: AbortSignal.timeout(config.replyTimeout * 1000),
  });
  if (!response.ok) throw new Error(`Ollama embeddings: ${response.status}. Run: ollama pull ${config.knowledge.embeddingModel}`);
  return (await response.json()).embeddings;
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA * normB) || 1);
};

async function meaningSearch(notes: Note[], query: string, config: ResolvedConfig, stateDir: string): Promise<Note[]> {
  const indexFile = path.join(stateDir, 'knowledge-index.json');
  let index: Record<string, number[]> = {};
  try {
    index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  } catch {}
  const key = (text: string) => createHash('sha256').update(`${config.knowledge.embeddingModel}\n${text}`).digest('hex').slice(0, 16);
  const missing = notes.filter((note) => !index[key(note.text)]);
  if (missing.length) {
    const vectors = await embed(missing.map((note) => note.text), config);
    missing.forEach((note, i) => (index[key(note.text)] = vectors[i]));
    // Only keep notes that still exist
    const kept = Object.fromEntries(notes.map((note) => [key(note.text), index[key(note.text)]]));
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(indexFile, JSON.stringify(kept));
  }
  const [queryVector] = await embed([query], config);
  return notes
    .map((note) => ({ note, score: cosine(queryVector, index[key(note.text)]) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, config.knowledge.topK)
    .filter((s) => s.score > 0.3)
    .map((s) => s.note);
}

/** The notes for one step, as text for the AI. Empty when there are none. */
export async function notesFor(query: string, projectDir: string, config: ResolvedConfig, stateDir: string): Promise<string> {
  const notes = readNotes(projectDir, config, stateDir);
  if (!notes.length) return '';
  let found: Note[];
  if (config.knowledge.search === 'ollama') {
    try {
      found = await meaningSearch(notes, query, config, stateDir);
    } catch (error) {
      console.warn(`⚠️ Knowledge search by meaning failed, using keywords: ${(error as Error).message}`);
      found = keywordSearch(notes, query, config.knowledge.topK);
    }
  } else found = keywordSearch(notes, query, config.knowledge.topK);
  return found.map((note) => `- (${note.source}) ${note.text.replace(/\s+/g, ' ')}`).join('\n');
}
