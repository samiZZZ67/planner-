/**
 * Zero-dependency standards-compliant PDF 1.4 binary assembler.
 * Packs A4 JPEG-encoded rendered page images cleanly with exact byte-offset xref tables.
 */

export interface PdfJpegPage {
  widthPx: number;
  heightPx: number;
  jpegBytes: Uint8Array;
}

// A4 portrait dimensions in PostScript points (1/72 inch)
const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;

const encoder = new TextEncoder();

function encodeAscii(str: string): Uint8Array {
  return encoder.encode(str);
}

/**
 * Decodes a `data:image/jpeg;base64,...` URL into raw binary bytes.
 */
export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Invalid JPEG data URL');
  }
  const base64 = dataUrl.slice(commaIdx + 1);
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

/**
 * Builds a valid multi-page `%PDF-1.4` binary containing all rendered JPEG pages in exact order.
 */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  if (!pages.length) {
    throw new Error('At least one rendered page is required to build a PDF.');
  }

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 is the free object header
  let currentOffset = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    currentOffset += bytes.byteLength;
  };

  const pushAscii = (text: string) => {
    pushBytes(encodeAscii(text));
  };

  // PDF 1.4 binary marker header
  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object numbering:
  // 1: Catalog
  // 2: Pages root
  // For each page i (0 .. N-1):
  //   pageObj = 3 + i * 3
  //   contentsObj = 4 + i * 3
  //   imageObj = 5 + i * 3
  const pageIds = pages.map((_, idx) => 3 + idx * 3);

  // 1 0 obj — Catalog
  offsets.push(currentOffset);
  pushAscii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2 0 obj — Pages
  offsets.push(currentOffset);
  const kidsList = pageIds.map(id => `${id} 0 R`).join(' ');
  pushAscii(`2 0 obj\n<< /Type /Pages /Kids [ ${kidsList} ] /Count ${pages.length} >>\nendobj\n`);

  // Page, Content Stream, and Image XObject triplets
  pages.forEach((page, idx) => {
    const pageId = 3 + idx * 3;
    const contentsId = pageId + 1;
    const imageId = pageId + 2;

    const streamContent = `q\n${A4_WIDTH_PT} 0 0 ${A4_HEIGHT_PT} 0 0 cm\n/Im0 Do\nQ\n`;
    const streamBytes = encodeAscii(streamContent);

    // Page object
    offsets.push(currentOffset);
    pushAscii(
      `${pageId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${A4_WIDTH_PT} ${A4_HEIGHT_PT} ] ` +
        `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentsId} 0 R >>\n` +
        `endobj\n`
    );

    // Contents stream
    offsets.push(currentOffset);
    pushAscii(`${contentsId} 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n`);
    pushBytes(streamBytes);
    pushAscii('endstream\nendobj\n');

    // Image XObject
    offsets.push(currentOffset);
    pushAscii(
      `${imageId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${Math.round(page.widthPx)} /Height ${Math.round(page.heightPx)} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.byteLength} >>\nstream\n`
    );
    pushBytes(page.jpegBytes);
    pushAscii('\nendstream\nendobj\n');
  });

  // Cross-reference table
  const xrefStart = currentOffset;
  const totalObjects = offsets.length;
  pushAscii(`xref\n0 ${totalObjects}\n`);
  pushAscii('0000000000 65535 f \n');
  for (let i = 1; i < totalObjects; i++) {
    pushAscii(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  pushAscii(`trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const output = new Uint8Array(currentOffset);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return output;
}
