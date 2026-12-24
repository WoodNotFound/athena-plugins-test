import { isLegacySpeechModel } from "../../../../shared/src/data/openai-models";

// OpenAI's standard built-in speech voices. The two legacy TTS models
// accept the original set of six, and alloy is their shared default.
const legacyVoices = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"];
const voices = [...legacyVoices, "ash", "ballad", "coral", "sage", "verse"];

export function speechVoice(voice: unknown, model: string): string {
  const allowed = isLegacySpeechModel(model) ? legacyVoices : voices;
  return typeof voice === "string" && allowed.includes(voice) ? voice : "alloy";
}
