import 'dart:async';

import 'package:flutter/material.dart';

import 'workforce_client.dart';
import 'workforce_style.dart';

/// Owner-only, read-only status. The existing workforce poll supplies snapshots.
class WorkforceAiPanel extends StatefulWidget {
  const WorkforceAiPanel({
    super.key,
    required this.snapshot,
    required this.failed,
    required this.onRefresh,
  });

  final WfJson snapshot;
  final bool failed;
  final VoidCallback? onRefresh;

  @override
  State<WorkforceAiPanel> createState() => _WorkforceAiPanelState();
}

class _WorkforceAiPanelState extends State<WorkforceAiPanel> {
  // The server decides whether a lease is active. Expire snapshots locally too
  // if two 30-second refreshes are missed, even with no human clocked in.
  static const _ttl = Duration(seconds: 75);
  static const _labels = <String, (String, Color)>{
    'working': ('Working', WfStyle.cyan),
    'attention': ('Needs attention', WfStyle.danger),
    'queued': ('Queued', WfStyle.violet),
    'waiting': ('Waiting', WfStyle.gold),
    'available': ('Available', WfStyle.muted),
    'offline': ('Offline', WfStyle.muted),
    'unknown': ('Unconfirmed', WfStyle.gold),
  };
  Timer? _timer;
  DateTime? _asOf;
  bool _expired = true, _all = false;

  @override
  void initState() {
    super.initState();
    _checkAge();
  }

  @override
  void didUpdateWidget(WorkforceAiPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.snapshot != widget.snapshot) _checkAge();
  }

  void _checkAge() {
    _timer?.cancel();
    _asOf = DateTime.tryParse('${widget.snapshot['as_of']}')?.toLocal();
    final age = _asOf == null ? _ttl : DateTime.now().difference(_asOf!);
    _expired = age >= _ttl || age < const Duration(seconds: -15);
    if (!_expired) {
      _timer = Timer(_ttl - age, () {
        if (mounted) setState(() => _expired = true);
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  String _when(DateTime stamp) {
    final day = MaterialLocalizations.of(context).formatShortDate(stamp);
    return '$day · ${TimeOfDay.fromDateTime(stamp).format(context)}';
  }

  @override
  Widget build(BuildContext context) {
    final raw = widget.snapshot['agents'];
    if (raw is! List) return const SizedBox.shrink();
    final agents = raw.whereType<WfJson>().toList();
    if (agents.isEmpty) return const SizedBox.shrink();
    final stale = _expired || widget.failed;
    String status(WfJson row) => !stale && _labels.containsKey(row['status'])
        ? row['status'] as String
        : 'unknown';
    final ordered = [
      for (final k in _labels.keys)
        ...agents.where((a) => status(a) == k),
    ];
    final working = agents.where((a) => status(a) == 'working').length;
    final visible = _all ? ordered : ordered.take(3);
    return LayoutBuilder(
      builder: (context, box) {
        final columns = box.maxWidth >= 1000 ? 3 : box.maxWidth >= 650 ? 2 : 1;
        final width = (box.maxWidth - 12 * (columns - 1)) / columns;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.hub_outlined, color: WfStyle.violet),
                const SizedBox(width: 10),
                const Expanded(
                  child: Text(
                    'AI workforce',
                    style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700),
                  ),
                ),
                IconButton(
                  onPressed: widget.onRefresh,
                  tooltip: 'Refresh AI status',
                  icon: const Icon(Icons.refresh),
                ),
              ],
            ),
            Text(
              stale ? 'Status unavailable' : '$working of ${agents.length} working',
              style: TextStyle(
                fontSize: 18,
                color: stale ? WfStyle.gold : WfStyle.cyan,
                fontWeight: FontWeight.w700,
              ),
            ),
            if (_asOf != null)
              Text(
                'Last checked ${_when(_asOf!)} · local time',
                style: const TextStyle(fontSize: 12, color: WfStyle.muted),
              ),
            if (stale)
              const Text('Refresh to check current activity.')
            else ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final k in _labels.keys.skip(1))
                    if (agents.any((a) => status(a) == k))
                      WfBadge(
                        '${_labels[k]!.$1} · ${agents.where((a) => status(a) == k).length}',
                        color: _labels[k]!.$2,
                      ),
                ],
              ),
            ],
            const SizedBox(height: 16),
            Wrap(
              spacing: 12,
              runSpacing: 12,
              children: [
                for (final a in visible)
                  SizedBox(width: width, child: _row(a, status(a))),
              ],
            ),
            if (agents.length > 3)
              TextButton.icon(
                onPressed: () => setState(() => _all = !_all),
                icon: Icon(_all ? Icons.expand_less : Icons.expand_more),
                label: Text(_all ? 'Show fewer' : 'Show all ${agents.length} agents'),
              ),
          ],
        );
      },
    );
  }

  Widget _row(WfJson a, String status) {
    final label = _labels[status]!;
    final name = '${a['name'] ?? 'AI agent'}';
    final changed = DateTime.tryParse('${a['updated_at']}')?.toLocal();
    final image = '${a['avatar_url'] ?? ''}';
    final fallback = ColoredBox(
      color: WfStyle.line,
      child: Center(child: Text(name.isEmpty ? 'AI' : name[0])),
    );
    final portrait = RegExp(
      r'^https://chee-chai-chee-backend\.onrender\.com/social/ai-team/avatars/[a-z0-9_]+\.webp$',
    ).hasMatch(image);
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: WfStyle.raised,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              ClipOval(
                child: SizedBox.square(
                  dimension: 42,
                  child: portrait
                      ? Image.network(
                          image,
                          fit: BoxFit.cover,
                          excludeFromSemantics: true,
                          errorBuilder: (_, _, _) => fallback,
                        )
                      : fallback,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(name, style: const TextStyle(fontWeight: FontWeight.w700)),
                    Text(
                      '${a['department']} · ${a['role']}',
                      style: const TextStyle(fontSize: 12, color: WfStyle.muted),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          WfBadge(label.$1, color: label.$2, dot: true),
          if (status != 'unknown') ...[
            if ('${a['activity'] ?? ''}'.trim().isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('${a['activity']}'),
              ),
            if (changed != null)
              Text(
                'Updated ${_when(changed)}',
                style: const TextStyle(fontSize: 12, color: WfStyle.muted),
              ),
          ],
        ],
      ),
    );
  }
}
