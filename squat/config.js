// Paste your Teachable Machine link here to make it the default for everyone, for example
// 'https://teachablemachine.withgoogle.com/models/AbCdEf123/'. To use a model trained in the video
// studio, put its three downloaded files in squat/model/ and set this to './model/'.
// Leave it empty to use joint angles.
export const MODEL_URL = '';
export const HALL_URL = 'https://vibegame-skygarden-lobby.hzhou8.chatgpt.site/';
export const RULES = {
  confidence: 0.85,      // ignore less certain Teachable Machine results
  holdFrames: 3,         // a pose must last this many frames...
  holdMs: 120,           // ...and this long before it counts
  matchSeconds: 90,
  hearts: 5,
  monsterAttackSeconds: 9,
  minRepSeconds: 1,      // faster squats earn less damage and no combo
  minHoldSeconds: 0.5,   // the same for moves you add yourself
  comboGapSeconds: 7,
  comboMatch: 60,        // with expert examples, combos need at least this match %
};
// Angles in degrees, measured from the side. A straight leg is about 180.
export const ANGLES = { standing: 155, good: 105, half: 142, lean: 55 };
