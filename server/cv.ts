import mammoth from 'mammoth';

interface PdfParseInstance {
  getText(): Promise<{ text?: string }>;
  destroy?: () => Promise<void>;
}

interface PdfParseModule {
  PDFParse?: new (opts: { data: Uint8Array | Buffer }) => PdfParseInstance;
}

export async function extractTextFromUpload(file: Express.Multer.File): Promise<string> {
  const lowerName = file.originalname.toLowerCase();

  if (lowerName.endsWith('.pdf')) {
    const mod = (await import('pdf-parse')) as unknown as PdfParseModule;
    if (!mod.PDFParse) {
      throw new Error('PDF parser is unavailable on the server.');
    }
    const parser = new mod.PDFParse({ data: new Uint8Array(file.buffer) });
    try {
      const result = await parser.getText();
      return (result.text || '').trim();
    } finally {
      if (typeof parser.destroy === 'function') {
        await parser.destroy().catch(() => undefined);
      }
    }
  }

  if (lowerName.endsWith('.docx')) {
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    return (result.value || '').trim();
  }

  if (lowerName.endsWith('.txt') || lowerName.endsWith('.md')) {
    return file.buffer.toString('utf8').trim();
  }

  throw new Error('Unsupported file type. Please upload a PDF, DOCX, or TXT file.');
}
