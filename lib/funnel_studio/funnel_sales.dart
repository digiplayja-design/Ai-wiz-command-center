import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../workforce/workforce_style.dart';
import 'funnel_client.dart';

part 'funnel_deal.dart';
part 'funnel_experiment.dart';

typedef _Row = Map<String, dynamic>;
typedef SalesConfirm = Future<bool> Function(String, String, String);
const _stages = {
  'new': 'New',
  'in_review': 'In review',
  'qualified': 'Qualified',
  'won': 'Won',
  'lost': 'Lost',
};
const _steps = {
  '': 'No milestone',
  'conversation': 'Conversation',
  'demo': 'Demo',
  'discovery': 'Discovery',
  'proposal': 'Proposal',
  'pilot': 'Pilot',
  'recurring': 'Recurring client',
  'renewal': 'Renewal',
};
const _gap = SizedBox(height: 14);
const _titleStyle = TextStyle(
  fontWeight: FontWeight.w700,
  fontSize: 18,
  letterSpacing: -.35,
);
const _small = TextStyle(color: WfStyle.muted, fontSize: 13, height: 1.45);
List<_Row> _rows(dynamic list) => [
  for (final x in list ?? []) Map<String, dynamic>.from(x as Map),
];
String _usd(dynamic cents) {
  if (cents == null) return 'Unpriced';
  final n = (cents as num).toInt();
  final digits = (n ~/ 100).toString().replaceAllMapped(
    RegExp(r'\B(?=(\d{3})+(?!\d))'),
    (_) => ',',
  );
  return '\$$digits${n % 100 == 0 ? '' : '.${(n % 100).toString().padLeft(2, '0')}'}';
}

String _rate(num a, num b) =>
    b == 0 ? '—' : '${(100 * a / b).toStringAsFixed(1)}%';
String _time(dynamic v) {
  final date = DateTime.tryParse('$v')?.toLocal();
  if (date == null) return 'No due date';
  return '${date.month}/${date.day}/${date.year} · ${date.hour % 12 == 0 ? 12 : date.hour % 12}:${date.minute.toString().padLeft(2, '0')} ${date.hour < 12 ? 'AM' : 'PM'}';
}

String _readable(dynamic v) => v.toString().replaceAll('_', ' ');
Widget _box(List<Widget> children, {Color? edge, Color? background}) =>
    Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: background ?? WfStyle.surface,
        border: Border.all(color: edge ?? WfStyle.line),
        borderRadius: BorderRadius.circular(18),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: children,
      ),
    );
Widget _group(List<Widget> actions) => Wrap(
  spacing: 8,
  runSpacing: 8,
  crossAxisAlignment: WrapCrossAlignment.center,
  children: actions,
);
Widget _error(String message, VoidCallback retry) => _box([
  Text(message, style: const TextStyle(color: WfStyle.danger)),
  TextButton(onPressed: retry, child: const Text('Try again')),
], edge: WfStyle.danger);
Widget _tile(String label, String value, Color color) => Container(
  padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 12),
  decoration: BoxDecoration(
    gradient: LinearGradient(
      colors: [color.withValues(alpha: .10), WfStyle.surface],
      begin: Alignment.topLeft,
      end: Alignment.bottomRight,
    ),
    border: Border.all(color: color.withValues(alpha: .3)),
    borderRadius: BorderRadius.circular(16),
  ),
  child: Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: _small),
      const SizedBox(height: 8),
      FittedBox(
        fit: BoxFit.scaleDown,
        child: Text(
          value,
          style: TextStyle(
            color: color,
            fontSize: 24,
            fontWeight: FontWeight.w800,
          ),
        ),
      ),
    ],
  ),
);
Widget _tiles(List<Widget> tiles) => LayoutBuilder(
  builder: (_, b) {
    final cols = b.maxWidth >= 760
        ? 4
        : b.maxWidth < 235
        ? 1
        : 2;
    return Wrap(
      spacing: 10,
      runSpacing: 10,
      children: [
        for (final t in tiles)
          SizedBox(width: (b.maxWidth - 10 * (cols - 1)) / cols, child: t),
      ],
    );
  },
);
Widget _meter(
  String title,
  String summary,
  num count,
  num total,
  Color color,
) => Padding(
  padding: const EdgeInsets.only(top: 15),
  child: Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      _group([
        Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
        Text(summary, style: _small),
      ]),
      const SizedBox(height: 7),
      LinearProgressIndicator(
        value: total > 0 ? (count / total).clamp(0, 1).toDouble() : 0,
        color: color,
        backgroundColor: WfStyle.line,
        minHeight: 6,
        borderRadius: BorderRadius.circular(4),
      ),
    ],
  ),
);

