import test from "node:test";
import assert from "node:assert/strict";
import { Document, Packer, Table, TableCell, TableRow, Paragraph } from "docx";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as XLSX from "xlsx";
import { createCanvas } from "@napi-rs/canvas";
import { previewImport } from "../contacts_crm/imports.mjs";

const rows = [
  ["Name", "Email", "Company"],
  ["Jean May", "jean@example.test", "Acme"],
  ["Sam Park", "sam@example.test", "Juniper"],
];
const preview = (filename, bytes, options = {}) =>
  previewImport({
    source: "spreadsheet",
    mode: "merge",
    filename,
    content: Buffer.from(bytes).toString("base64"),
    ...options,
  });
const verify = (result) => {
  assert.deepEqual(
    result.contacts.map((c) => [c.name, c.email, c.company]),
    rows.slice(1),
  );
  assert.equal(result.errors.length, 0);
};

// A single UTF-16 Word 97 text piece in a real Compound File, including the FIB and CLX streams.
function binaryWord(text) {
  const word = Buffer.alloc(4096),
    table = Buffer.alloc(4096),
    offset = 1024;
  word.writeUInt16LE(0xa5ec);
  word.writeUInt16LE(0xc1, 2);
  word.writeUInt16LE(0x0204, 10);
  word.writeUInt32LE(offset, 0x18);
  word.writeUInt32LE(offset + text.length * 2, 0x1c);
  word.writeUInt32LE(text.length, 0x4c);
  word.writeUInt32LE(21, 0x1a6);
  word.write(text, offset, "utf16le");
  table[0] = 2;
  table.writeUInt32LE(16, 1);
  table.writeUInt32LE(text.length, 9);
  table.writeUInt32LE(offset, 15);
  const cfb = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(cfb, "WordDocument", word);
  XLSX.CFB.utils.cfb_add(cfb, "1Table", table);
  return XLSX.CFB.write(cfb, { type: "buffer" });
}

test("imports genuine binary Word and Excel lists, with selectable visible XLS worksheets", async () => {
  verify(
    await preview(
      "members.doc",
      binaryWord(rows.map((r) => r.join("\t")).join("\r")),
    ),
  );
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([["Name"], ["Other"]]),
    "First",
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Members");
  const result = await preview(
    "list.xls",
    XLSX.write(wb, { bookType: "biff8", type: "buffer" }),
    { worksheet: "Members" },
  );
  verify(result);
  assert.deepEqual(result.spreadsheet.sheets, ["First", "Members"]);
});
test("imports Word tables and text lists, including quoted names and labeled records", async () => {
  const doc = new Document({
    sections: [
      {
        children: [
          new Table({
            rows: rows.map(
              (cells) =>
                new TableRow({
                  children: cells.map(
                    (value) =>
                      new TableCell({ children: [new Paragraph(value)] }),
                  ),
                }),
            ),
          }),
        ],
      },
    ],
  });
  verify(await preview("list.docx", await Packer.toBuffer(doc)));
  verify(await preview("list.txt", rows.map((r) => r.join("\t")).join("\n")));
  const labeled = await preview(
    "list.txt",
    "Name: Jean May\nEmail: jean@example.test\nName: Sam Park\nEmail: sam@example.test",
  );
  assert.deepEqual(
    labeled.contacts.map((c) => c.name),
    ["Jean May", "Sam Park"],
  );
});
test("imports a text PDF, a scanned PDF and a photographed list using bundled OCR", async () => {
  const pdf = await PDFDocument.create(),
    page = pdf.addPage([630, 180]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Jean May  jean@example.test", {
    x: 25,
    y: 123,
    size: 16,
    font,
  });
  page.drawText("Sam Park  sam@example.test", { x: 25, y: 83, size: 16, font });
  const digital = await preview("members.pdf", await pdf.save());
  assert.deepEqual(
    digital.contacts.map((c) => c.email),
    ["jean@example.test", "sam@example.test"],
  );
  const canvas = createCanvas(1100, 260),
    ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, 1100, 260);
  ctx.fillStyle = "black";
  ctx.font = "36px sans-serif";
  ctx.fillText("Jean May   jean@example.com", 40, 90);
  ctx.fillText("Sam Park   sam@example.com", 40, 174);
  const png = canvas.toBuffer("image/png");
  const scan = await PDFDocument.create(),
    scanPage = scan.addPage([550, 130]);
  scanPage.drawImage(await scan.embedPng(png), {
    x: 0,
    y: 0,
    width: 550,
    height: 130,
  });
  for (const [ext, data] of [
    ["png", png],
    ["pdf", await scan.save()],
  ]) {
    const result = await preview(`scan.${ext}`, data);
    assert.deepEqual(
      result.contacts.map((c) => c.email),
      ["jean@example.com", "sam@example.com"],
    );
  }
});
test("rejects disguised or unrecognizable documents and ambiguous rows", async () => {
  await assert.rejects(preview("list.doc", "Name,Email"), /genuine/);
  await assert.rejects(preview("list.pdf", "Not a PDF"), /readable PDF/);
  await assert.rejects(
    preview("list.txt", "Meeting tomorrow"),
    /No readable contacts/,
  );
  await assert.rejects(
    preview("list.txt", "a@example.com b@example.com"),
    /one line/,
  );
});

test("OpenDocument word and spreadsheet tables use the same contact mapping", async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Members");
  verify(
    await preview(
      "members.ods",
      XLSX.write(wb, { bookType: "ods", type: "buffer" }),
    ),
  );
  verify(
    await preview(
      "members.xlsm",
      XLSX.write(wb, { bookType: "xlsm", type: "buffer" }),
    ),
  );
  const { default: Zip } = await import("jszip");
  const zip = new Zip();
  zip.file("mimetype", "application/vnd.oasis.opendocument.text");
  zip.file(
    "content.xml",
    `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><table:table>${rows.map((r) => `<table:table-row>${r.map((v) => `<table:table-cell><text:p>${v}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("")}</table:table></office:text></office:body></office:document-content>`,
  );
  verify(
    await preview(
      "members.odt",
      await zip.generateAsync({ type: "nodebuffer" }),
    ),
  );
});
test("file duplicates with conflicting details need review before either row is usable", async () => {
  const result = await preview(
    "list.csv",
    "Name,Email,Company\nSam,sam@example.test,A\nSam,sam@example.test,B\nJo,jo@example.test,C\nJo,jo@example.test,C",
  );
  assert.deepEqual(
    result.contacts.map((c) => c.name),
    ["Jo"],
  );
  assert.deepEqual(
    result.errors.map((e) => e.row),
    [2, 3],
  );
  assert.equal(result.duplicates, 1);
});
