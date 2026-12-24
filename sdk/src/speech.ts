/**
 * What Athena asks of a plugin that hears or speaks, in Athena's own terms.
 * How the vendor is reached (its SDK, a socket, HTTP, a realtime model) is the
 * plugin's own business.
 *
 * Athena finds where a sentence and a turn end, interrupts, tidies up, cuts a
 * text into sentences, tries again and plays. So a plugin does one piece of
 * work at a time, and never has to renew a session that a vendor limits.
 */

/** The work a provider can do, as in its `supports`: each a method of its name. */
export const SPEECH_JOBS = ["hearLive", "hearFile", "speak"] as const;
export type SpeechJob = (typeof SPEECH_JOBS)[number];

/** PCM16, mono, little endian: 16 kHz towards the plugin, 24 kHz back. */
export type Sound = ReadableStream<Uint8Array>;

export interface SpeechCall {
  model: string;
  instanceId?: string;
  /** Aborted too when what the call returned is no longer read. */
  signal: AbortSignal;
}

/**
 * Dictation and calls: speech is put into words while it is spoken. Athena uses
 * no other method for them, and only a model whose `partials` is true. A plugin
 * whose vendor only takes whole recordings leaves this out, for `hearFile`.
 */
export interface HearLiveCall extends SpeechCall {
  /** One stretch of speech, of 20 s at most. Its end asks for the final text. */
  audio: Sound;
  /** Likeliest first, BCP 47. */
  languages: readonly string[];
  /** Names and terms, most important first. Take as many as fit. */
  words: readonly string[];
}

/**
 * `text` is always the whole text of the stretch so far, whatever the vendor
 * sends. `final` comes once and last.
 */
export type Heard = { type: "partial"; text: string } | { type: "final"; text: string };

/** A recording, which may be in memory alone. */
export interface RecordedFile {
  mimeType: string;
  bytes: number;
  seconds?: number;
  /** All of it, from the start each time, so that a request can be sent again. */
  read(): ReadableStream<Uint8Array>;
  /**
   * Only when it was a file on this computer already, for an SDK that wants
   * one. A plugin works without it, and never writes sound to a file itself.
   */
  path?: string;
}

/** Walkie-talkie, voice messages, and podcasts to be put into words. */
export interface HearFileCall extends SpeechCall {
  /** There is no public address for it. */
  file: RecordedFile;
  languages: readonly string[];
  words: readonly string[];
  /** Tell who spoke, and when. Only asked of a model that says it can. */
  speakers: boolean;
}

export interface HeardFile {
  text: string;
  language?: string;
  /** Times in seconds from the start. */
  segments?: ReadonlyArray<{
    start: number;
    end: number;
    text: string;
    speaker?: string;
  }>;
}

/** Reading aloud, calls and podcasts. */
export interface SpeakCall extends SpeechCall {
  /** One sentence or a few, to be said word for word. */
  text: string;
  /** The id of one of `voices`. Another is an error, never replaced. */
  voice: string;
  /** 1 is the voice's own. Only sent within the model's `speed`. */
  speed?: number;
  /** How to say it, in plain words. The plugin turns it into tags or styles. */
  direction?: string;
  languages: readonly string[];
}

export interface Voice {
  id: string;
  name: string;
  gender?: "female" | "male";
  languages?: readonly string[];
  /** BCP 47, such as `en-GB`. */
  accent?: string;
  /** The https address of a recording. */
  sample?: string;
}

/**
 * What a model can do. Left out means unknown, and what is unknown is not
 * offered to a person as if it were there.
 */
export interface SpeechAbilities {
  hearLive?: {
    /**
     * False: a text comes only when the stretch is over. Such a model is not
     * offered for dictation and calls.
     */
    partials: boolean;
    languages?: readonly string[];
    mixedLanguages?: boolean;
    /** How many words it takes; 0 for none. */
    words?: number;
  };
  hearFile?: {
    maxBytes?: number;
    maxSeconds?: number;
    /** The longest recording it can tell speakers apart in; 0 for never. */
    speakersUpToSeconds?: number;
    languages?: readonly string[];
    words?: number;
  };
  speak?: {
    /** Sound begins before all of it is made. A call wants this. */
    streams: boolean;
    speed?: { min: number; max: number };
    direction?: boolean;
    languages?: readonly string[];
  };
}

/**
 * The methods, for whoever is said to ask: a plugin gets the `account`. A
 * provider has those of its `supports`, and `voices` when it speaks. What goes
 * wrong is a `SpeechError`.
 */
export interface SpeechMethods<Caller> {
  hearLive?(call: HearLiveCall & Caller): Promise<ReadableStream<Heard>>;
  hearFile?(call: HearFileCall & Caller): Promise<HeardFile>;
  speak?(call: SpeakCall & Caller): Promise<Sound>;
  voices?(call: SpeechCall & Caller): Promise<readonly Voice[]>;
}

export const SPEECH_ERRORS = [
  "key_rejected",
  /** The account has no more to spend, or has asked too often. */
  "quota",
  /** No answer, or a broken connection: worth another try. */
  "unreachable",
  /** The model cannot do this: the voice, language, length or file type. */
  "unsupported",
  /** The vendor refused for another reason. */
  "refused",
] as const;

/** Athena knows it by its `code`, as it has a class of its own. */
export class SpeechError extends Error {
  readonly code: (typeof SPEECH_ERRORS)[number];
  /** The vendor's own words, for the log. */
  readonly detail?: string;
  constructor(code: SpeechError["code"], detail?: string) {
    super(code);
    this.name = "SpeechError";
    this.code = code;
    if (detail) this.detail = detail;
  }
}

/** Whether a provider has the methods that go with its `supports`. */
export function speechMatches(
  provider: SpeechMethods<never> & { supports: readonly string[] },
): boolean {
  return (
    SPEECH_JOBS.every(
      (job) => provider.supports.includes(job) === (typeof provider[job] === "function"),
    ) &&
    (!provider.supports.includes("speak") || typeof provider.voices === "function")
  );
}
