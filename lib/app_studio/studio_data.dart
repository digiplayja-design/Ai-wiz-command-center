import 'package:flutter/material.dart';
import 'app_studio_client.dart';

typedef _Row = Map<String, dynamic>;
_Row _map(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : {};
List<_Row> _rows(dynamic v) => v is List ? v.map(_map).toList() : [];
String _title(_Row m) =>
    [m['name'], m['title'], m['purpose'], m['email'], m['sku'], ...m.values]
        .firstWhere(
          (v) => v != null && v.toString().isNotEmpty,
          orElse: () => 'Record',
        )
        .toString();

Map<String, String> studioSourceValues(
  String source,
  Map<String, dynamic> record,
) {
  final data = {...record, ..._map(record['data'])};
  final keys = switch (source) {
    'CRM' => [
      'name',
      'email',
      'phone',
      'company',
      'job_title',
      'address',
      'city',
      'state',
      'postal_code',
      'notes',
    ],
    'Inventory' => [
      'name',
      'sku',
      'category',
      'description',
      'quantity',
      'on_hand',
      'unit',
      'unit_cost',
      'price',
      'sale_price',
      'barcode',
    ],
    'Bookkeeping' => [
      'purpose',
      'category_name',
      'entry_date',
      'kind',
      'amount',
    ],
    '2MEETU' => ['title', 'description', 'duration_minutes', 'url'],
    _ => <String>[],
  };
  final cents = int.tryParse(data['amount_cents'].toString());
  if (cents != null) data['amount'] = (cents / 100).toStringAsFixed(2);
  return {
    for (final k in keys)
      if ((data[k] is String || data[k] is num) &&
          data[k].toString().trim().isNotEmpty)
        k: data[k].toString(),
  };
}

class StudioDataScreen extends StatefulWidget {
  const StudioDataScreen({
    super.key,
    required this.client,
    required this.project,
  });
  final AppStudioClient client;
  final Map<String, dynamic> project;
  @override
  State<StudioDataScreen> createState() => _StudioDataState();
}

class _StudioDataState extends State<StudioDataScreen> {
  late final List<_Row> sections = _rows(widget.project['spec']['collections']);
  late _Row section = sections.first;
  _Row? config;
  List<_Row> rows = [];
  bool shared = false, checkout = false, busy = false, locked = false;
  String booking = '', query = '';
  String? error;
  final price = TextEditingController(), product = TextEditingController();
  String get id => widget.project['id'];
  int get design => widget.project['version'];
  AppStudioClient get client => widget.client;
  bool get valid => mounted && !locked && !client.sessionChanged;
  @override
  void initState() {
    super.initState();
    client.addAccessDeniedListener(_deny);
    _work(_reload);
  }

  @override
  void dispose() {
    client.removeAccessDeniedListener(_deny);
    price.dispose();
    product.dispose();
    super.dispose();
  }

  void _deny() {
    if (!mounted) return;
    final route = ModalRoute.of(context);
    Navigator.of(context).popUntil((r) => r == route || r.isFirst);
    setState(() {
      locked = true;
      rows = [];
      config = null;
      price.clear();
      product.clear();
    });
  }

  Future<void> _work(Future<void> Function() fn) async {
    if (!valid || busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await fn();
    } catch (e) {
      if (valid) setState(() => error = e.toString());
    } finally {
      if (valid) setState(() => busy = false);
    }
  }

  Future<void> _reload() async {
    final result = await client.connections(id);
    if (!valid) return;
    setState(() {
      config = result;
      shared = result['shared'] == true;
      booking = result['booking'] ?? '';
      checkout = result['amount'] != null;
      price.text = checkout ? (result['amount'] / 100).toStringAsFixed(2) : '';
      product.text = result['product'] ?? '';
    });
    await _records();
  }

  Future<void> _records() async {
    final list = await client.records(id, section['id']);
    if (!valid) return;
    if (list['design'] != design) {
      throw const AppStudioException(
        'The design changed. Close this screen and reopen the project.',
      );
    }
    setState(() => rows = _rows(list['rows']));
  }

  Future<bool> _confirm(String title, String message, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: SingleChildScrollView(child: Text(message)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;
  Future<_Row?> _choose(String title, List<_Row> choices) async {
    if (!valid) return null;
    if (choices.isEmpty) {
      throw const AppStudioException(
        'No eligible records were found in this source.',
      );
    }
    return showDialog<_Row>(
      context: context,
      builder: (context) => SimpleDialog(
        title: Text(title),
        children: [
          for (final row in choices)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(context, row),
              child: Text(
                _title(row),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _booking() async {
    final events = await client.source('2MEETU');
    final selected = await _choose(
      'Published 2MEETU events',
      events.where((r) => r['state'] == 'published').toList(),
    );
    if (selected != null && valid) setState(() => booking = selected['url']);
  }

  Future<void> _save() async {
    final account = _map(config?['stripe']);
    final money = price.text.trim();
    final amount = ((double.tryParse(money) ?? 0) * 100);
    if (checkout &&
        (account.isEmpty ||
            !RegExp(r'^\d{1,4}(\.\d{1,2})?$').hasMatch(money) ||
            amount < 50 ||
            product.text.trim().isEmpty)) {
      throw const AppStudioException(
        'Verify your Stripe account and enter the service and price from USD 0.50 to 9,999.99.',
      );
    }
    final label = account['label'],
        type = account['live'] == true ? 'LIVE' : 'TEST',
        name = product.text.trim();
    final summary = [
      shared
          ? 'Invited staff can view, add and edit all live records on the current published version.'
          : 'Keep the app database private to the owner.',
      booking.isEmpty
          ? 'Hide booking link.'
          : 'Show booking link for $booking.',
      if (checkout)
        'Enable $type Stripe Checkout through $label for $name at USD $money per customer request. Existing checkout sessions may still be payable.'
      else
        'Disable new Studio Stripe checkouts.',
    ].join('\n\n');
    if (!await _confirm('Apply portal settings?', summary, 'Apply settings') ||
        !valid) {
      return;
    }
    await client.connections(id, {
      'design': design,
      'version': config!['version'],
      'shared': shared,
      'confirmed': true,
      'slug': booking.isEmpty ? '' : Uri.parse(booking).pathSegments.last,
      'checkout': checkout,
      if (checkout) ...{
        'product': name,
        'amount': amount.round(),
        'account': label,
        'live': account['live'],
      },
    });
    if (!valid) return;
    await _reload();
    if (valid && mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Connections saved.')));
    }
  }

  Future<void> _import(String source) async {
    var items = await client.source(source);
    if (source == 'Bookkeeping') {
      final org = await _choose('Choose your business', items);
      if (!valid || org == null) return;
      items = await client.source(source, business: org['id']);
    }
    final choices = items
        .map((r) => studioSourceValues(source, r))
        .where((v) => v.isNotEmpty)
        .toList();
    final picked = await _choose(
      source == 'Bookkeeping'
          ? 'This month’s entries'
          : 'Choose a $source record',
      choices,
    );
    if (!valid || picked == null) return;
    await _edit(source: Map<String, String>.from(picked));
  }

  Future<void> _edit({_Row? row, Map<String, String>? source}) async {
    final values = await showDialog<_Row>(
      context: context,
      builder: (_) => _RecordForm(
        section: section,
        row: row,
        source: source,
        shared: shared || config?['shared'] == true,
      ),
    );
    if (!valid || values == null) return;
    await client.putRecord(id, section['id'], {
      'id': row?['id'] ?? appRequestKey(),
      'version': row?['version'] ?? 0,
      'design': design,
      'fields': values,
    });
    if (valid) await _records();
  }

  Future<void> _delete(_Row row) async {
    if (!await _confirm(
          'Delete record?',
          'This permanently removes the saved entry from this app.',
          'Delete',
        ) ||
        !valid) {
      return;
    }
    await client.removeRecord(
      id,
      section['id'],
      row['id'],
      design,
      row['version'],
    );
    if (valid) await _records();
  }

  @override
  Widget build(BuildContext context) {
    final visible = rows
        .where(
          (r) => _map(
            r['fields'],
          ).values.join(' ').toLowerCase().contains(query.toLowerCase()),
        )
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Live data & connections'),
        actions: [
          IconButton(
            onPressed: busy || locked ? null : () => _work(_reload),
            tooltip: 'Refresh',
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: locked
          ? const Center(child: Text('Sign in again to view these records.'))
          : SafeArea(
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 840),
                  child: ListView.builder(
                    padding: const EdgeInsets.all(18),
                    itemCount: visible.length + 1,
                    itemBuilder: (context, i) {
                      if (i == 0) {
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              widget.project['name'],
                              style: Theme.of(context).textTheme.headlineSmall,
                            ),
                            const SizedBox(height: 6),
                            const Text(
                              'These are saved records. Edits here never change your sample preview or go to the design model.',
                            ),
                            if (busy) const LinearProgressIndicator(),
                            if (error != null)
                              Padding(
                                padding: const EdgeInsets.symmetric(
                                  vertical: 12,
                                ),
                                child: Text(
                                  error!,
                                  style: TextStyle(
                                    color: Theme.of(context).colorScheme.error,
                                  ),
                                ),
                              ),
                            if (config != null) _connections(),
                            const SizedBox(height: 18),
                            Wrap(
                              spacing: 8,
                              runSpacing: 8,
                              children: [
                                for (final s in sections)
                                  ChoiceChip(
                                    label: Text(s['label']),
                                    selected: s == section,
                                    onSelected: busy
                                        ? null
                                        : (_) => _work(() async {
                                            setState(() {
                                              section = s;
                                              rows = [];
                                              query = '';
                                            });
                                            await _records();
                                          }),
                                  ),
                              ],
                            ),
                            const SizedBox(height: 12),
                            TextField(
                              key: ValueKey(section['id']),
                              decoration: const InputDecoration(
                                prefixIcon: Icon(Icons.search),
                                labelText: 'Search saved records',
                              ),
                              onChanged: (v) => setState(() => query = v),
                            ),
                            const SizedBox(height: 12),
                            Wrap(
                              spacing: 10,
                              runSpacing: 8,
                              children: [
                                FilledButton.icon(
                                  onPressed: busy || config == null
                                      ? null
                                      : () => _work(() => _edit()),
                                  icon: const Icon(Icons.add),
                                  label: Text('Add ${section['singular']}'),
                                ),
                                PopupMenuButton<String>(
                                  enabled: !busy && config != null,
                                  onSelected: (v) => _work(() => _import(v)),
                                  itemBuilder: (_) => [
                                    for (final s in [
                                      'CRM',
                                      'Inventory',
                                      'Bookkeeping',
                                      '2MEETU',
                                    ])
                                      PopupMenuItem(value: s, child: Text(s)),
                                  ],
                                  child: const Padding(
                                    padding: EdgeInsets.all(12),
                                    child: Text('Import from KORLIX ▾'),
                                  ),
                                ),
                              ],
                            ),
                            if (visible.isEmpty && !busy && error == null)
                              const Padding(
                                padding: EdgeInsets.all(24),
                                child: Text('No matching records yet.'),
                              ),
                          ],
                        );
                      }
                      final row = visible[i - 1], fields = _map(row['fields']);
                      return Card(
                        child: ExpansionTile(
                          title: Text(
                            _title(fields),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          childrenPadding: const EdgeInsets.all(16),
                          expandedCrossAxisAlignment:
                              CrossAxisAlignment.stretch,
                          children: [
                            for (final f in _rows(section['fields']))
                              Text('${f['label']} · ${fields[f['id']] ?? '—'}'),
                            Wrap(
                              children: [
                                TextButton(
                                  onPressed: busy
                                      ? null
                                      : () => _work(() => _edit(row: row)),
                                  child: const Text('Edit'),
                                ),
                                TextButton(
                                  onPressed: busy
                                      ? null
                                      : () => _work(() => _delete(row)),
                                  child: const Text('Delete'),
                                ),
                              ],
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
              ),
            ),
    );
  }

  Widget _connections() {
    final account = _map(config?['stripe']);
    final name = account['label'],
        mode = account['live'] == true ? 'Live' : 'Test';
    return Card(
      margin: const EdgeInsets.only(top: 18),
      child: ExpansionTile(
        leading: const Icon(Icons.hub_outlined),
        title: const Text('Portal connections'),
        subtitle: const Text('Staff access, 2MEETU & Stripe'),
        childrenPadding: const EdgeInsets.all(16),
        expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Share collections with staff'),
            subtitle: const Text(
              'Staff can view and edit all collections. Republish the portal after design changes.',
            ),
            value: shared,
            onChanged: busy ? null : (v) => setState(() => shared = v),
          ),
          const Divider(),
          Text(booking.isEmpty ? 'No booking link' : booking),
          Wrap(
            children: [
              TextButton(
                onPressed: busy ? null : () => _work(_booking),
                child: const Text('Choose 2MEETU event'),
              ),
              if (booking.isNotEmpty)
                TextButton(
                  onPressed: busy ? null : () => setState(() => booking = ''),
                  child: const Text('Remove link'),
                ),
            ],
          ),
          const Divider(),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Stripe Checkout'),
            subtitle: Text(
              account.isEmpty
                  ? 'Connect an eligible Stripe merchant through 2MEETU first.'
                  : '$name · $mode payments for customer requests',
            ),
            value: checkout,
            onChanged: busy || account.isEmpty && !checkout
                ? null
                : (v) => setState(() => checkout = v),
          ),
          if (checkout) ...[
            TextField(
              controller: product,
              maxLength: 100,
              decoration: const InputDecoration(
                labelText: 'Service or product',
              ),
            ),
            TextField(
              controller: price,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: const InputDecoration(labelText: 'USD per request'),
            ),
            const Text(
              'Remove any external payment link in the customer portal to show Stripe Checkout.',
            ),
          ],
          const SizedBox(height: 12),
          FilledButton.tonal(
            onPressed: busy ? null : () => _work(_save),
            child: const Text('Review & apply settings'),
          ),
        ],
      ),
    );
  }
}

class _RecordForm extends StatefulWidget {
  const _RecordForm({
    required this.section,
    required this.row,
    required this.source,
    required this.shared,
  });
  final _Row section;
  final _Row? row;
  final Map<String, String>? source;
  final bool shared;
  @override
  State<_RecordForm> createState() => _RecordState();
}

class _RecordState extends State<_RecordForm> {
  final key = GlobalKey<FormState>();
  final controls = <String, TextEditingController>{};
  late final fields = _rows(widget.section['fields']);
  @override
  void initState() {
    super.initState();
    for (final f in fields) {
      final id = f['id'], kind = f['type'];
      String v = _map(widget.row?['fields'])[id] ?? widget.source?[id] ?? '';
      if (kind == 'checkbox') v = v == 'true' ? 'true' : 'false';
      if (kind == 'select' && !(f['options'] as List).contains(v)) v = '';
      controls[id] = TextEditingController(text: v);
    }
  }

  @override
  void dispose() {
    for (final c in controls.values) {
      c.dispose();
    }
    super.dispose();
  }

  Widget input(_Row f) {
    final controller = controls[f['id']]!, kind = f['type'];
    final required = f['required'] == true;
    final label = f['label'] + (required ? ' *' : '');
    String? validate(String? s) {
      final v = s?.trim() ?? '';
      if (v.isEmpty) return required ? 'Enter a value' : null;
      if (kind == 'number' &&
          !RegExp(r'^-?\d{1,12}(\.\d{1,6})?$').hasMatch(v)) {
        return 'Enter a number';
      }
      if (kind == 'date' &&
          (v.length != 10 ||
              DateTime.tryParse(v)?.toIso8601String().split('T').first != v)) {
        return 'Use YYYY-MM-DD';
      }
      if (v.length > 600) return 'Use up to 600 characters';
      return null;
    }

    if (kind == 'checkbox') {
      return CheckboxListTile(
        contentPadding: EdgeInsets.zero,
        title: Text(label),
        value: controller.text == 'true',
        onChanged: (v) => setState(() => controller.text = v.toString()),
      );
    }
    if (kind == 'select') {
      return DropdownButtonFormField<String>(
        isExpanded: true,
        initialValue: controller.text,
        validator: validate,
        decoration: InputDecoration(labelText: label),
        items: [
          for (final v in ['', ...f['options']])
            DropdownMenuItem<String>(
              value: v,
              child: Text(v == '' ? 'Choose' : v),
            ),
        ],
        onChanged: (v) => controller.text = v ?? '',
      );
    }
    return TextFormField(
      controller: controller,
      validator: validate,
      maxLength: 600,
      keyboardType: kind == 'number'
          ? const TextInputType.numberWithOptions(decimal: true, signed: true)
          : TextInputType.text,
      decoration: InputDecoration(
        labelText: label,
        hintText: kind == 'date' ? 'YYYY-MM-DD' : null,
        counterText: '',
        suffixIcon: widget.source == null
            ? null
            : PopupMenuButton<String>(
                tooltip: 'Use source field',
                icon: const Icon(Icons.input),
                onSelected: (s) => controller.text = s,
                itemBuilder: (_) => [
                  for (final e in widget.source!.entries)
                    PopupMenuItem(
                      value: e.value,
                      child: Text(
                        '${e.key} · ${e.value}',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                ],
              ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(
      (widget.row == null ? 'Add ' : 'Edit ') + widget.section['singular'],
    ),
    content: SingleChildScrollView(
      child: SizedBox(
        width: 460,
        child: Form(
          key: key,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (widget.source != null)
                const Text(
                  'Review the suggested matches. Tap the field icon to choose a different value. Only saved fields are copied.',
                ),
              if (widget.shared)
                const Text('Invited staff may be able to see these records.'),
              for (final f in fields)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: input(f),
                ),
            ],
          ),
        ),
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: () {
          if (key.currentState!.validate()) {
            Navigator.pop(context, {
              for (final e in controls.entries) e.key: e.value.text.trim(),
            });
          }
        },
        child: const Text('Save record'),
      ),
    ],
  );
}
