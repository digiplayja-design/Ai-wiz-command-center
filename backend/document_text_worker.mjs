import { parentPort, workerData } from 'node:worker_threads';
import yauzl from 'yauzl';
import { zipDirectory } from './archive_security.mjs';

const MAX_EXPANDED = 30 * 1024 * 1024;
const MAX_XML = 8 * 1024 * 1024;
const MAX_TEXT = 1_000_000;

async function inspectArchive(buffer, kind = 'docx') {
  zipDirectory(buffer);
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  let entries = 0, total = 0, mime = '';
  const content = [];
  const names = new Set();
  for await (const entry of zip.eachEntry()) {
    if (++entries > 1000 || names.has(entry.fileName) || entry.isEncrypted()) throw Error('archive');
    names.add(entry.fileName);
    const limit = /\.(xml|rels)$/i.test(entry.fileName) ? MAX_XML : MAX_EXPANDED;
    if (entry.uncompressedSize > limit || total + entry.uncompressedSize > MAX_EXPANDED) throw Error('archive');
    if (entry.fileName.endsWith('/')) continue;
    const stream = await zip.openReadStreamPromise(entry);
    let size = 0;
    // The stream validates actual decompressed length, including forged metadata.
    for await (const chunk of stream) {
      if (kind !== 'docx' && entry.fileName === 'mimetype' && size + chunk.length < 160) mime += chunk.toString('utf8');
      if (kind === 'odt' && entry.fileName === 'content.xml') content.push(chunk);
      size += chunk.length;
      total += chunk.length;
      if (size > limit || total > MAX_EXPANDED) {
        stream.destroy();
        throw Error('archive');
      }
    }
  }
  if (kind === 'docx') {
    if (!names.has('[Content_Types].xml') || !names.has('word/document.xml')) throw Error('archive');
  } else {
    const subtype = kind === 'odt' ? 'text' : 'spreadsheet';
    if (!names.has('content.xml') || mime !== `application/vnd.oasis.opendocument.${subtype}`) throw Error('archive');
  }
  return Buffer.concat(content).toString('utf8');
}

try {
  const buffer = Buffer.from(workerData.bytes);
  let text;
  if (workerData.contactList) {
    const { contactDocument } = await import('./contacts_crm/document_lists.mjs');
    text = await contactDocument(workerData.kind,buffer,workerData.worksheet,inspectArchive);
  } else if (workerData.kind === 'pdf') {
    const { PDFParse } = await import('pdf-parse');
    const parser = new PDFParse({ data: buffer, isEvalSupported: false, useWorkerFetch: false, verbosity: 0 });
    try {
      const info = await parser.getInfo();
      if (info.total > 100) throw Error('pages');
      text = (await parser.getText()).text || '';
    } finally { await parser.destroy(); }
  } else {
    await inspectArchive(buffer);
    const { default: mammoth } = await import('mammoth');
    text = (await mammoth.extractRawText({ buffer })).value || '';
  }
  if (text.length > MAX_TEXT) throw Error('text');
  parentPort.postMessage({ ok: true, text });
} catch (error) {
  parentPort.postMessage({ ok: false, message: error.contactMessage ? error.message : error.message === 'pages'
    ? 'Choose a PDF with 100 pages or fewer.'
    : workerData.contactList ? 'This contact file could not be read. Unlock the document or export it as CSV, then try again.' : 'This document could not be read safely. Try a smaller PDF or DOCX file.' });
}
