// P3 — QR codes for the mDNS fallback (scan-to-join when multicast is blocked). Uses the mature `qrcode`
// library (MIT) instead of a hand-rolled encoder: SVG output for the page, and a matrix helper for tests.
import QRCode from 'qrcode';

/** SVG string for a QR encoding `text` (white background, black modules), ready to drop into a page. */
export function qrToSVG(text: string, opts: { size?: number; margin?: number } = {}): Promise<string> {
  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'L',
    margin: opts.margin ?? 2,
    width: opts.size ?? 180,
    color: { dark: '#000000', light: '#ffffff' },
  });
}

/** Boolean module matrix (true = dark) — handy for tests / canvas rendering. */
export async function qrMatrix(text: string): Promise<{ size: number; modules: boolean[][] }> {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'L' });
  const size = qr.modules.size;
  const modules: boolean[][] = [];
  for (let r = 0; r < size; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c++) row.push(!!qr.modules.get(r, c));
    modules.push(row);
  }
  return { size, modules };
}
