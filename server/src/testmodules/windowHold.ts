/**
 * Hinweis nur, wenn Kursdelta und Quote im Fenster zusammenpassen.
 * Die README von radioman/polymarket-arbitrage-trading-bot beschreibt das.
 * Im Branch staging liegt der Code dazu nicht: der Baum ist ein WebRTC-.NET-Projekt,
 * Lizenztext „FLAT EARTH“, keine der genannten Bot-Dateien. Regel neu geschrieben.
 * order bleibt null.
 */
import { finite } from './finite.js';

export interface WindowHint {
  suggestion: 'up' | 'down' | 'halt' | 'n/a';
  delta: number | null;
  order: null;
  note: string;
}

export function paperWindowHint(input: {
  secondsIntoWindow: number | null;
  windowSeconds: number | null;
  minSecond: number | null;
  maxSecond: number | null;
  btc: number | null;
  beat: number | null;
  minDelta: number | null;
  upAsk: number | null;
  downAsk: number | null;
  minOdds: number | null;
}): WindowHint {
  const seconds = finite(input.secondsIntoWindow);
  const span = finite(input.windowSeconds);
  const minSecond = finite(input.minSecond);
  const maxSecond = finite(input.maxSecond);
  const btc = finite(input.btc);
  const beat = finite(input.beat);
  const minDelta = finite(input.minDelta);
  const upAsk = finite(input.upAsk);
  const downAsk = finite(input.downAsk);
  const minOdds = finite(input.minOdds);
  const missing = [seconds, span, minSecond, maxSecond, btc, beat, minDelta, upAsk, downAsk, minOdds].some((v) => v == null);
  if (missing || span! <= 0 || minDelta! < 0 || minOdds! <= 0) {
    return { suggestion: 'n/a', delta: btc != null && beat != null ? btc - beat : null, order: null, note: 'Eingabe n/a' };
  }
  const delta = btc! - beat!;
  if (seconds! < minSecond! || seconds! > maxSecond! || seconds! >= span!) {
    return { suggestion: 'halt', delta, order: null, note: 'außerhalb des Fensters' };
  }
  if (delta >= minDelta! && upAsk! >= minOdds!) return { suggestion: 'up', delta, order: null, note: 'Hinweis, keine Order' };
  if (delta <= -minDelta! && downAsk! >= minOdds!) return { suggestion: 'down', delta, order: null, note: 'Hinweis, keine Order' };
  return { suggestion: 'halt', delta, order: null, note: 'Signale passen nicht' };
}
