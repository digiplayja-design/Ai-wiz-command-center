import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:korlix_copy_box/copybox_document.dart';
import 'package:korlix_copy_box/copybox_documents_screen.dart';
import 'package:korlix_copy_box/copybox_store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  test('drafts stay in the selected workspace and retain literal, shared values and ordering', () async {
    final prefs = await SharedPreferences.getInstance();
    final store = CopyBoxDocumentStore(prefs, 'local');
    final doc = CopyBoxDocument.example();
    expect(doc.fields, ['client', 'project', 'date']);
    doc.values.addAll({
      'client': r'ACME $2',
      'project': 'Révision {{date}}',
      'date': 'Monday',
    });
    doc.sections.insert(0, doc.sections.removeAt(1));
    final result = doc.preview();
    expect(result.first.title, 'Next steps');
    expect(
      result.first.body,
      r'Send ACME $2 the first draft of Révision {{date}} by Monday.',
    );
    expect(result.last.body, contains(r'ACME $2'));
    await store.save(doc, original: null);
    final reopened = store.load().single;
    expect(reopened.preview().first.body, result.first.body);
    expect(CopyBoxDocumentStore(prefs, 'another-user').load(), isEmpty);
    final base = jsonEncode(reopened.toJson());
    reopened.title = 'Changed';
    await store.save(reopened, original: base);
    await expectLater(
      store.save(doc, original: base),
      throwsA(isA<CopyBoxDataException>()),
    );
    expect(store.load().single.title, 'Changed');
    await store.remove(reopened);
    expect(store.load(), isEmpty);
  });

  test(
    'damaged saved documents are protected and cannot replace box storage',
    () async {
      final prefs = await SharedPreferences.getInstance();
      final docs = CopyBoxDocumentStore(prefs, 'local');
      final boxes = CopyBoxStore(prefs, 'local');
      await boxes.save([
        CopyBoxEntry(title: 'Original', text: 'An existing box'),
      ]);
      await prefs.setString(docs.key, 'incomplete');
      await expectLater(
        docs.save(CopyBoxDocument.example(), original: null),
        throwsA(isA<CopyBoxDataException>()),
      );
      expect(prefs.getString(docs.key), 'incomplete');
      expect(boxes.load().single.text, 'An existing box');
    },
  );

  test(
    'PDF export uses the preview in order and requires every shared field',
    () async {
      const channel = MethodChannel('com.korlixdeveloper.copybox/document_pdf');
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      MethodCall? request;
      messenger.setMockMethodCallHandler(channel, (call) async {
        request = call;
        return Uint8List.fromList(ascii.encode('%PDF-1.7'));
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      final doc = CopyBoxDocument.example();
      await expectLater(
        exportDocumentPdf(doc),
        throwsA(isA<CopyBoxDataException>()),
      );
      expect(request, isNull);
      doc.values.addAll({
        'client': 'Harbor',
        'project': 'Intake',
        'date': 'Monday',
      });
      await exportDocumentPdf(doc);
      expect(request!.method, 'render');
      expect(request!.arguments['sections'], [
        for (final s in doc.preview()) s.toJson(),
      ]);
    },
  );

  testWidgets(
    'a document combines two saved boxes, shares one field, reorders, saves and reopens',
    (tester) async {
      final prefs = await SharedPreferences.getInstance();
      final store = CopyBoxDocumentStore(prefs, 'local');
      final source = [
        CopyBoxEntry(title: 'Overview', text: 'Hello {{client}}.'),
        CopyBoxEntry(title: 'Delivery', text: 'Send to {{ client }}.'),
      ];
      await tester.pumpWidget(
        MaterialApp(
          home: CopyBoxDocumentsScreen(store: store, boxes: source),
        ),
      );
      Future<void> tap(Finder f) async {
        await tester.ensureVisible(f);
        await tester.tap(f);
        await tester.pumpAndSettle();
      }

      await tap(find.text('New document'));
      await tester.enterText(
        find.byKey(const ValueKey('document-title')),
        'Handoff',
      );
      await tap(find.text('Add saved boxes'));
      await tap(find.text('Overview'));
      await tap(find.text('Delivery'));
      await tap(find.text('Add 2 sections'));
      expect(find.byKey(const ValueKey('field:client')), findsOneWidget);
      await tap(find.byTooltip('Move section 2 up'));
      await tester.ensureVisible(find.byKey(const ValueKey('field:client')));
      await tester.enterText(
        find.byKey(const ValueKey('field:client')),
        'Harbor Studio',
      );
      await tap(find.text('Preview document'));
      expect(find.text('Send to Harbor Studio.'), findsOneWidget);
      expect(find.text('Hello Harbor Studio.'), findsOneWidget);
      expect(
        tester.getTopLeft(find.text('Send to Harbor Studio.')).dy,
        lessThan(tester.getTopLeft(find.text('Hello Harbor Studio.')).dy),
      );
      await tester.pageBack();
      await tester.pumpAndSettle();
      await tap(find.text('Save'));
      await tester.pageBack();
      await tester.pumpAndSettle();
      expect(find.text('Handoff'), findsOneWidget);
      expect(store.load().single.preview().first.title, 'Delivery');
      expect(source.first.text, 'Hello {{client}}.');
    },
  );
}
