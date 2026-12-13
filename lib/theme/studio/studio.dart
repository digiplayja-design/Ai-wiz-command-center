import 'package:flutter/material.dart';
import '../../navigation/home_tool_catalog.dart';
import '../../navigation/home_tool_finder.dart';
import '../korlix_appearance_picker.dart';
import '../korlix_appearance_preferences.dart';
import 'designer.dart';
import 'keys.dart';
import 'look.dart';
import 'preferences.dart';
import 'surfaces.dart';
import 'workspace.dart';

enum StudioPage {
  buttons('Buttons'),
  skins('Skins'),
  colors('Colors'),
  layouts('Templates'),
  saved('Saved'),
  designer('Rici');

  const StudioPage(this.title);
  final String title;
}

class StudioSelection {
  StudioSelection(this.look, Map<String, HubLook> profiles)
    : profiles = Map.unmodifiable(profiles);
  final HubLook look;
  final Map<String, HubLook> profiles;
}

class AppearanceStudio extends StatefulWidget {
  const AppearanceStudio({
    super.key,
    required this.initial,
    required this.tools,
    required this.suggest,
    this.start = StudioPage.buttons,
  });
  final StudioSelection initial;
  final StudioPage start;
  final List<HomeToolEntry> tools;
  final ThemeSuggestion suggest;
  @override
  State<AppearanceStudio> createState() => _AppearanceStudioState();
}

class _AppearanceStudioState extends State<AppearanceStudio> {
  late StudioSelection state = widget.initial;
  HubLook get draft => state.look;
  late StudioPage page = widget.start;
  final history = <StudioSelection>[];
  int scene = 0;
  final scroll = ScrollController();

  @override
  void dispose() {
    scroll.dispose();
    super.dispose();
  }

  void change(
    HubLook next, {
    Map<String, HubLook>? profiles,
    bool record = true,
  }) {
    setState(() {
      if (record) {
        history.add(state);
        if (history.length > 50) history.removeAt(0);
      }
      state = StudioSelection(next, profiles ?? state.profiles);
    });
  }

  void flash(String message) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  void select(StudioPage next) {
    FocusScope.of(context).unfocus();
    if (scroll.hasClients) scroll.jumpTo(0);
    setState(() => page = next);
  }