class FunnelSales extends StatefulWidget {
  const FunnelSales({
    super.key,
    required this.client,
    required this.id,
    required this.onOpenDeal,
    required this.onTab,
    this.results = false,
  });
  final FunnelClient client;
  final String id;
  final Future<void> Function(String) onOpenDeal;
  final ValueChanged<String> onTab;
  final bool results;
  @override
  State<FunnelSales> createState() => _FunnelSalesState();
}

class _FunnelSalesState extends State<FunnelSales> {
  final _search = TextEditingController();
  int _days = 0, _offset = 0, _op = 0;
  String _filter = 'all', _query = '';
  String? _failure;
  _Row? _board;
  bool _busy = false;
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(FunnelSales old) {
    super.didUpdateWidget(old);
    if (old.client != widget.client || old.id != widget.id) {
      _search.clear();
      _filter = 'all';
      _days = 0;
      _offset = 0;
      _query = '';
      _load();
    }
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final stamp = ++_op;
    setState(() {
      _failure = null;
      _busy = true;
      _board = null;
    });
    try {
      final result = await widget.client.request(
        'GET',
        '/${widget.id}/sales',
        query: {
          'days': '$_days',
          'filter': _filter,
          'search': _query,
          'offset': '$_offset',
        },
      );
      if (mounted && stamp == _op) setState(() => _board = result);
    } catch (e) {
      if (mounted && stamp == _op) setState(() => _failure = e.toString());
    } finally {
      if (mounted && stamp == _op) setState(() => _busy = false);
    }
  }

  void _apply(String filter, {bool clear = false}) {
    if (clear) _search.clear();
    _query = _search.text.trim();
    _filter = filter;
    _offset = 0;
    _load();
  }

