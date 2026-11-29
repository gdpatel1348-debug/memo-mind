// Provider caption exports can carry a speaker name without establishing their role.
const clock = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/;

function milliseconds(timestamp) {
  const match = clock.exec(timestamp);
  if (!match) throw new Error('A caption has an unreadable timestamp.');
  return ((Number(match[1] || 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number(match[4]);
}

function plain(text) {
  const entities = {amp:'&',lt:'<',gt:'>',nbsp:' ',lrm:'\u200e',rlm:'\u200f'};
  return text.replace(/<\/?(?:[bicuv]|lang|ruby|rt)(?:[.\s][^>]*)?>|<\d[\d:.,]+>/gi, '')
    .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, entity) => entities[entity]).trim();
}

export function parseCaptions(text) {
  if (typeof text !== 'string' || text.length > 500000) throw new Error('Choose a caption file smaller than 500 KB.');
  const blocks = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/);
  const segments = [];
  for (const block of blocks) {
    if (/^(WEBVTT(?:\s|$)|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(block)) continue;
    const lines = block.split('\n');
    const timing = lines.findIndex(line => line.includes('-->'));
    if (timing < 0 || timing > 1) throw new Error('A caption is missing its time range.');
    const interval = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/.exec(lines[timing].trim());
    if (!interval) throw new Error('A caption has an invalid time range.');
    const startMs = milliseconds(interval[1]), endMs = milliseconds(interval[2]);
    if (endMs <= startMs || endMs > 86400000) throw new Error('A caption ends outside the supported recording range.');
    const payload = lines.slice(timing + 1).join('\n').trim();
    const voices = [...payload.matchAll(/<v(?:\.[^\s>]+)*\s+([^>]+)>/gi)];
    if (voices.length > 1) throw new Error('Split multi-speaker cues into separate captions before importing.');
    const prefix = !voices.length && /^([\p{L}\p{M} .’'_-]{1,80}):[ \t]+/u.exec(payload);
    const speakerLabel = voices[0]?.[1] || prefix?.[1] || '';
    const quote = plain(prefix ? payload.slice(prefix[0].length) : payload);
    if (!quote || quote.length > 4000) throw new Error('A caption must contain 1 to 4,000 characters.');
    segments.push({speakerLabel:plain(speakerLabel),text:quote,startMs,endMs});
  }
  if (!segments.length || segments.length > 200) throw new Error('Import 1 to 200 caption segments at a time.');
  return segments;
}
