// Speaking a prompt (H6): the parts of the mic that need no page, so plain
// tests can prove them. The sound arrives as 16 kHz samples; it is cut into
// pieces where the person pauses, and each piece's words are put in the box.

export const RATE = 16000;

// Cuts the sound at the person's pauses. A piece starts when the voice rises
// clearly above the room's own noise and ends after a pause of `pauseMs`, or
// at `maxMs` when there is none. A little sound from before the voice rose is
// kept, so the first sound of a word is not cut off. Pieces with too little
// voice in them are dropped: a cough or a click writes nothing.
export function createSegmenter({ onPiece, pauseMs = 650, maxMs = 20000, preMs = 250, minVoiceMs = 250 }) {
  const pauseFrames = Math.round((pauseMs / 1000) * RATE);
  const maxSamples = Math.round((maxMs / 1000) * RATE);
  const preSamples = Math.round((preMs / 1000) * RATE);
  const minVoice = Math.round((minVoiceMs / 1000) * RATE);
  let floor = 0.004; // the room's noise, followed slowly
  let pre = []; // recent quiet frames, at most preSamples long
  let preLength = 0;
  let piece = null; // { frames, length, voiced, quiet }

  const loud = (rms) => rms > Math.max(0.012, floor * 3.2);
  const finish = () => {
    const done = piece;
    piece = null;
    if (!done || done.voiced < minVoice) return;
    const samples = new Float32Array(done.length);
    let at = 0;
    for (const frame of done.frames) {
      samples.set(frame, at);
      at += frame.length;
    }
    onPiece(samples);
  };

  return {
    // One frame of samples (floats from -1 to 1). Returns the level, 0 to 1, for the moving line.
    push(frame) {
      let sum = 0;
      for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
      const rms = Math.sqrt(sum / Math.max(1, frame.length));
      const voice = loud(rms);
      if (!voice) floor = floor * 0.97 + Math.min(rms, 0.05) * 0.03;
      if (piece) {
        piece.frames.push(frame);
        piece.length += frame.length;
        if (voice) {
          piece.voiced += frame.length;
          piece.quiet = 0;
        } else piece.quiet += frame.length;
        if (piece.quiet >= pauseFrames || piece.length >= maxSamples) finish();
      } else if (voice) {
        piece = { frames: [...pre, frame], length: preLength + frame.length, voiced: frame.length, quiet: 0 };
        pre = [];
        preLength = 0;
      } else {
        pre.push(frame);
        preLength += frame.length;
        while (preLength - pre[0].length >= preSamples) preLength -= pre.shift().length;
      }
      return Math.min(1, rms * 9);
    },
    // The person stopped: what is left is a piece of its own.
    flush() {
      finish();
      pre = [];
      preLength = 0;
    },
    get speaking() {
      return piece !== null;
    },
  };
}

// Floats to the 16-bit samples the app is given.
export function toInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return out;
}

// Puts spoken words in the box at the cursor, with one space where the text
// on either side needs one. Returns the new text and where the cursor goes.
export function insertSpoken(text, start, end, words) {
  const said = String(words ?? "").trim();
  if (!said) return { text, cursor: end };
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const tail = after.length > 0 && !/^[\s.,;:!?)]/.test(after) ? " " : "";
  const put = `${lead}${said}${tail}`;
  return { text: before + put + after, cursor: before.length + lead.length + said.length };
}

// The time spent listening, as the box shows it.
export function listenClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// A size in megabytes, as the model choice shows it.
export function megabytes(bytes) {
  return `${Math.round(bytes / 1_000_000)} MB`;
}
