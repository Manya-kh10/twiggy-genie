interface Recognition {
  lang: string;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
}
const Speech = (window as unknown as Record<string, (new () => Recognition) | undefined>).SpeechRecognition ?? (window as unknown as Record<string, (new () => Recognition) | undefined>).webkitSpeechRecognition;

export const canListen = !!Speech;

/** en-IN handles Hinglish in Latin script well. Returns a function that stops listening. */
export function listenOnce(onText: (text: string, final: boolean) => void, onEnd: (problem?: string) => void) {
  const recognition = new Speech!();
  let problem: string | undefined;
  recognition.lang = "en-IN";
  recognition.interimResults = true;
  recognition.onresult = (e) => {
    const results = Array.from(e.results);
    onText(results.map((r) => r[0]!.transcript).join(""), results.every((r) => r.isFinal));
  };
  recognition.onerror = (e) => {
    if (e.error === "not-allowed") problem = "Allow the microphone in your browser to order by voice.";
    else if (e.error !== "aborted") problem = "I didn't catch that. Try again.";
  };
  recognition.onend = () => onEnd(problem);
  recognition.start();
  return () => recognition.stop();
}

export function speak(text: string) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text.replace(/₹\s?(\d+)/g, "$1 rupees"));
  utterance.lang = /[\u0900-\u097F]/.test(text) ? "hi-IN" : "en-IN";
  speechSynthesis.speak(utterance);
}
