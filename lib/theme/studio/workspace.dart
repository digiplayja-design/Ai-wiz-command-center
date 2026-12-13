import 'dart:async';
import 'package:flutter/material.dart';
import '../../navigation/home_tool_catalog.dart';
import '../korlix_action_grid.dart';
import '../korlix_action_button.dart';
import '../korlix_theme.dart';
import 'keys.dart';
import 'look.dart';
import 'surfaces.dart';

const pinDefaults = <HomeLayout, List<String>>{
  HomeLayout.original: ['Upload', 'Voice', 'Camera Ask', 'More tools'],
  HomeLayout.everyday: [
    'App Studio',
    'Contacts CRM',
    'Funnel Studio',
    'KORLIX 2MEETU',
    'Camera Ask',
  ],
  HomeLayout.sales: [
    'Contacts CRM',
    'Funnel Studio',
    'KORLIX 2MEETU',
    'Live Convo',
    'Business Directory',
  ],
  HomeLayout.creator: [
    'Imagine a picture',
    'Music Studio',
    'App Studio',
    'Logo Studio',
    'Improve my picture',
    'Camera Ask',
  ],
};
List<HomeToolEntry> layoutTools(HubLook look, List<HomeToolEntry> available) {
  final result = <HomeToolEntry>[];
  final allowed = {for (final t in available) t.identity: t};
  for (final name in [
    ...look.pins,
    ...pinDefaults[look.layout]!,
    ...available.map((t) => t.label),
  ]) {
    final entry = allowed[homeToolIdentity(name)];
    if (entry != null && !result.contains(entry)) result.add(entry);
    if (result.length == 4) break;
  }
  return result;
}

String displayTool(String name) => switch (name) {
  'Create an App' || 'Create an app' || 'Build an app' => 'App Studio',
  'KORLIX 2MEETU' => '2MEETU',
  'Contacts CRM' => 'CRM',
  'Live Convo' => 'Talk to Rici',
  _ => name,
};
IconData toolGlyph(String name) => switch (name) {
  'Upload' => Icons.file_upload_outlined,
  'Voice' => Icons.mic_rounded,
  'Camera Ask' => Icons.camera_alt_rounded,
  'Live Convo' => Icons.graphic_eq_rounded,
  'More tools' => Icons.grid_view_rounded,
  'Imagine a picture' => Icons.image_rounded,
  'Improve my picture' => Icons.auto_fix_high_rounded,
  'Create a video' || 'Create Video' => Icons.movie_creation_rounded,
  'Business Directory' => Icons.storefront_rounded,
  'AI Receptionist' => Icons.support_agent_rounded,
  _ => korlixToolIcon(name),
};

class DeskSummary {
  const DeskSummary({
    this.leads,
    this.meetings,
    this.next,
    this.project,
    this.title,
  });
  final int? leads, meetings;
  final DateTime? next;
  final String? project, title;
  static DeskSummary sales(
    Map<String, dynamic>? counts,
    Map<String, dynamic>? details,
    DateTime now,
  ) {
    final categories = counts?['categories'];
    final raw = details?['bookings'];
    final appointments = <DateTime>[];
    if (raw is List) {
      for (final b in raw.whereType<Map>()) {
        if (b['state'] != 'confirmed') continue;
        final start = DateTime.tryParse('${b['starts_at']}')?.toLocal();
        if (start != null && start.isAfter(now)) appointments.add(start);
      }
    }
    appointments.sort();
    return DeskSummary(
      leads: categories is Map
          ? int.tryParse('${categories['lead'] ?? 0}')
          : null,
      meetings: raw is List
          ? appointments.where((d) => DateUtils.isSameDay(d, now)).length
          : null,
      next: appointments.firstOrNull,
    );
  }
}

typedef LoadDesk = Future<DeskSummary> Function(HomeLayout mode);

/// Every shortcut resolves against the current authenticated tool list.
class StudioWorkspace extends StatefulWidget {
  const StudioWorkspace({
    super.key,
    required this.look,
    required this.available,
    required this.onOpen,
    required this.onEdit,
    required this.resume,
    required this.load,
    required this.busy,
    this.locked = const {},
    this.onAll,
    this.onCompose,
  });
  final HubLook look;
  final List<HomeToolEntry> available;
  final Future<void> Function(HomeToolEntry) onOpen;
  final VoidCallback onEdit;
  final VoidCallback? onAll, onCompose;
  final Future<void> Function(String) resume;
  final LoadDesk load;
  final bool busy;
  final Set<String> locked;
  @override
  State<StudioWorkspace> createState() => _StudioWorkspaceState();
}

