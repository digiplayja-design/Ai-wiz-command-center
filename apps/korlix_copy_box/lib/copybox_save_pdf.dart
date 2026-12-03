import 'package:file_picker/file_picker.dart';

import 'copybox_document.dart';

const copyBoxPdfAction = 'Export PDF';

Future<bool> saveDocumentPdf(CopyBoxDocument doc) async {
  final bytes = await exportDocumentPdf(doc);
  final name = doc.displayTitle
      .replaceAll(RegExp(r'[\x00-\x1f/\\:*?"<>|]'), '_')
      .trim();
  final path = await FilePicker.saveFile(
    dialogTitle: 'Save document PDF',
    fileName: '${name.isEmpty ? 'Document' : name}.pdf',
    mimeType: 'application/pdf',
    bytes: bytes,
  );
  return path != null;
}
