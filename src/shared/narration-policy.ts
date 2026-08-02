export const DEFAULT_NARRATION_SETTINGS = {
  voiceGender: "male",
  charactersPerMinute: 320,
  pausesSeconds: {
    intraSentence: 0.1,
    interSentence: 0.1,
    paragraph: 0.1,
  },
} as const;

export const DEFAULT_NARRATION_MODEL = "speech-2.8-turbo";

const MINIMAX_PAUSE_MARKER = /<#[0-9]{1,2}(?:\.[0-9]{1,2})?#>/gu;
const MINIMAX_INTERJECTION_MARKER = /\(([^()\r\n]+)\)/gu;
const MINIMAX_INTERJECTIONS = new Set([
  "applause",
  "background laughter",
  "breath",
  "burps",
  "cheering",
  "chuckle",
  "clear-throat",
  "coughs",
  "crowd laughs",
  "crying",
  "emm",
  "exhale",
  "gasps",
  "groans",
  "hissing",
  "humming",
  "inhale",
  "laughs",
  "lip-smacking",
  "pant",
  "sighs",
  "sneezes",
  "sniffs",
  "snorts",
  "whistles",
]);
const SPEAKABLE_CHARACTER = /[\p{L}\p{N}]/u;

export interface NarrationRatePlan {
  charactersPerMinute: number;
  estimatedDurationSeconds: number;
  usedFallback: boolean;
}

export interface ManualPaddingGap {
  durationFrames: number;
  durationSeconds: number;
  blocksProduction: false;
}

export function countNarrationCharacters(text: string): number {
  const withoutControls = text
    .replace(MINIMAX_PAUSE_MARKER, "")
    .replace(MINIMAX_INTERJECTION_MARKER, (marker, name: string) =>
      MINIMAX_INTERJECTIONS.has(name.toLocaleLowerCase("en-US"))
        ? ""
        : marker,
    );
  let count = 0;
  for (const character of withoutControls) {
    if (SPEAKABLE_CHARACTER.test(character)) {
      count += 1;
    }
  }
  return count;
}

export function planNarrationRate(
  characterCount: number,
  preferredCharactersPerMinute: number =
    DEFAULT_NARRATION_SETTINGS.charactersPerMinute,
): NarrationRatePlan {
  const preferredDurationSeconds =
    (characterCount / preferredCharactersPerMinute) * 60;
  const usedFallback = preferredDurationSeconds < 300;
  const charactersPerMinute = usedFallback
    ? 300
    : preferredCharactersPerMinute;

  return {
    charactersPerMinute,
    estimatedDurationSeconds: (characterCount / charactersPerMinute) * 60,
    usedFallback,
  };
}

export function calculateManualPaddingGap(
  actualDurationFrames: number,
): ManualPaddingGap | null {
  const durationFrames = Math.max(0, 300 * 30 - actualDurationFrames);
  if (durationFrames === 0) {
    return null;
  }
  return {
    durationFrames,
    durationSeconds: durationFrames / 30,
    blocksProduction: false,
  };
}
