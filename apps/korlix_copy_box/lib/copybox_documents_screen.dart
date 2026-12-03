import 'dart:convert';

import 'package:flutter/material.dart';

import 'copybox_document.dart';
import 'copybox_save_pdf.dart'
    if (dart.library.js_interop) 'copybox_save_pdf_web.dart';
import 'copybox_store.dart';

class CopyBoxDocumentsScreen extends StatefulWidget {
  const CopyBoxDocumentsScreen({
    super.key,
    required this.store,
    required this.boxes,
  });
  final CopyBoxDocumentStore store;
  final List<CopyBoxEntry> boxes;

  @override
  State<CopyBoxDocumentsScreen> createState() => _DocumentsState();
}

class _DocumentsState extends State<CopyBoxDocumentsScreen> {
  List<CopyBoxDocument> docs = [];
  String? error;
  bool deleting = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() {
    try {
      docs = widget.store.load();
      error = null;
    } on CopyBoxDataException catch (e) {
      error = e.message;
    }
  }

  Future<void> _open(CopyBoxDocument doc, {bool existing = false}) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => CopyBoxDocumentEditor(
          doc: doc,
          store: widget.store,
          boxes: widget.boxes,
          existing: existing,
        ),
      ),
    );
    if (mounted) setState(_load);
  }

  Future<void> _remove(CopyBoxDocument doc) async {
    final remove = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Delete saved document?'),
        content: Text(doc.displayTitle),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d, false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(d, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (!mounted || remove != true || deleting) return;
    setState(() => deleting = true);
    try {
      await widget.store.remove(doc);
      if (mounted) setState(_load);
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Could not delete this document. Reopen the list and try again.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => deleting = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Documents')),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: ListView(
            padding: const EdgeInsets.all(20),
            children: [
              if (error != null) ...[
                Text(error!),
                TextButton(
                  onPressed: () => setState(_load),
                  child: const Text('Retry'),
                ),
              ] else ...[
                FilledButton.icon(
                  onPressed: deleting
                      ? null
                      : () => _open(CopyBoxDocument.blank()),
                  icon: const Icon(Icons.note_add_outlined),
                  label: const Text('New document'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  onPressed: deleting
                      ? null
                      : () => _open(CopyBoxDocument.example()),
                  icon: const Icon(Icons.description_outlined),
                  label: const Text('Use a project brief'),
                ),
                const SizedBox(height: 24),
                if (docs.isEmpty)
                  const Text(
                    'Saved documents appear here. Start with your boxes or use the project brief to try shared fields.',
                  )
                else ...[
                  Text(
                    'Saved on this device',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  const SizedBox(height: 8),
                  for (final doc in docs)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.article_outlined),
                      title: Text(doc.displayTitle),
                      subtitle: Text(
                        '${doc.sections.length} ${doc.sections.length == 1 ? 'section' : 'sections'}',
                      ),
                      trailing: IconButton(
                        tooltip: 'Delete ${doc.displayTitle}',
                        icon: const Icon(Icons.delete_outline),
                        onPressed: deleting ? null : () => _remove(doc),
                      ),
                      onTap: deleting ? null : () => _open(doc, existing: true),
                    ),
                ],
              ],
            ],
          ),
        ),
      ),
    ),
  );
}

class CopyBoxDocumentEditor extends StatefulWidget {
  const CopyBoxDocumentEditor({
    super.key,
    required this.doc,
    required this.store,
    required this.boxes,
    required this.existing,
  });
  final CopyBoxDocument doc;
  final CopyBoxDocumentStore store;
  final List<CopyBoxEntry> boxes;
  final bool existing;
  @override
  State<CopyBoxDocumentEditor> createState() => _DocumentEditorState();
}

class _DocumentEditorState extends State<CopyBoxDocumentEditor> {
  CopyBoxDocument get doc => widget.doc;
  String? saved;
  bool dirty = false, busy = false, leaving = false;
  @override
  void initState() {
    super.initState();
    saved = widget.existing ? jsonEncode(doc.toJson()) : null;
  }

  void _change(VoidCallback change) {
    setState(() {
      change();
      dirty = true;
    });
  }