  Future<void> classic(int tab) async {
    final current = KorlixAppearanceChoice(draft.base, draft.wrapper);
    final picked = await showModalBottomSheet<KorlixAppearanceChoice>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (_) => KorlixAppearancePicker(current: current, initialTab: tab),
    );
    if (!mounted || picked == null) return;
    // The classic editor knows only the fallback IDs for a Studio look.
    final skin = tab != 0 || picked.skinId != current.skinId;
    final color = tab != 1 || picked.themeId != current.themeId;
    change(
      draft.copy(
        skin: skin ? picked.skinId : null,
        color: color ? picked.themeId : null,
        clearAccent: color,
        match: false,
      ),
    );
  }

  Future<void> saveProfile() async {
    final name = await showDialog<String>(
      context: context,
      builder: (_) => _NameDialog(used: state.profiles.keys),
    );
    if (!mounted || name == null) return;
    change(draft, profiles: {...state.profiles, name: draft});
    select(StudioPage.saved);
    flash('Tap Apply to save “$name” on this device.');
  }

  Future<void> pin(List<HomeToolEntry> list, int index) async {
    final result = await Navigator.of(context).push<HomeToolEntry>(
      MaterialPageRoute(builder: (_) => HomeToolFinder(tools: widget.tools)),
    );
    if (!mounted || result == null) return;
    final pins = list.map((t) => t.label).toList();
    final old = pins.indexOf(result.label);
    if (old >= 0) pins[old] = pins[index];
    pins[index] = result.label;
    change(draft.copy(pins: pins));
  }

  Widget heading(String title) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Text(title, style: Theme.of(context).textTheme.titleLarge),
  );
  Widget toggle(
    String label,
    bool value,
    ValueChanged<bool> on, {
    String? hint,
  }) => SwitchListTile(
    contentPadding: EdgeInsets.zero,
    title: Text(label),
    subtitle: hint == null ? null : Text(hint),
    value: value,
    onChanged: on,
  );
  Widget gallery(int index) => OutlinedButton.icon(
    onPressed: () => classic(index),
    icon: const Icon(Icons.collections_outlined),
    label: Text(
      ['Classic colors', 'Classic skins', 'Classic looks & bookmarks'][index],
    ),
  );
  Widget option(String title, bool active, Widget image, VoidCallback on) {
    final c = Theme.of(context).colorScheme;
    return Semantics(
      button: true,
      selected: active,
      label: title,
      child: Material(
        color: active ? c.primary.withValues(alpha: .09) : c.surface,
        shape: RoundedRectangleBorder(
          side: BorderSide(
            width: active ? 2 : 1,
            color: active ? c.primary : c.outline.withValues(alpha: .5),
          ),
          borderRadius: BorderRadius.circular(18),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: on,
          child: ExcludeSemantics(
            child: Padding(
              padding: const EdgeInsets.all(8),
              child: Column(
                children: [
                  IgnorePointer(child: ExcludeFocus(child: image)),
                  const SizedBox(height: 7),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (active) ...[
                        Icon(
                          Icons.check_circle_rounded,
                          color: c.primary,
                          size: 18,
                        ),
                        const SizedBox(width: 4),
                      ],
                      Flexible(
                        child: Text(
                          title,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w700,
                            color: active ? c.primary : c.onSurface,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget grid(List<Widget> children) => LayoutBuilder(
    builder: (ctx, b) {
      final count = (b.maxWidth / (MediaQuery.textScalerOf(ctx).scale(135)))
          .floor()
          .clamp(1, 2);
      return Wrap(
        runSpacing: 10,
        spacing: 10,
        children: [
          for (final child in children)
            SizedBox(
              width: (b.maxWidth - (count - 1) * 10) / count,
              child: child,
            ),
        ],
      );
    },
  );

  List<Widget> get controls {
    final pins = layoutTools(draft, widget.tools);
    switch (page) {
      case StudioPage.buttons:
        return [
          heading('Button style'),
          grid([
            for (final finish in KeyFinish.values)
              option(
                finish.title,
                draft.keys == finish,
                SizedBox(
                  height: 104,
                  child: FittedBox(
                    child: SizedBox(
                      width: 149,
                      height: 116,
                      child: HubLookScope(
                        look: draft.copy(keys: finish),
                        child: MediaQuery.withNoTextScaling(
                          child: HubActionButton(
                            label: 'Upload',
                            icon: Icons.upload_rounded,
                            onPressed: () {},
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                () => change(draft.copy(keys: finish)),
              ),
          ]),
          const SizedBox(height: 6),
          toggle(
            'Show button descriptions',
            draft.subtitles,
            (v) => change(draft.copy(subtitles: v)),
          ),
          toggle(
            'Button motion',
            draft.motion,
            (v) => change(draft.copy(motion: v)),
            hint: 'Respects Reduce Motion on this device.',
          ),
          const Text(
            'Each tool keeps its own color. High contrast uses simplified controls.',
          ),
        ];
      case StudioPage.skins:
        return [
          heading('Screen skins'),
          grid([
            for (final s in StudioSkin.values)
              option(
                s.title,
                s == draft.material,
                ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: AspectRatio(aspectRatio: 1.65, child: SkinArt(s)),
                ),
                () => change(draft.chooseSkin(s.id)),
              ),
          ]),
          toggle('Use the skin’s matching colors', draft.match, (v) {
            final next = draft.copy(match: v);
            change(v ? next.chooseSkin(draft.skin) : next);
          }),
          Text('Skin intensity · ${draft.intensity}%'),
          Slider(
            min: 0,
            max: 100,
            divisions: 100,
            value: draft.intensity.toDouble(),
            onChangeStart: (_) => change(draft),
            onChanged: (v) =>
                change(draft.copy(intensity: v.round()), record: false),
          ),
          toggle(
            'Holiday Silk in December',
            draft.december,
            (v) => change(draft.copy(december: v)),
            hint:
                'Switch to Holiday Silk and Cranberry every December. Restore my regular look on January 1.',
          ),
          gallery(1),
        ];
      case StudioPage.colors:
        return [
          heading('Color palettes'),
          grid([
            for (final e in colorways.entries)
              option(
                e.value.name,
                e.key == draft.color,
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: SizedBox(
                    height: 38,
                    child: Row(
                      children: [
                        for (final n in [
                          e.value.background,
                          e.value.accent,
                          e.value.ink,
                          e.value.muted,
                        ])
                          Expanded(
                            child: ColoredBox(
                              color: Color(n),
                              child: const SizedBox.expand(),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                () => change(draft.chooseColor(e.key)),
              ),
          ]),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.colorize_outlined),
            onPressed: () async {
              final accent = await showDialog<Color>(
                context: context,
                builder: (_) => _AccentDialog(look: draft),
              );
              if (mounted && accent != null) {
                change(draft.copy(accent: accent.toARGB32(), match: false));
              }
            },
            label: Text('Custom accent · ${rgbText(draft.palette.primary)}'),
          ),
          if (draft.accent != null)
            TextButton(
              onPressed: () => change(draft.copy(clearAccent: true)),
              child: const Text('Restore palette accent'),
            ),
          gallery(0),
        ];
      case StudioPage.layouts:
        return [
          heading('Home templates'),
          for (final l in [...HomeLayout.values.skip(1), HomeLayout.original])
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(l.title),
              subtitle: Text(l.detail),
              selected: l == draft.layout,
              leading: Icon(
                l == draft.layout
                    ? Icons.radio_button_checked
                    : Icons.radio_button_off,
              ),
              onTap: () {
                if (l != draft.layout) {
                  setState(() => scene = 0);
                  change(draft.copy(layout: l, pins: const []));
                }
              },
            ),
          if (draft.layout != HomeLayout.original) ...[
            const Divider(),
            heading('Pinned tools'),
            const Text(
              'Choose a tool to replace it. Pick another pinned tool to swap positions.',
            ),
            for (final (i, t) in pins.indexed)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(toolGlyph(t.label)),
                title: Text('${i + 1}. ${displayTool(t.label)}'),
                trailing: const Icon(Icons.swap_horiz_rounded),
                onTap: () => pin(pins, i),
              ),
            TextButton(
              onPressed: () => change(draft.copy(pins: const [])),
              child: const Text('Restore default tools'),
            ),
          ],
          gallery(2),
        ];
      case StudioPage.saved:
        return [
          heading('My looks'),
          const Text(
            'Save your buttons, skin, colors, home template and pins together on this device. Tap Apply to keep your changes.',
          ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            icon: const Icon(Icons.bookmark_add_outlined),
            onPressed: saveProfile,
            label: const Text('Save current look'),
          ),
          for (final e in state.profiles.entries)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(e.key),
              subtitle: Text(
                '${e.value.keys.title} · ${e.value.skinName} · ${e.value.palette.label} · ${e.value.layout.title}',
              ),
              leading: Icon(Icons.circle, color: e.value.palette.primary),
              onTap: () {
                change(e.value);
                flash('Previewing ${e.key}');
              },
              trailing: IconButton(
                tooltip: 'Remove ${e.key}',
                icon: const Icon(Icons.delete_outline),
                onPressed: () =>
                    change(draft, profiles: {...state.profiles}..remove(e.key)),
              ),
            ),
          const SizedBox(height: 10),
          gallery(2),
        ];
      case StudioPage.designer:
        return [
          ThemeDesigner(
            look: draft,
            suggest: widget.suggest,
            onPreview: change,
          ),
        ];
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheduled = draft.scheduled(DateTime.now());
    final preview = Column(
      children: [
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 3,
          children: [
            for (final (i, title) in ['Home', 'Chat', 'Tools'].indexed)
              TextButton(
                style: TextButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  backgroundColor: i == scene
                      ? Theme.of(
                          context,
                        ).colorScheme.primary.withValues(alpha: .12)
                      : null,
                ),
                onPressed: () => setState(() => scene = i),
                child: Text(title),
              ),
          ],
        ),
        Expanded(
          child: ClipRRect(
            borderRadius: BorderRadius.circular(18),
            child: _Preview(look: draft, tools: widget.tools, scene: scene),
          ),
        ),
      ],
    );
    final editor = Column(
      children: [
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(
            children: [
              for (final section in StudioPage.values)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    label: Text(section.title),
                    selected: page == section,
                    selectedColor: Theme.of(context).colorScheme.primary,
                    labelStyle: TextStyle(
                      color: page == section
                          ? Theme.of(context).colorScheme.onPrimary
                          : Theme.of(context).colorScheme.onSurface,
                      fontWeight: page == section
                          ? FontWeight.w700
                          : FontWeight.w500,
                    ),
                    showCheckmark: false,
                    onSelected: (_) => select(section),
                  ),
                ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            controller: scroll,
            padding: const EdgeInsets.symmetric(vertical: 12),
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            children: [
              if (!identical(scheduled, draft))
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text(
                    'Holiday Silk is scheduled for December. You’re editing your regular look.',
                  ),
                  onTap: () => select(StudioPage.skins),
                  trailing: const Icon(Icons.calendar_month_outlined),
                ),
              ...controls,
            ],
          ),
        ),
      ],
    );
    return Scaffold(
      appBar: AppBar(
        leading: const CloseButton(),
        title: const FittedBox(
          fit: BoxFit.scaleDown,
          child: Text('Appearance Studio'),
        ),
        actions: [
          IconButton(
            tooltip: 'Undo',
            onPressed: history.isEmpty
                ? null
                : () => setState(() => state = history.removeLast()),
            icon: const Icon(Icons.undo),
          ),
          IconButton(
            tooltip: 'Save look',
            onPressed: saveProfile,
            icon: const Icon(Icons.bookmark_add_outlined),
          ),
        ],
      ),
      bottomNavigationBar: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 6, 14, 8),
          child: Row(
            children: [
              TextButton(
                onPressed: () => change(const HubLook()),
                child: const Text('Reset'),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: FilledButton.icon(
                  icon: const Icon(Icons.check),
                  label: const Text('Apply'),
                  onPressed: () => Navigator.of(context).pop(state),
                ),
              ),
            ],
          ),
        ),
      ),
      body: SafeArea(
        bottom: false,
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 1150),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14),
              child: LayoutBuilder(
                builder: (ctx, box) {
                  if (box.maxWidth >= 810 && box.maxHeight > 380) {
                    return Row(
                      children: [
                        Expanded(child: preview),
                        const SizedBox(width: 28),
                        Expanded(child: editor),
                      ],
                    );
                  }
                  return Column(
                    children: [
                      if (box.maxHeight >= 405 &&
                          MediaQuery.textScalerOf(ctx).scale(15) < 26)
                        SizedBox(
                          height: (box.maxHeight * .41).clamp(160, 330),
                          child: preview,
                        ),
                      Expanded(child: editor),
                    ],
                  );
                },
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Preview extends StatelessWidget {
  const _Preview({
    required this.look,
    required this.tools,
    required this.scene,
  });
  final HubLook look;
  final List<HomeToolEntry> tools;
  final int scene;
  @override
  Widget build(BuildContext context) {
    final c = look.palette;
    final pins = layoutTools(look, tools).map((t) => t.label).toList();
    final buttons = scene == 2 || look.layout == HomeLayout.original
        ? pinDefaults[HomeLayout.original]!
        : pins;
    final home = scene == 0;
    final creator = look.layout == HomeLayout.creator;
    final wide = MediaQuery.sizeOf(context).width >= 838;
    Widget group = Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var i = 0; i < buttons.length; i += 2)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: SizedBox(
              height: 116,
              child: Row(
                children: [
                  for (final name in buttons.skip(i).take(2))
                    Expanded(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 4),
                        child: HubActionButton(
                          label: displayTool(name),
                          colorIdentity: name,
                          icon: toolGlyph(name),
                          subtitle: tools
                              .where((tool) => tool.label == name)
                              .firstOrNull
                              ?.group,
                          onPressed: () {},
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
      ],
    );
    Widget bubble(String text, bool mine) => Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 12),
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
          color: mine ? c.primary : c.panel,
          borderRadius: BorderRadius.circular(22),
        ),
        child: Text(
          text,
          style: TextStyle(color: mine ? c.textOnAccent : c.text, fontSize: 19),
        ),
      ),
    );
    final title = scene == 1
        ? 'Rici'
        : home
        ? look.layout.title
        : 'Start here';
    final header = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 10, left: 6),
          child: Text(
            title,
            style: TextStyle(
              fontSize: 24,
              color: c.text,
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
        if (home)
          StudioHero(
            look: look,
            onTap: () {},
            label: creator ? 'Open App Studio' : 'Talk to Rici',
            icon: creator
                ? Icons.auto_awesome_mosaic_rounded
                : Icons.graphic_eq_rounded,
          ),
      ],
    );
    return Semantics(
      label:
          'Preview of ${look.skinName}, ${c.label}, ${look.keys.title}, $title',
      child: ExcludeSemantics(
        child: IgnorePointer(
          child: ExcludeFocus(
            child: Theme(
              data: look.theme,
              child: HubLookScope(
                look: look,
                child: MediaQuery.withNoTextScaling(
                  child: StudioBackdrop(
                    look: look,
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.all(8),
                        child: FittedBox(
                          fit: BoxFit.contain,
                          child: SizedBox(
                            width: home && !wide ? 660 : 360,
                            child: scene == 1
                                ? Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      header,
                                      bubble('What’s on my calendar?', true),
                                      bubble(
                                        'Your next meeting is at 2 PM.',
                                        false,
                                      ),
                                      bubble('Help me prepare.', true),
                                    ],
                                  )
                                : home && !wide
                                ? Row(
                                    children: [
                                      Expanded(child: header),
                                      const SizedBox(width: 16),
                                      Expanded(child: group),
                                    ],
                                  )
                                : Column(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      header,
                                      const SizedBox(height: 10),
                                      group,
                                    ],
                                  ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _NameDialog extends StatefulWidget {
  const _NameDialog({required this.used});
  final Iterable<String> used;
  @override
  State<_NameDialog> createState() => _NameDialogState();
}

class _NameDialogState extends State<_NameDialog> {
  String name = '';
  @override
  Widget build(BuildContext context) {
    final replace = widget.used.contains(name);
    final full = widget.used.length >= HubAppearance.profileLimit && !replace;
    return AlertDialog(
      title: const Text('Save a look'),
      scrollable: true,
      content: TextField(
        autofocus: true,
        maxLength: 40,
        onChanged: (s) => setState(() => name = s.trim()),
        decoration: InputDecoration(
          labelText: 'Name',
          errorText: full ? 'Remove or replace an existing look.' : null,
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: name.isEmpty || full
              ? null
              : () => Navigator.pop(context, name),
          child: Text(replace ? 'Replace' : 'Save'),
        ),
      ],
    );
  }
}

class _AccentDialog extends StatefulWidget {
  const _AccentDialog({required this.look});
  final HubLook look;
  @override
  State<_AccentDialog> createState() => _AccentDialogState();
}

class _AccentDialogState extends State<_AccentDialog> {
  late final field = TextEditingController(text: rgbText(hsv.toColor()));
  late HSVColor hsv = HSVColor.fromColor(
    widget.look.accent == null
        ? widget.look.palette.primary
        : Color(widget.look.accent!),
  );
  void update(HSVColor next) => setState(() {
    hsv = next;
    field.text = rgbText(hsv.toColor());
  });
  Widget square() => SizedBox(
    height: 134,
    child: LayoutBuilder(
      builder: (context, b) {
        void position(Offset point) {
          final saturation = (point.dx / b.maxWidth).clamp(0.0, 1.0);
          final value = 1 - (point.dy / b.maxHeight).clamp(0.0, 1.0);
          update(hsv.withSaturation(saturation).withValue(value));
        }

        return GestureDetector(
          onPanDown: (e) => position(e.localPosition),
          onPanUpdate: (e) => position(e.localPosition),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: Stack(
              fit: StackFit.expand,
              children: [
                DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      colors: [
                        Colors.white,
                        HSVColor.fromAHSV(1, hsv.hue, 1, 1).toColor(),
                      ],
                    ),
                  ),
                ),
                const DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Color(0x00000000), Colors.black],
                    ),
                  ),
                ),
                Positioned(
                  left: (b.maxWidth - 18) * hsv.saturation,
                  top: (b.maxHeight - 18) * (1 - hsv.value),
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: Colors.white, width: 2),
                      color: hsv.toColor(),
                      boxShadow: const [
                        BoxShadow(blurRadius: 3, color: Colors.black54),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
  @override
  void dispose() {
    field.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final color = parseAccent(field.text);
    final actual = studioPalette(widget.look.color, color);
    return AlertDialog(
      scrollable: true,
      title: const Text('Custom accent'),
      content: SizedBox(
        width: 330,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              decoration: BoxDecoration(
                color: actual.primary,
                borderRadius: BorderRadius.circular(15),
              ),
              padding: const EdgeInsets.all(16),
              child: Text(
                'Used in app · ${rgbText(actual.primary)}',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: actual.textOnAccent,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: field,
              decoration: InputDecoration(
                labelText: 'Hex color',
                errorText: color == null
                    ? 'Enter six hex digits, like #00716D'
                    : null,
              ),
              onChanged: (v) => setState(() {
                final c = parseAccent(v);
                if (c != null) hsv = HSVColor.fromColor(c);
              }),
            ),
            const SizedBox(height: 12),
            square(),
            Slider(
              max: 360,
              value: hsv.hue,
              semanticFormatterCallback: (v) => 'Hue ${v.round()} degrees',
              activeColor: HSVColor.fromAHSV(1, hsv.hue, .85, .8).toColor(),
              onChanged: (v) => update(hsv.withHue(v)),
            ),
            const Text(
              'Korlix adjusts lightness to keep labels readable. Tool buttons keep their own colors.',
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: color == null ? null : () => Navigator.pop(context, color),
          child: const Text('Preview'),
        ),
      ],
    );
  }
}
