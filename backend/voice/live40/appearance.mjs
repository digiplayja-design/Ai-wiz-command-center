/*
 * No image synthesis here. The live stream stays intact. The renderer receives
 * performance direction, not commands for individual muscles or frames.
 * This file is also imported by the session issuer. Keep it DOM-free on import.
 */
const styles = {
  casual: { strength: 0.42, face: 'Relaxed and attentive, a small smile when appropriate.', voice: 'Conversational and unhurried.' },
  professional: { strength: 0.32, face: 'Calm, focused, with understated acknowledgment.', voice: 'Precise, concise and friendly.' },
  playful: { strength: 0.51, face: 'Light and responsive. Let the smile fade as the subject changes.', voice: 'Light when invited, composed for serious matters.' },
};
const pick = style => Object.hasOwn(styles, style) ? styles[style] : styles.casual;
const daypart = hour => !Number.isInteger(hour) || hour < 0 || hour > 23 ? 'day' :
  hour < 6 || hour >= 21 ? 'night' : hour < 10 ? 'morning' : hour >= 17 ? 'evening' : 'day';
const light = { night: 'a shaded desk lamp', morning: 'soft morning window light',
  day: 'diffuse daylight', evening: 'warm late-day light' };

// Cara 4.1 session hints. Time of day comes from the caller's coarse local
// hour when available. No time zone, transcript or caller image is embedded.
export function directorNotes({ style = 'casual', reduced = false, hour } = {}) {
  const still = reduced || style === 'reduced';
  const look = pick(style);
  const setting = 'Keep the original face, fine pores and small imperfections. Natural eye moisture with restrained catchlights. ' +
    'Soft shadows in ' + light[daypart(hour)] + '. Blink briefly at uneven intervals. ';
  const speech = 'Follow each sound. Lips meet on M, B and P. A relaxed jaw opens with vowels. Show teeth and tongue only as articulation requires. Rest the mouth in pauses. ';
  const listening = 'Seated and listening, mouth resting. Keep soft eye contact. ';
  return {
    expressivity: still ? 0.12 : look.strength,
    customStylePrompt: speech + setting + (still ? 'Keep head, body and expression steady.' :
      look.face + ' Breathe quietly. Keep gestures small and tied to a point. For a screen reference, glance briefly toward the monitor, then back to the caller.'),
    customIdlingStylePrompt: listening + setting + (still ? 'Keep shoulders and head still.' :
      'Easy breaths with slight shoulder movement. Occasionally settle back in the chair. Tiny nods at natural breaks. Stay attentive without repeating a loop.'),
  };
}

// Send to the conversational voice engine only. Anam in passthrough receives
// the generated speech, not the text. No brackets, stage directions or SSML.
export function voiceDirection({ style = 'casual', reduced = false } = {}) {
  const steady = reduced || style === 'reduced';
  return [
    steady ? 'Speak evenly and calmly.' : pick(style).voice,
    'Use what the caller says and how they say it. Pause at thought boundaries. Let them finish, and yield immediately to interruptions.',
    'Acknowledge worry or disappointment before offering help. Never diagnose an emotion. If sarcasm or intent is unclear, ask a brief neutral question.',
    steady ? 'Avoid performed reactions.' : 'Share confirmed good news with a little lift. A brief chuckle is appropriate only for a clearly shared joke. Never laugh at a mistake, grief or a complaint.',
    'Speak naturally without narrating movement or reading cue labels aloud. Never claim you can see anything you have not received.',
  ].join(' ');
}
