import { encode } from "uqr";

/** One SVG path for a QR code with a two module quiet zone, generated on the device. */
export function qrPath(text: string): { path: string; size: number } {
  const encoded = encode(text, { ecc: "M" });
  const pieces: string[] = [];
  for (let y = 0; y < encoded.data.length; y += 1) {
    for (let x = 0; x < encoded.data[y].length; x += 1) {
      if (encoded.data[y][x]) pieces.push(`M${x + 2} ${y + 2}h1v1h-1z`);
    }
  }
  return { path: pieces.join(""), size: encoded.size + 4 };
}
