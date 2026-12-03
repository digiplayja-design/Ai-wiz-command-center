import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'copybox_store.dart';

class DocumentSection {
  const DocumentSection(this.title, this.body);
  final String title;
  final String body;

  Map<String, String> toJson() => {'title': title, 'body': body};

  factory DocumentSection.fromJson(Map<String, dynamic> data) =>
      DocumentSection(data['title'] as String, data['body'] as String);
}

/// Sections are snapshots. A later box edit, import or deletion cannot change
/// a document that someone has already prepared for a recipient.
class CopyBoxDocument {
  CopyBoxDocument({
    required this.id,
    this.title = '',
    List<DocumentSection>? sections,
    Map<String, String>? values,
  }) : sections = sections ?? [],
       values = values ?? {};

  final String id;
  String title;
  final List<DocumentSection> sections;
  final Map<String, String> values;

  factory CopyBoxDocument.blank() => CopyBoxDocument(id: newWorkspaceId('doc'));

  factory CopyBoxDocument.example() => CopyBoxDocument(
    id: newWorkspaceId('doc'),
    title: 'Project brief',
    sections: [
      const DocumentSection(
        'Overview',
        '{{client}} is preparing to launch {{project}}.',
      ),
      const DocumentSection(
        'Next steps',
        'Send {{client}} the first draft of {{project}} by {{date}}.',
      ),
    ],
  );

  String get displayTitle =>
      title.trim().isEmpty ? 'Untitled document' : title.trim();
  List<String> get fields => {
    for (final s in sections) ...[
      ...templateFields(s.title),
      ...templateFields(s.body),
    ],
  }.toList();

  List<String> get missing =>
      fields.where((name) => (values[name] ?? '').trim().isEmpty).toList();

  List<DocumentSection> preview() {
    final filled = Map.fromEntries(
      values.entries.where((v) => v.value.trim().isNotEmpty),
    );
    var length = title.length;
    return sections.map((s) {
      final section = DocumentSection(
        renderTemplate(s.title, filled),
        renderTemplate(s.body, filled),
      );
      length += section.title.length + section.body.length;
      if (length > 500000) {
        throw const CopyBoxDataException(
          'This document exceeds 500,000 characters. Shorten a section or split it into two documents.',
        );
      }
      return section;
    }).toList();
  }

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'sections': sections.map((s) => s.toJson()).toList(),
    'values': {
      for (final key in fields)
        if (values.containsKey(key)) key: values[key],
    },
  };

  factory CopyBoxDocument.fromJson(Map<String, dynamic> data) =>
      CopyBoxDocument(
        id: data['id'] as String,
        title: data['title'] as String,
        sections: (data['sections'] as List)
            .map((s) => DocumentSection.fromJson(s as Map<String, dynamic>))
            .toList(),
        values: Map<String, String>.from(data['values'] as Map),
      );
}

class CopyBoxDocumentStore {
  CopyBoxDocumentStore(this.prefs, String account)
    : key = 'korlix_copy_documents_v1.${Uri.encodeComponent(account)}';
  final SharedPreferences prefs;
  final String key;
  static final _pending = <String, Future<void>>{};

  List<CopyBoxDocument> load() {
    try {
      final raw = prefs.get(key);
      if (raw == null) return [];
      final data = jsonDecode(raw as String) as Map<String, dynamic>;
      if (data['version'] != 1) throw const FormatException();
      return (data['documents'] as List)
          .map((d) => CopyBoxDocument.fromJson(d as Map<String, dynamic>))
          .toList();
    } catch (_) {
      throw const CopyBoxDataException(
        'Saved documents could not be read. The originals are still on this device.',
      );
    }
  }

  Future<void> save(CopyBoxDocument doc, {required String? original}) =>
      _write(doc.id, original, CopyBoxDocument.fromJson(doc.toJson()));

  Future<void> remove(CopyBoxDocument doc) =>
      _write(doc.id, jsonEncode(doc.toJson()), null);

  // Serialize writes for the same account, including distinct editor instances.
  // Reload durable data before comparing so a failed platform write can be retried.
  Future<void> _write(String id, String? original, CopyBoxDocument? next) {
    final write = (_pending[key] ?? Future<void>.value()).then((_) async {
      await prefs.reload();
      final docs = load();
      final index = docs.indexWhere((d) => d.id == id);
      if (index < 0 && next == null) return;
      if ((index < 0 ? null : jsonEncode(docs[index].toJson())) != original) {
        throw const CopyBoxDataException(
          'This document changed. Reopen it to load the saved version.',
        );
      }
      if (next == null) {
        docs.removeAt(index);
      } else if (index < 0) {
        docs.insert(0, next);
      } else {
        docs[index] = next;
      }
      final payload = jsonEncode({
        'version': 1,
        'documents': docs.map((d) => d.toJson()).toList(),
      });
      if (utf8.encode(payload).length > copyBoxMaxBytes) {
        throw const CopyBoxDataException(
          'Your document library exceeds 5 MB. Shorten the document before saving.',
        );
      }
      try {
        if (!await prefs.setString(key, payload)) {
          throw StateError('The platform rejected the write.');
        }
      } catch (_) {
        // The legacy preferences API updates its cache before the platform has
        // confirmed the write. Refresh the cache after a rejection or exception.
        await prefs.reload();
        throw const CopyBoxDataException(
          'Could not save the change on this device. Try again.',
        );
      }
    });
    final settled = write.then<void>(
      (_) {},
      onError: (Object _, StackTrace _) {},
    );
    _pending[key] = settled;
    return write.whenComplete(() {
      if (identical(_pending[key], settled)) _pending.remove(key);
    });
  }
}

const _pdfChannel = MethodChannel('com.korlixdeveloper.copybox/document_pdf');

Future<Uint8List> exportDocumentPdf(CopyBoxDocument doc) async {
  if (doc.sections.isEmpty || doc.missing.isNotEmpty) {
    throw const CopyBoxDataException(
      'Add a section and complete the shared fields before exporting.',
    );
  }
  final bytes = await _pdfChannel.invokeMethod<Uint8List>('render', {
    'title': doc.displayTitle,
    'sections': doc.preview().map((s) => s.toJson()).toList(),
  });
  if (bytes == null ||
      bytes.length < 5 ||
      ascii.decode(bytes.sublist(0, 5), allowInvalid: true) != '%PDF-') {
    throw const CopyBoxDataException(
      'Could not create the PDF. Your draft is still available.',
    );
  }
  return bytes;
}
