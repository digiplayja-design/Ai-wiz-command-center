import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parse } from "parse5";
import {
  decodeSpreadsheetText,
  IMPORT_FIELDS,
  parseCsv,
} from "./spreadsheet.mjs";

const require = createRequire(import.meta.url);
const columns = ["Name", "Email", "Phone", "Company", "Notes"];
const fields = new Set(Object.values(IMPORT_FIELDS).flat());
const field = (value) =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const hasHeader = (row) => row.some((cell) => fields.has(field(cell)));
const sameRow = (a, b) =>
  a.length === b.length && a.every((v, i) => field(v) === field(b[i]));
const contactError = (message) =>
  Object.assign(new Error(message), { contactMessage: true });
const OLE = Buffer.from("d0cf11e0a1b11ae1", "hex");

function textTable(text) {
  if (text.length > 1_000_000)
    throw contactError("Split this contact list into smaller files.");
  const lines = text
    .replace(/\r\n?/g, "\n")
    .replace(/\x07/g, "\t")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  for (const separator of ["\t", "|", ",", ";", /\s{2,}/]) {
    const header = lines.slice(0, 20).findIndex((line) => {
      const cells = line.split(separator);
      return (
        cells.length > 1 &&
        cells.filter((c) => fields.has(field(c))).length >= 2
      );
    });
    if (header < 0) continue;
    const rows =
      typeof separator === "string" && separator !== "|"
        ? parseCsv(lines.slice(header).join("\n"), separator)
        : lines.slice(header).map((l) => l.split(separator));
    return rows.filter((r, i) => i === 0 || !sameRow(r, rows[0]));
  }
  const result = [columns];
  let contact = {},
    pendingName = "";
  const flush = () => {
    if (contact.name || contact.email || contact.phone)
      result.push(columns.map((k) => contact[k.toLowerCase()] || ""));
    contact = {};
  };
  for (const line of lines) {
    const label =
      /^(name|full name|email|e-mail|phone|telephone|mobile|company|notes)\s*:\s*(.+)$/i.exec(
        line,
      );
    if (label) {
      const key =
        {
          "full name": "name",
          "e-mail": "email",
          telephone: "phone",
          mobile: "phone",
        }[label[1].toLowerCase()] || label[1].toLowerCase();
      if (contact[key] || (key === "name" && (contact.email || contact.phone)))
        flush();
      contact[key] = label[2].trim();
      pendingName = "";
      continue;
    }
    const email = line.match(/[\w.%+'-]+@[\w.-]+\.[a-z]{2,}/gi) || [];
    const phone =
      line
        .match(/(?:\+?\d[\d ().-]{5,}\d|\(\d{3}\)[\d .-]{4,}\d)/g)
        ?.filter((p) => p.replace(/\D/g, "").length >= 7) || [];
    if (email.length > 1 || phone.length > 1)
      throw contactError(
        "Several contacts appear on one line. Use one row per contact or a table with column headers.",
      );
    if (!email.length && !phone.length) {
      pendingName =
        /^[\p{L}][\p{L}'’.\- ]{1,65}$/u.test(line) &&
        !hasHeader(line.split(/\s+/))
          ? line
          : "";
      continue;
    }
    let name = line;
    if (email[0]) name = name.replace(email[0], "");
    if (phone[0]) name = name.replace(phone[0], "");
    name = name.replace(/^[\s|,;:–—-]+|[\s|,;:–—-]+$/g, "").trim();
    if (
      name ||
      (contact.email && email.length) ||
      (contact.phone && phone.length) ||
      pendingName
    )
      flush();
    if (!name && pendingName) name = pendingName;
    if (name) contact.name = name;
    if (email[0]) contact.email = email[0];
    if (phone[0]) contact.phone = phone[0].trim();
    pendingName = "";
  }
  flush();
  return result;
}

function htmlTables(html) {
  const tables = [];
  const text = (n) =>
    n.nodeName === "#text" ? n.value : (n.childNodes || []).map(text).join(" ");
  const walk = (node, table, row) => {
    if (node.tagName === "table") {
      table = [];
      tables.push(table);
    }
    if (node.tagName === "tr" && table) {
      row = [];
      table.push(row);
    }
    if (["td", "th"].includes(node.tagName) && row) {
      row.push(text(node).trim());
      return;
    }
    for (const child of node.childNodes || []) walk(child, table, row);
  };
  walk(parse(html));
  return tables.filter((t) => t.length > 1);
}

function chooseTable(tables, worksheet) {
  const groups = [];
  for (const table of tables.filter((t) => t.length > 1)) {
    const matching = groups.find((g) => sameRow(g[0], table[0]));
    if (matching) matching.push(...table.slice(1));
    else groups.push(table);
  }
  if (!groups.length)
    throw contactError(
      "No readable contacts were found. Use a table with column headers or one contact per line.",
    );
  const sheets = groups.map((_, i) => `Contact table ${i + 1}`);
  const index = worksheet == null ? 0 : sheets.indexOf(worksheet);
  if (index < 0) throw contactError("Choose a table in this document.");
  return {
    values: groups[index],
    ...(groups.length > 1 ? { sheets, worksheet: sheets[index] } : {}),
  };
}

function openDocumentTables(xml) {
  const { SaxesParser } = require("saxes");
  const parser = new SaxesParser({ xmlns: true });
  const tables = [],
    paragraphs = [];
  let grid,
    row,
    cell,
    paragraph,
    repeats = 1;
  parser.on("doctype", () => {
    throw Error("Document type declarations are unsupported");
  });
  parser.on("opentag", (tag) => {
    switch (tag.local) {
      case "table":
        grid = [];
        tables.push(grid);
        break;
      case "table-row":
        if (grid) {
          row = [];
          grid.push(row);
        }
        break;
      case "table-cell":
        if (row) {
          cell = [];
          repeats = Math.min(
            100,
            Math.max(
              1,
              Number(tag.attributes["table:number-columns-repeated"]?.value) ||
                1,
            ),
          );
        }
        break;
      case "p":
      case "h":
        paragraph = "";
        break;
      case "tab":
        if (paragraph != null) paragraph += "\t";
        break;
      case "s":
        if (paragraph != null) paragraph += " ";
        break;
    }
  });
  parser.on("text", (text) => {
    if (paragraph != null) paragraph += text;
  });
  parser.on("closetag", (tag) => {
    switch (tag.local) {
      case "p":
      case "h":
        if (paragraph != null) (cell || paragraphs).push(paragraph);
        paragraph = null;
        break;
      case "table-cell":
        if (row && cell) {
          for (let i = 0; i < repeats && row.length <= 100; i++)
            row.push(cell.join(" "));
        }
        cell = null;
        break;
      case "table-row":
        row = null;
        break;
      case "table":
        grid = null;
        break;
    }
  });
  parser.write(xml).close();
  const usable = tables.filter((t) => t.length > 1);
  return usable.length ? usable : [textTable(paragraphs.join("\n"))];
}

async function readWorkbook(buffer, worksheet) {
  const xlsx = await import("xlsx");
  const book = xlsx.read(buffer, {
    type: "buffer",
    sheetRows: 1021,
    cellHTML: false,
    bookVBA: false,
  });
  const sheets = book.SheetNames.filter(
    (_, i) => !book.Workbook?.Sheets?.[i]?.Hidden,
  );
  const name =
    worksheet ?? sheets.find((n) => book.Sheets[n]["!ref"]) ?? sheets[0];
  if (!sheets.includes(name))
    throw contactError("Choose a visible worksheet in this file.");
  const sheet = book.Sheets[name];
  const range = xlsx.utils.decode_range(
    sheet["!fullref"] || sheet["!ref"] || "A1",
  );
  if (range.e.r >= 1020 || range.e.c >= 100)
    throw contactError("Use at most 1,000 contacts and 100 columns per file.");
  return {
    values: xlsx.utils.sheet_to_json(sheet, {
      header: 1,
      raw: false,
      blankrows: false,
      defval: "",
    }),
    sheets,
    worksheet: name,
  };
}

async function recognizeList(images) {
  const { createWorker, OEM } = await import("tesseract.js");
  const dataDir = dirname(
    require.resolve("@tesseract.js-data/eng/package.json"),
  );
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    langPath: join(dataDir, "4.0.0_best_int"),
    cacheMethod: "none",
    gzip: true,
  });
  try {
    const tables = [];
    for await (const bytes of images)
      tables.push(textTable((await worker.recognize(bytes)).data.text));
    return tables;
  } finally {
    await worker.terminate();
  }
}

async function pdfTables(buffer) {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({
    data: buffer,
    isEvalSupported: false,
    useWorkerFetch: false,
    verbosity: 0,
    maxImageSize: 12_000_000,
    canvasMaxAreaInBytes: 48_000_000,
  });
  try {
    const info = await parser.getInfo({ parsePageInfo: true });
    if (info.total > 100)
      throw contactError("Choose a PDF with 100 pages or fewer.");
    const pages = (
      await parser.getText({ pageJoiner: "", cellSeparator: "\t" })
    ).pages;
    const tables = [],
      scans = [];
    const ruled = (await parser.getTable()).pages;
    for (const page of pages) {
      const grids =
        ruled
          .find((p) => p.num === page.num)
          ?.tables.filter((t) => t.length > 1 && hasHeader(t[0])) || [];
      if (grids.length) tables.push(...grids);
      else {
        const rows = textTable(page.text);
        if (rows.length > 1) tables.push(rows);
        else scans.push(page.num);
      }
    }
    if (scans.length > 5)
      throw contactError(
        "Split scanned PDFs into files of five pages or fewer.",
      );
    if (scans.length) {
      async function* images() {
        for (const num of scans) {
          const page = info.pages.find((p) => p.pageNumber === num);
          const maxSide = Math.max(page?.width || 0, page?.height || 0);
          if (!Number.isFinite(maxSide) || maxSide <= 0)
            throw contactError(
              "This scanned page could not be measured. Export it as a PNG or JPG.",
            );
          const shot = await parser.getScreenshot({
            partial: [num],
            scale: Math.min(3, 2000 / maxSide),
            imageDataUrl: false,
            imageBuffer: true,
          });
          yield shot.pages[0].data;
        }
      }
      tables.push(...(await recognizeList(images())));
    }
    return tables;
  } finally {
    await parser.destroy();
  }
}

export async function contactDocument(kind, buffer, worksheet, inspectArchive) {
  let tables;
  if (["doc", "xls"].includes(kind) && !buffer.subarray(0, 8).equals(OLE))
    throw contactError(
      `Choose a genuine .${kind} document, or save the list as CSV.`,
    );
  if (kind === "xls" || kind === "ods") {
    if (kind === "ods") await inspectArchive(buffer, "ods");
    return readWorkbook(buffer, worksheet);
  }
  if (kind === "odt")
    tables = openDocumentTables(await inspectArchive(buffer, "odt"));
  else if (kind === "docx") {
    await inspectArchive(buffer);
    const { default: mammoth } = await import("mammoth");
    tables = htmlTables(
      (
        await mammoth.convertToHtml(
          { buffer },
          {
            convertImage: mammoth.images.imgElement(() => ({ src: "" })),
            externalFileAccess: false,
          },
        )
      ).value,
    );
    if (!tables.length)
      tables = [textTable((await mammoth.extractRawText({ buffer })).value)];
  } else if (kind === "doc") {
    const { default: WordExtractor } = await import("word-extractor");
    tables = [textTable((await new WordExtractor().extract(buffer)).getBody())];
  } else if (kind === "pdf") {
    if (buffer.subarray(0, 1024).indexOf("%PDF-") < 0)
      throw contactError("Choose a readable PDF document.");
    tables = await pdfTables(buffer);
  } else if (["jpg", "jpeg", "png"].includes(kind)) {
    const { default: sharp } = await import("sharp");
    const img = sharp(buffer, { limitInputPixels: 12_000_000 });
    if (!["jpeg", "png"].includes((await img.metadata()).format))
      throw contactError("Choose a PNG or JPEG image of your list.");
    tables = await recognizeList([
      await img
        .rotate()
        .resize({
          width: 2000,
          height: 2000,
          fit: "inside",
          withoutEnlargement: true,
        })
        .png()
        .toBuffer(),
    ]);
  } else tables = [textTable(decodeSpreadsheetText(buffer))];
  return chooseTable(tables, worksheet);
}
