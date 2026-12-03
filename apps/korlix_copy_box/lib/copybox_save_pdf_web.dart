import 'package:web/web.dart' as web;

import 'copybox_document.dart';
import 'copybox_store.dart';

const copyBoxPdfAction = 'Print or save PDF';

Future<bool> saveDocumentPdf(CopyBoxDocument doc) async {
  final sections = doc.preview();
  final window = web.window.open('about:blank', '_blank');
  if (window == null) {
    throw const CopyBoxDataException(
      'Allow the print window to open and try again.',
    );
  }
  window.opener = null;
  final page = window.document;
  page.title = doc.displayTitle;
  page.head!.appendChild(
    page.createElement('style')
      ..textContent = '''
    @page { margin: 18mm; }
    body { margin: 2rem auto; max-width: 44rem; font: 12pt/1.5 sans-serif; color: #111; }
    h1, h2 { break-after: avoid; }
    h1, h2, p { white-space: pre-wrap; overflow-wrap: anywhere; }
    @media print { body { max-width: none; margin: 0; } }
  ''',
  );
  void add(String tag, String value) {
    page.body!.appendChild(page.createElement(tag)..textContent = value);
  }

  add('h1', doc.displayTitle);
  for (final section in sections) {
    if (section.title.isNotEmpty) add('h2', section.title);
    add('p', section.body);
  }
  window.focus();
  window.print();
  // The browser keeps the user's decision in the print dialog private.
  return false;
}
