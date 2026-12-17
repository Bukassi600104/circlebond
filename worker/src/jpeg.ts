// Structural checks for baseline and progressive JPEGs produced by the clients.
// Never trust the S3 Content-Type. Refuse EXIF, comments and trailing payloads.
export function validJpeg(data: Uint8Array): boolean {
  if (data[0] !== 0xff || data[1] !== 0xd8) return false;
  const word = (offset: number) => data[offset] * 256 + data[offset + 1];
  let p = 2,
    frame = false,
    quantization = false,
    huffman = false,
    scanned = false;
  while (p < data.length) {
    if (data[p++] !== 0xff) return false;
    while (data[p] === 0xff) p++;
    const marker = data[p++];
    if (marker === 0xd9) return scanned && p === data.length;
    const size = word(p);
    if (!(size >= 2 && p + size <= data.length)) return false;
    switch (marker) {
      case 0xc0:
      case 0xc1:
      case 0xc2: {
        if (
          frame ||
          size < 11 ||
          size !== 8 + 3 * data[p + 7] ||
          data[p + 2] !== 8
        )
          return false;
        const h = word(p + 3),
          w = word(p + 5);
        if (!h || !w || h > 4096 || w > 4096) return false;
        frame = true;
        break;
      }
      case 0xdb:
        quantization = size >= 67;
        break;
      case 0xc4:
        huffman = size >= 20;
        break;
      case 0xda: {
        if (
          !frame ||
          !quantization ||
          !huffman ||
          size < 8 ||
          size !== 6 + 2 * data[p + 2]
        )
          return false;
        p += size;
        const start = p;
        while (p < data.length) {
          if (data[p] !== 0xff) {
            p++;
            continue;
          }
          const next = data[p + 1];
          if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
          p += 2;
        }
        if (start === p) return false;
        scanned = true;
        continue;
      }
      case 0xdd:
      case 0xe0:
      case 0xe2:
      case 0xee:
        break;
      default:
        return false;
    }
    p += size;
  }
  return false;
}
