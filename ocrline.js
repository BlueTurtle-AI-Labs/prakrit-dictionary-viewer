// OCR line helpers for app.js: the occurrence's word inside its OCR line.
// Tokens are counted the way Document AI does, which is what word_number_in_line refers to.

// Splits an OCR line into tokens the way Document AI numbers them (word_number_in_line, 1-based):
// a run of letters/combining marks, a run of digits (keeping a trailing '.', as in "१."), or any
// other single non-space character (punctuation is a token of its own, so "ला." is two tokens).
function tokenizeOcrLine(text){
  return [...text.matchAll(/\p{Nd}+\.?|[\p{L}\p{M}\p{No}\p{Nl}\u200c\u200d]+|\S/gu)]
    .map(m => ({text: m[0], start: m.index, end: m.index + m[0].length}));
}

// The span {start, end} of the occurrence's word in its line: token number `wordNum` when it is the
// word (95% of occurrences), else the matching token nearest to it, else (word glued to e.g. Latin
// letters, a handful of cases) the nearest plain substring match. null if the word isn't in the line.
function findWordInLine(text, word, wordNum){
  const toks = tokenizeOcrLine(text);
  if (toks[wordNum - 1]?.text === word) return toks[wordNum - 1];
  let best = null, bestDist = Infinity;
  toks.forEach((t, i) => {
    const d = Math.abs(i + 1 - wordNum);
    if (t.text === word && d < bestDist){ best = t; bestDist = d; }
  });
  if (best) return best;
  const approx = toks[Math.min(wordNum, toks.length) - 1]?.start ?? 0;
  for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)){
    if (!best || Math.abs(i - approx) < Math.abs(best.start - approx)) best = {start: i, end: i + word.length};
  }
  return best;
}