  void _notice(String text) {
    if (mounted) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(text)));
    }
  }

  Future<bool> _save({bool notify = true}) async {
    if (busy) return false;
    if (doc.title.trim().isEmpty) {
      _notice('Give this document a title before saving.');
      return false;
    }
    final payload = jsonEncode(doc.toJson());
    setState(() => busy = true);
    try {
      await widget.store.save(doc, original: saved);
      if (!mounted) return false;
      setState(() {
        saved = payload;
        dirty = false;
      });
      if (notify) _notice('Document saved on this device.');
      return true;
    } on CopyBoxDataException catch (e) {
      _notice(e.message);
      return false;
    } catch (_) {
      _notice('Could not save this document. Keep it open and try again.');
      return false;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _back() async {
    if (busy || leaving) return;
    final choice = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Save your document?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('Keep editing'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(d, 'discard'),
            child: const Text('Discard changes'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, 'save'),
            child: const Text('Save and close'),
          ),
        ],
      ),
    );
    if (!mounted || choice == null) return;
    if (choice == 'save' && !await _save(notify: false)) return;
    if (!mounted) return;
    setState(() => leaving = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) Navigator.of(context).pop();
    });
  }

  Future<void> _addBoxes() async {
    final boxes = widget.boxes
        .where((b) => !b.trashed && b.text.trim().isNotEmpty)
        .toList();
    if (boxes.isEmpty) {
      _notice(
        'Write in a box in your workspace first, or start with the project brief.',
      );
      return;
    }
    final picked = await Navigator.of(context).push<List<CopyBoxEntry>>(
      MaterialPageRoute(builder: (_) => _BoxPicker(boxes: boxes)),
    );
    if (!mounted || picked == null || picked.isEmpty) return;
    _change(
      () => doc.sections.addAll(
        picked.map((b) => DocumentSection(b.title.trim(), b.text)),
      ),
    );
  }

  void _move(int from, int to) => _change(() {
    final section = doc.sections.removeAt(from);
    doc.sections.insert(to, section);
  });

  Future<void> _preview() async {
    try {
      final sections = doc.preview();
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => _DocumentPreview(doc: doc, sections: sections),
        ),
      );
    } on CopyBoxDataException catch (e) {
      _notice(e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fields = doc.fields;
    return PopScope(
      canPop: leaving || (!dirty && !busy),
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Document editor'),
          actions: [
            TextButton(
              onPressed: busy ? null : _save,
              child: const Text('Save'),
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 760),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 48),
                children: [
                  TextFormField(
                    key: const ValueKey('document-title'),
                    initialValue: doc.title,
                    enabled: !busy,
                    maxLength: copyBoxMaxTitleLength,
                    decoration: const InputDecoration(
                      labelText: 'Document title',
                      counterText: '',
                    ),
                    onChanged: (v) => _change(() => doc.title = v),
                  ),
                  const SizedBox(height: 22),
                  Text(
                    'Sections',
                    style: Theme.of(context).textTheme.titleMedium,
                  ),
                  if (doc.sections.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 12),
                      child: Text(
                        'Choose saved boxes in the order you want them to appear.',
                      ),
                    ),
                  for (final (i, s) in doc.sections.indexed)
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              s.title.isEmpty ? 'Section ${i + 1}' : s.title,
                              style: Theme.of(context).textTheme.titleSmall,
                            ),
                            Text(
                              s.body,
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                            Wrap(
                              alignment: WrapAlignment.end,
                              children: [
                                IconButton(
                                  tooltip: 'Move section ${i + 1} up',
                                  icon: const Icon(Icons.arrow_upward),
                                  onPressed: busy || i == 0
                                      ? null
                                      : () => _move(i, i - 1),
                                ),
                                IconButton(
                                  tooltip: 'Move section ${i + 1} down',
                                  icon: const Icon(Icons.arrow_downward),
                                  onPressed:
                                      busy || i + 1 == doc.sections.length
                                      ? null
                                      : () => _move(i, i + 1),
                                ),
                                IconButton(
                                  tooltip: 'Remove section ${i + 1}',
                                  icon: const Icon(Icons.remove_circle_outline),
                                  onPressed: busy
                                      ? null
                                      : () => _change(
                                          () => doc.sections.removeAt(i),
                                        ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  OutlinedButton.icon(
                    onPressed: busy ? null : _addBoxes,
                    icon: const Icon(Icons.add),
                    label: const Text('Add saved boxes'),
                  ),
                  if (fields.isNotEmpty) ...[
                    const SizedBox(height: 22),
                    Text(
                      'Shared fields',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const Text('Enter each value once for every section.'),
                    for (final name in fields)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: TextFormField(
                          key: ValueKey('field:$name'),
                          initialValue: doc.values[name] ?? '',
                          enabled: !busy,
                          maxLength: 2000,
                          decoration: InputDecoration(
                            labelText: name,
                            counterText: '',
                          ),
                          onChanged: (v) => _change(() => doc.values[name] = v),
                        ),
                      ),
                  ],
                  const SizedBox(height: 22),
                  FilledButton.icon(
                    onPressed: busy || doc.sections.isEmpty ? null : _preview,
                    icon: const Icon(Icons.visibility_outlined),
                    label: const Text('Preview document'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _BoxPicker extends StatefulWidget {
  const _BoxPicker({required this.boxes});
  final List<CopyBoxEntry> boxes;
  @override
  State<_BoxPicker> createState() => _BoxPickerState();
}

class _BoxPickerState extends State<_BoxPicker> {
  final picked = <CopyBoxEntry>{};
  String query = '';
  @override
  Widget build(BuildContext context) {
    final matches = filterEntries(widget.boxes, query: query);
    return Scaffold(
      appBar: AppBar(title: const Text('Add saved boxes')),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: TextField(
                decoration: const InputDecoration(
                  labelText: 'Find a box',
                  prefixIcon: Icon(Icons.search),
                ),
                onChanged: (v) => setState(() => query = v),
              ),
            ),
            Expanded(
              child: ListView.builder(
                itemCount: matches.length,
                itemBuilder: (_, i) {
                  final b = matches[i];
                  return CheckboxListTile(
                    value: picked.contains(b),
                    title: Text(b.title.isEmpty ? 'Untitled box' : b.title),
                    subtitle: Text(
                      b.text,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                    onChanged: (v) => setState(() {
                      if (v == true) {
                        picked.add(b);
                      } else {
                        picked.remove(b);
                      }
                    }),
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(16),
              child: FilledButton(
                onPressed: picked.isEmpty
                    ? null
                    : () => Navigator.pop(context, picked.toList()),
                child: Text(
                  'Add ${picked.length} ${picked.length == 1 ? 'section' : 'sections'}',
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _DocumentPreview extends StatefulWidget {
  const _DocumentPreview({required this.doc, required this.sections});
  final CopyBoxDocument doc;
  final List<DocumentSection> sections;
  @override
  State<_DocumentPreview> createState() => _DocumentPreviewState();
}

class _DocumentPreviewState extends State<_DocumentPreview> {
  bool exporting = false;
  Future<void> _export() async {
    setState(() => exporting = true);
    String? message;
    try {
      if (await saveDocumentPdf(widget.doc)) message = 'PDF saved.';
    } on CopyBoxDataException catch (e) {
      message = e.message;
    } catch (_) {
      message = 'Could not save the PDF. Your document is still open.';
    } finally {
      if (mounted) {
        setState(() => exporting = false);
        if (message != null) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text(message)));
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final missing = widget.doc.missing;
    return Scaffold(
      appBar: AppBar(title: const Text('Document preview')),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: ListView(
              padding: const EdgeInsets.all(22),
              children: [
                Text(
                  widget.doc.displayTitle,
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
                for (final s in widget.sections) ...[
                  const SizedBox(height: 20),
                  if (s.title.isNotEmpty)
                    Text(
                      s.title,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
                  SelectableText(s.body),
                ],
                const SizedBox(height: 24),
                if (missing.isNotEmpty)
                  Text(
                    'Return to the editor and fill in ${missing.join(', ')} to export.',
                  ),
                FilledButton.icon(
                  onPressed: exporting || missing.isNotEmpty ? null : _export,
                  icon: const Icon(Icons.picture_as_pdf_outlined),
                  label: Text(
                    exporting ? 'Preparing document…' : copyBoxPdfAction,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
