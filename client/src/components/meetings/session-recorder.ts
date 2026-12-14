// Session transcription capture (IA no atendimento, fase 3), Chrome/Edge on a computer.
// Two channels: the Meet tab's audio (getDisplayMedia, "Compartilhar áudio da aba") = patient, and
// the microphone = psychologist. Each channel records ~2 min independent webm/opus pieces that are
// sent for transcription; pieces that are almost all silence are not sent. Audio is never stored.

export type Speaker = "psychologist" | "patient";

const PIECE_MS = 120_000;
const TICK_MS = 250;
const MIN_VOICED_MS = 1500;
const VOICE_RMS = 0.012;
const MIME = "audio/webm;codecs=opus";

export const canTranscribeSessions = () =>
  typeof window !== "undefined" &&
  !!navigator.mediaDevices?.getDisplayMedia &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof MediaRecorder !== "undefined" &&
  MediaRecorder.isTypeSupported(MIME) &&
  !/Android|iPhone|iPad/i.test(navigator.userAgent);

export class CaptureError extends Error {}

type Channel = {
  speaker: Speaker;
  stream: MediaStream;
  analyser: AnalyserNode;
  buffer: Float32Array;
  recorder: MediaRecorder | null;
  piece: { seq: number; startSec: number; voicedMs: number } | null;
  seq: number;
  ended: boolean;
};

type Piece = { speaker: Speaker; seq: number; startSec: number; blob: Blob; attempts: number };

export type RecorderCallbacks = {
  /** queue size changed (pieces waiting to be sent) */
  onQueue?: (pending: number) => void;
  /** non-fatal problem (tab share ended, a piece failed for good) */
  onWarning?: (message: string) => void;
  /** the server refused to go on (consent revoked, transcript closed): everything stopped */
  onFatal?: (message: string) => void;
};

/** Asks for the Meet tab (with its audio) and the microphone. Must run from a click. */
export async function captureSessionAudio(): Promise<{ tab: MediaStream; mic: MediaStream; display: MediaStream }> {
  let display: MediaStream;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({
      video: true, // Chrome only offers tab audio together with video; the video is not recorded
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      // hints understood by Chrome: start on the tab list, don't offer this tab
      ...({ preferCurrentTab: false, selfBrowserSurface: "exclude", systemAudio: "include", surfaceSwitching: "exclude" } as object),
    });
  } catch {
    throw new CaptureError("O compartilhamento da aba do Meet foi cancelado.");
  }
  const audio = display.getAudioTracks();
  if (!audio.length) {
    display.getTracks().forEach((t) => t.stop());
    throw new CaptureError('A aba foi compartilhada sem áudio. Escolha a aba do Meet e marque "Compartilhar áudio da aba".');
  }
  let mic: MediaStream;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    display.getTracks().forEach((t) => t.stop());
    throw new CaptureError("Permita o uso do microfone para transcrever a sua fala.");
  }
  return { tab: new MediaStream(audio), mic, display };
}

export class SessionRecorder {
  private ctx: AudioContext;
  private channels: Channel[];
  private queue: Piece[] = [];
  private sending = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  private rotate: ReturnType<typeof setInterval> | null = null;
  private startedAt: number;
  private stopped = false;
  paused = false;

  constructor(
    private transcriptId: number,
    private streams: { tab: MediaStream; mic: MediaStream; display: MediaStream },
    private cb: RecorderCallbacks = {},
    startedAt?: number,
  ) {
    this.startedAt = startedAt ?? Date.now();
    this.ctx = new AudioContext();
    this.channels = [this.channel("patient", streams.tab), this.channel("psychologist", streams.mic)];
    // the psychologist stopped sharing the tab from Chrome's bar
    streams.display.getTracks().forEach((t) =>
      t.addEventListener("ended", () => {
        const patient = this.channels[0];
        if (patient.ended || this.stopped) return;
        patient.ended = true;
        this.stopPiece(patient);
        this.cb.onWarning?.("O compartilhamento da aba foi encerrado: a fala do paciente não está mais sendo transcrita.");
      }),
    );
  }

  private channel(speaker: Speaker, stream: MediaStream): Channel {
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 2048;
    this.ctx.createMediaStreamSource(stream).connect(analyser); // not connected to the speakers
    return { speaker, stream, analyser, buffer: new Float32Array(analyser.fftSize), recorder: null, piece: null, seq: 0, ended: false };
  }

  private elapsedSec = () => Math.max(0, Math.round((Date.now() - this.startedAt) / 1000));

  start() {
    this.channels.forEach((c) => this.startPiece(c));
    this.tick = setInterval(() => this.measure(), TICK_MS);
    this.rotate = setInterval(() => this.channels.forEach((c) => this.rotatePiece(c)), PIECE_MS);
  }