  Future<void> _open(String id) async {
    final op = _op;
    await widget.onOpenDeal(id);
    if (mounted && op == _op) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final b = _board;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _group([
          Icon(
            widget.results
                ? Icons.insights_rounded
                : Icons.view_kanban_outlined,
            color: WfStyle.cyan,
          ),
          Text(
            widget.results ? 'Sales results' : 'Sales desk',
            style: _titleStyle.copyWith(fontSize: 23),
          ),
          IconButton(
            onPressed: _busy ? null : _load,
            tooltip: 'Refresh sales',
            icon: const Icon(Icons.refresh),
          ),
        ]),
        const Text(
          'Group by inquiry date in UTC. Values are recorded in USD.',
          style: _small,
        ),
        _gap,
        _group([
          for (final d in [0, 7, 30, 90])
            ChoiceChip(
              label: Text(d == 0 ? 'All time' : '$d days'),
              selected: _days == d,
              onSelected: (_) {
                _days = d;
                _offset = 0;
                _load();
              },
            ),
        ]),
        _gap,
        if (_busy) const LinearProgressIndicator(),
        if (_failure != null) _error(_failure!, _load),
        if (b != null) ...[
          _metrics(b['metrics']),
          _gap,
          if (widget.results) _results(b) else ..._desk(b),
        ],
      ],
    );
  }

  Widget _metrics(_Row m) => _tiles([
    _tile('Open deals', '${m['open_count']}', WfStyle.cyan),
    _tile('Pipeline', _usd(m['pipeline']), WfStyle.violet),
    _tile('Won value', _usd(m['won_value']), WfStyle.cyan),
    widget.results
        ? _tile(
            'Won / closed',
            _rate(m['won'], m['won'] + m['lost']),
            WfStyle.gold,
          )
        : _tile(
            'Due now',
            '${m['overdue']}',
            m['overdue'] == 0 ? WfStyle.cyan : WfStyle.gold,
          ),
  ]);
  List<Widget> _desk(_Row b) {
    final m = b['metrics'],
        rows = _rows(b['rows']),
        matched = b['matched'] as int;
    final suggestions = _rows(b['actions']);
    final choices = {
      'all': 'All · ${m['total']}',
      'due': 'Due · ${m['overdue']}',
      'open': 'Open · ${m['open_count']}',
      'unscheduled': 'No date · ${m['unscheduled']}',
      'new': 'New · ${m['new_count']}',
      'in_review': 'In review · ${m['reviewing']}',
      'qualified': 'Qualified · ${m['qualified']}',
      'won': 'Won · ${m['won']}',
      'lost': 'Lost · ${m['lost']}',
    };
    return [
      if (suggestions.isNotEmpty)
        _box([
          const Text('Next actions', style: _titleStyle),
          for (final a in suggestions)
            TextButton.icon(
              onPressed: () => a['filter'] == 'test'
                  ? widget.onTab('A/B test')
                  : _apply(a['filter'], clear: true),
              icon: const Icon(Icons.arrow_forward_rounded, size: 17),
              label: Text(a['text']),
            ),
        ], edge: WfStyle.cyan.withValues(alpha: .4)),
      _group([
        for (final entry in choices.entries)
          ChoiceChip(
            selected: _filter == entry.key,
            onSelected: (_) => _apply(entry.key),
            label: Text(entry.value),
          ),
      ]),
      _gap,
      TextField(
        controller: _search,
        maxLength: 120,
        onSubmitted: (_) => _apply(_filter),
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          counterText: '',
          labelText: 'Find a deal',
          hintText: 'Name, email, source or teammate',
          suffixIcon: IconButton(
            tooltip: 'Search sales',
            icon: const Icon(Icons.search),
            onPressed: () => _apply(_filter),
          ),
        ),
      ),
      _gap,
      if (rows.isEmpty)
        _box([
          Text(
            m['total'] == 0
                ? 'No inquiries in this period'
                : 'No matching deals',
            style: _titleStyle,
          ),
          _gap,
          if (m['total'] == 0) ...[
            const Text(
              'Rehearse your form, then share a campaign link to track its first inquiry.',
              style: _small,
            ),
            _group([
              TextButton(
                onPressed: () => widget.onTab('Rehearsal'),
                child: const Text('Rehearse form'),
              ),
              TextButton(
                onPressed: () => widget.onTab('Campaign links'),
                child: const Text('Campaign links'),
              ),
            ]),
          ] else
            TextButton(
              onPressed: () => _apply('all', clear: true),
              child: const Text('Show all deals'),
            ),
        ]),
      if (rows.isNotEmpty) ...[
        Text(
          '${_offset + 1}–${_offset + rows.length} of $matched · Due first, then new inquiries',
          style: _small,
        ),
        _gap,
      ],
      for (final x in rows) _deal(x),
      if (_offset > 0 || _offset + rows.length < matched)
        _group([
          if (_offset > 0)
            OutlinedButton(
              onPressed: () {
                _offset -= 40;
                _load();
              },
              child: const Text('Previous 40'),
            ),
          if (_offset + rows.length < matched)
            OutlinedButton(
              onPressed: () {
                _offset += 40;
                _load();
              },
              child: const Text('Next 40'),
            ),
        ]),
    ];
  }

  Widget _deal(_Row x) {
    final due = x['priority'] == 0;
    final color = due
        ? WfStyle.gold
        : x['status'] == 'won'
        ? WfStyle.cyan
        : WfStyle.violet;
    return _box([
      _group([
        Text(x['name'], style: _titleStyle),
        WfBadge(_stages[x['status']]!, color: color),
        if (x['amount_cents'] != null)
          Text(
            _usd(x['amount_cents']),
            style: TextStyle(fontWeight: FontWeight.w700, color: color),
          ),
      ]),
      const SizedBox(height: 6),
      Text(
        [
          x['source'],
          if (x['crm'] == true) 'CRM',
          if ((x['milestone'] ?? '') != '') _steps[x['milestone']],
          if (x['assignee'] != null)
            '${x['assignee']} · ${_readable(x['task_status'])}',
          if (x['booking_state'] != null)
            '2MEETU · ${_readable(x['booking_state'])}',
        ].join('  /  '),
        style: _small,
      ),
      _gap,
      Text(x['suggestion'], style: const TextStyle(height: 1.4)),
      _gap,
      _group([
        FilledButton.tonalIcon(
          onPressed: () => _open(x['id']),
          icon: const Icon(Icons.arrow_outward, size: 16),
          label: const Text('Open deal'),
        ),
        if (x['is_open'] == true)
          Text(
            '${due ? 'Due · ' : ''}${_time(x['due_at'])}',
            style: _small.copyWith(color: due ? WfStyle.gold : WfStyle.muted),
          ),
      ]),
    ], edge: due ? WfStyle.gold.withValues(alpha: .5) : null);
  }

  Widget _results(_Row b) {
    final m = b['metrics'],
        n = m['total'] as int,
        sources = _rows(b['sources']),
        campaigns = _rows(b['campaigns']);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _box([
          const Text('From inquiry to sale', style: _titleStyle),
          _gap,
          Text(
            '$n inquiries  ·  ${_rate(m['won'], n)} won  ·  ${m['booked']} linked bookings',
          ),
          if (_days == 0)
            Text(
              '${b['page_requests']} page requests  ·  ${_rate(n, b['page_requests'])} inquiry rate',
              style: _small,
            ),
          for (final entry in {
            'New': m['new_count'],
            'In review': m['reviewing'],
            'Qualified': m['qualified'],
            'Won': m['won'],
            'Lost': m['lost'],
          }.entries)
            _meter(
              entry.key,
              '${entry.value} · ${_rate(entry.value, n)}',
              entry.value,
              n,
              entry.key == 'Lost' ? WfStyle.pink : WfStyle.cyan,
            ),
          _gap,
          const Text(
            'Each inquiry counts once at its current stage. Requests can include repeat visits and bots. Won value is owner-entered and does not verify payment.',
            style: _small,
          ),
          if (m['unpriced_wins'] > 0)
            Text(
              '${m['unpriced_wins']} won deals have no recorded value.',
              style: const TextStyle(color: WfStyle.gold),
            ),
        ]),
        if (_rows(b['weekly']).isNotEmpty)
          _box([
            const Text('Weekly performance', style: _titleStyle),
            const Text(
              'Up to eight weeks with inquiries, starting Monday UTC. Bars show the share won so far.',
              style: _small,
            ),
            for (final x in _rows(b['weekly']))
              _meter(
                x['week'],
                '${x['won']} of ${x['n']} won',
                x['won'],
                x['n'],
                WfStyle.violet,
              ),
          ]),
        if (_rows(b['milestones']).isNotEmpty)
          _box([
            const Text('Current milestones', style: _titleStyle),
            for (final x in _rows(b['milestones']))
              _meter(
                _steps[x['milestone']]!,
                '${x['n']} deals · ${x['won']} won',
                x['n'],
                n,
                WfStyle.cyan,
              ),
          ]),
        _box([
          const Text('Top sources', style: _titleStyle),
          const Text(
            'Up to 20 sources by won value. Source labels come from the page URL.',
            style: _small,
          ),
          if (sources.isEmpty) const Text('Waiting for your first inquiry.'),
          for (final x in sources)
            _meter(
              x['source'],
              '${x['won']} of ${x['leads']} won · ${_usd(x['won_value'])}',
              x['won'],
              x['leads'],
              WfStyle.cyan,
            ),
        ]),
        _box([
          const Text('Campaign returns', style: _titleStyle),
          const Text(
            'Up to 50 campaigns with tracked links or reported spend. Compare recorded wins with spend entered for the period. Missing days can skew the ratio.',
            style: _small,
          ),
          for (final c in campaigns) ...[
            const Divider(height: 28),
            Text(
              '${c['name']} · ${c['platform']}',
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
            Text(
              '${c['leads']} inquiries · ${c['won']} won · ${_usd(c['won_value'])}',
            ),
            Text(
              c['spend_cents'] == null
                  ? 'No spend reported'
                  : '${_usd(c['spend_cents'])} spent across ${c['report_days']} reported days',
              style: _small,
            ),
            if ((c['spend_cents'] ?? 0) > 0)
              Text(
                '${(c['won_value'] / c['spend_cents']).toStringAsFixed(2)}× won value / spend',
                style: const TextStyle(color: WfStyle.cyan),
              ),
          ],
          _group([
            TextButton(
              onPressed: () => widget.onTab('Campaign links'),
              child: const Text('Manage links'),
            ),
            TextButton(
              onPressed: () => widget.onTab('Ads workspace'),
              child: const Text('Ads workspace'),
            ),
          ]),
        ]),
        if (_rows(b['losses']).isNotEmpty)
          _box([
            const Text('Top reasons for lost deals', style: _titleStyle),
            for (final loss in _rows(b['losses']))
              Text('${loss['n']} × ${loss['reason']}'),
          ]),
        _group([
          OutlinedButton(
            onPressed: () => widget.onTab('Sales desk'),
            child: const Text('Review deals'),
          ),
          FilledButton(
            onPressed: () => widget.onTab('A/B test'),
            child: const Text('Compare two offers'),
          ),
        ]),
      ],
    );
  }
}
