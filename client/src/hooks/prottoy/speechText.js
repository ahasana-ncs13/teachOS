export const PROTTOY_LANGUAGES = [
  { code: 'en-US', label: 'English' },
  { code: 'bn-BD', label: 'বাংলা' },
];

const BANGLA_SCRIPT = /[\u0980-\u09FF]/;

export function detectLang(text, preferred = 'en-US') {
  return BANGLA_SCRIPT.test(text) ? 'bn-BD' : preferred;
}

// Chrome silently stops utterances after ~15 seconds, so long replies are
// spoken as a queue of sentence-sized chunks. "।" is the Bangla full stop (dari).
export function splitIntoChunks(text, maxLength = 180) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const sentences = clean.match(/[^.!?।]+[.!?।]*\s*/g) ?? [clean];
  const chunks = [];
  let current = '';

  const pushPieces = (sentence) => {
    let buffer = '';
    for (const word of sentence.split(' ')) {
      if ((buffer + ' ' + word).trim().length > maxLength && buffer) {
        chunks.push(buffer.trim());
        buffer = word;
      } else {
        buffer = `${buffer} ${word}`;
      }
    }
    if (buffer.trim()) chunks.push(buffer.trim());
  };

  for (const sentence of sentences) {
    if (sentence.length > maxLength) {
      if (current.trim()) chunks.push(current.trim());
      current = '';
      pushPieces(sentence);
    } else if ((current + sentence).length > maxLength) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/**
 * Bangla fallback order: bn-BD → bn-IN → any "bn" voice → let the browser pick
 * by lang tag (flagged as a fallback so the UI can warn about pronunciation).
 */
export function pickVoice(voices, lang) {
  const normalized = (voice) => voice.lang.replace('_', '-').toLowerCase();
  const target = lang.toLowerCase();
  const base = target.split('-')[0];

  const exact = voices.find((voice) => normalized(voice) === target);
  if (exact) return { voice: exact, isFallback: false };

  if (base === 'bn') {
    const india = voices.find((voice) => normalized(voice) === 'bn-in');
    if (india) return { voice: india, isFallback: false };
  }

  const sameLanguage = voices.find((voice) => normalized(voice).startsWith(base));
  if (sameLanguage) return { voice: sameLanguage, isFallback: false };

  return { voice: null, isFallback: true };
}