  private measure() {
    for (const c of this.channels) {
      if (!c.recorder || !c.piece) continue;
      c.analyser.getFloatTimeDomainData(c.buffer);
      let sum = 0;
      for (let i = 0; i < c.buffer.length; i++) sum += c.buffer[i] * c.buffer[i];
      if (Math.sqrt(sum / c.buffer.length) > VOICE_RMS) c.piece.voicedMs += TICK_MS;
    }
  }

  private startPiece(c: Channel) {
    if (c.ended || this.stopped || this.paused) return;
    const recorder = new MediaRecorder(c.stream, { mimeType: MIME, audioBitsPerSecond: 32_000 });
    const parts: Blob[] = [];
    // seq = start second: unique per speaker and stable across a page reload (resume)
    const startSec = this.elapsedSec();
    const piece = { seq: startSec, startSec, voicedMs: 0 };
    recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
    recorder.onstop = () => {
      // each piece keeps its own voice count (the next piece starts before this one closes)
      if (piece.voicedMs < MIN_VOICED_MS || !parts.length) return; // silence: nothing to transcribe
      this.enqueue({ speaker: c.speaker, seq: piece.seq, startSec: piece.startSec, blob: new Blob(parts, { type: MIME }), attempts: 0 });
    };
    recorder.start();
    c.recorder = recorder;
    c.piece = piece;
  }

  private stopPiece(c: Channel) {
    if (c.recorder && c.recorder.state !== "inactive") c.recorder.stop();
    c.recorder = null;
    c.piece = null;
  }

  private rotatePiece(c: Channel) {
    this.stopPiece(c);
    this.startPiece(c);
  }

  pause() {
    if (this.paused || this.stopped) return;
    this.paused = true;
    this.channels.forEach((c) => this.stopPiece(c));
    if (this.rotate) clearInterval(this.rotate);
    this.rotate = null;
  }

  resume() {
    if (!this.paused || this.stopped) return;
    this.paused = false;
    this.channels.forEach((c) => this.startPiece(c));
    this.rotate = setInterval(() => this.channels.forEach((c) => this.rotatePiece(c)), PIECE_MS);
  }

  /** Stops capturing, waits for the pieces still being sent (up to ~2 min), releases mic and tab. */
  async stop() {
    if (this.stopped) return;
    this.channels.forEach((c) => this.stopPiece(c));
    this.stopped = true;
    if (this.tick) clearInterval(this.tick);
    if (this.rotate) clearInterval(this.rotate);
    await new Promise((r) => setTimeout(r, 300)); // let the last onstop enqueue its piece
    const deadline = Date.now() + 120_000;
    while ((this.queue.length || this.sending) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
    this.release();
  }

  /** Immediate stop without waiting (consent revoked, page leaving). */
  abort() {
    this.stopped = true;
    this.queue = [];
    this.channels.forEach((c) => {
      if (c.recorder && c.recorder.state !== "inactive") {
        c.recorder.onstop = null;
        c.recorder.stop();
      }
      c.recorder = null;
    });
    if (this.tick) clearInterval(this.tick);
    if (this.rotate) clearInterval(this.rotate);
    this.release();
  }

  private release() {
    [this.streams.display, this.streams.mic, this.streams.tab].forEach((s) => s.getTracks().forEach((t) => t.stop()));
    this.ctx.close().catch(() => undefined);
  }

  private enqueue(p: Piece) {
    this.queue.push(p);
    this.cb.onQueue?.(this.queue.length);
    void this.drain();
  }

  private async drain() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const p = this.queue[0];
        const result = await this.send(p);
        if (result === "fatal") return;
        if (result === "retry" && p.attempts < 3) {
          p.attempts++;
          await new Promise((r) => setTimeout(r, [3000, 8000, 15000][p.attempts - 1]));
          continue;
        }
        if (result === "retry") this.cb.onWarning?.("Um trecho da sessão não pôde ser transcrito.");
        this.queue.shift();
        this.cb.onQueue?.(this.queue.length);
      }
    } finally {
      this.sending = false;
    }
  }

  private async send(p: Piece): Promise<"ok" | "retry" | "fatal"> {
    const form = new FormData();
    form.append("seq", String(p.seq));
    form.append("speaker", p.speaker);
    form.append("startSec", String(p.startSec));
    form.append("audio", p.blob, `part-${p.speaker}-${p.seq}.webm`);
    try {
      const res = await fetch(`/api/transcripts/${this.transcriptId}/parts`, { method: "POST", body: form, credentials: "include" });
      if (res.ok) return "ok";
      const body = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
      if (res.status === 403 || res.status === 409 || res.status === 404) {
        this.abort();
        this.cb.onFatal?.(body.message ?? "A transcrição foi interrompida.");
        return "fatal";
      }
      return res.status >= 500 || body.code === "RETRY" ? "retry" : "ok";
    } catch {
      return "retry"; // network
    }
  }
}