class _StudioWorkspaceState extends State<StudioWorkspace>
    with WidgetsBindingObserver {
  DeskSummary? summary;
  bool refreshing = false;
  int seq = 0;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _refresh();
  }

  @override
  void dispose() {
    seq++;
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !refreshing) _refresh();
  }

  @override
  void didUpdateWidget(StudioWorkspace oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.look.layout != oldWidget.look.layout) {
      summary = null;
      _refresh();
    }
  }

  Future<void> _refresh() async {
    final lane = ++seq;
    final layout = widget.look.layout;
    if (layout != HomeLayout.sales && layout != HomeLayout.creator) {
      refreshing = false;
      return;
    }
    setState(() => refreshing = true);
    DeskSummary? result;
    try {
      result = await widget.load(layout);
    } catch (_) {
      /* Local launchers remain usable offline. */
    }
    if (mounted && lane == seq) {
      setState(() {
        summary = result;
        refreshing = false;
      });
    }
  }

  HomeToolEntry? find(String label) => widget.available
      .where((e) => e.identity == homeToolIdentity(label))
      .firstOrNull;
  Future<void> open(String label) async {
    final tool = find(label);
    if (tool == null || widget.busy) return;
    await widget.onOpen(tool);
    if (mounted &&
        !refreshing &&
        [
          'Contacts CRM',
          'KORLIX 2MEETU',
          'App Studio',
          'Funnel Studio',
        ].contains(label)) {
      await _refresh();
    }
  }

  @override
  Widget build(BuildContext context) {
    final look = widget.look;
    final c = korlixSkinOf(context);
    final layout = look.layout;
    final project = summary?.project;
    final creator = layout == HomeLayout.creator;
    final sales = layout == HomeLayout.sales;
    final next = summary?.next;
    final pins = layoutTools(look, widget.available);
    Widget launch(String tool, String label, IconData icon) => SizedBox(
      width: double.infinity,
      child: OutlinedButton.icon(
        onPressed: widget.busy ? null : () => open(tool),
        icon: Icon(icon),
        label: Text(label, textAlign: TextAlign.center),
      ),
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  layout == HomeLayout.everyday ? 'My tools' : layout.title,
                  style: TextStyle(
                    fontSize: 22,
                    color: c.text,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
              if (widget.onAll != null)
                IconButton(
                  tooltip: 'All tools',
                  onPressed: widget.onAll,
                  icon: const Icon(Icons.search_rounded),
                ),
              if (creator || sales)
                IconButton(
                  tooltip: 'Refresh',
                  onPressed: refreshing ? null : _refresh,
                  icon: const Icon(Icons.refresh),
                ),
              IconButton(
                tooltip: 'Edit home layout',
                onPressed: widget.onEdit,
                icon: const Icon(Icons.tune),
              ),
            ],
          ),
          if (refreshing) const LinearProgressIndicator(),
          const SizedBox(height: 8),
          if (sales) ...[
            launch(
              'Contacts CRM',
              summary?.leads == null
                  ? 'Contacts and follow-ups'
                  : '${summary!.leads} leads · Open CRM',
              Icons.people_alt_rounded,
            ),
            const SizedBox(height: 8),
            launch(
              'KORLIX 2MEETU',
              summary?.meetings == null
                  ? 'Open 2MEETU'
                  : '${summary!.meetings} remaining today${next == null ? '' : ' · Next ${MaterialLocalizations.of(context).formatShortDate(next)} ${TimeOfDay.fromDateTime(next).format(context)}'}',
              Icons.calendar_month,
            ),
            const SizedBox(height: 10),
          ],
          StudioHero(
            look: look,
            label: creator
                ? (project == null
                      ? 'Open App Studio'
                      : 'Resume ${summary!.title}')
                : 'Talk to Rici',
            icon: creator
                ? Icons.auto_awesome_mosaic_rounded
                : Icons.graphic_eq_rounded,
            onTap: widget.busy
                ? null
                : () async {
                    if (creator && project != null) {
                      await widget.resume(project);
                      if (mounted) _refresh();
                    } else {
                      await open(creator ? 'App Studio' : 'Live Convo');
                    }
                  },
          ),
          if (layout == HomeLayout.everyday && widget.onCompose != null) ...[
            const SizedBox(height: 12),
            OutlinedButton.icon(
              onPressed: widget.onCompose,
              style: OutlinedButton.styleFrom(
                backgroundColor: c.panel,
                foregroundColor: c.text,
                alignment: Alignment.centerLeft,
                side: BorderSide(color: c.border.withValues(alpha: .52)),
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 13,
                ),
              ),
              icon: Icon(Icons.edit_outlined, color: c.primary),
              label: const Text('Ask Korlix anything…'),
            ),
          ],
          if (creator && project != null)
            TextButton.icon(
              onPressed: widget.busy ? null : () => open('App Studio'),
              icon: const Icon(Icons.add),
              label: const Text('New project'),
            ),
          const SizedBox(height: 16),
          KorlixActionGrid(
            children: [
              for (final tool in pins)
                HubActionButton(
                  key: ValueKey('pinned-${tool.identity}'),
                  label: displayTool(tool.label),
                  subtitle: tool.group,
                  colorIdentity: tool.label,
                  icon: toolGlyph(tool.label),
                  locked: widget.locked.contains(tool.label),
                  onPressed: widget.busy ? null : () => open(tool.label),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
