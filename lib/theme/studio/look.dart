import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../korlix_screen_skin.dart';
import '../korlix_theme.dart';

enum KeyFinish {
  crystal('Crystal Keys'),
  neon('Neon Edge'),
  orbit('Orbit'),
  porcelain('Porcelain');

  const KeyFinish(this.title);
  final String title;
}

enum HomeLayout {
  original('Original', 'Keep the full Korlix home in its original order.'),
  everyday('Everyday', 'Talk to Rici and open your four favorite tools.'),
  sales('Sales desk', 'Start with contacts, follow-ups and meetings.'),
  creator('Creator', 'Start a design, build an app or create music.');

  const HomeLayout(this.title, this.detail);
  final String title, detail;
}

enum StudioSkin {
  pearl('Pearl Glass', 'lagoon', 'glass'),
  midnight('Midnight Gold', 'champagne', 'contour'),
  silk('Holiday Silk', 'cranberry', 'ribbon'),
  flow('Prism Flow', 'ultraviolet', 'prism');

  const StudioSkin(this.title, this.palette, this.wrapper);
  final String title, palette, wrapper;
  String get id => 'studio_$name';
  static StudioSkin? forId(String id) =>
      values.where((e) => e.id == id).firstOrNull;
}

/// Each studio colorway has a compatible legacy base for older feature screens.
/// Accent and background are separate from the fixed feature colors on keys.
class Colorway {
  const Colorway(
    this.name,
    this.base,
    this.background,
    this.panel,
    this.accent,
    this.ink,
    this.muted,
  );
  final String name, base;
  final int background, panel, accent, ink, muted;
}

const colorways = <String, Colorway>{
  'lagoon': Colorway(
    'Lagoon',
    'frosted_blue',
    0xffeffafd,
    0xffffffff,
    0xff00716d,
    0xff102b42,
    0xff485e71,
  ),
  'champagne': Colorway(
    'Champagne',
    'ultra_gold',
    0xff101110,
    0xff1b1b1b,
    0xfff3c675,
    0xfffff8e9,
    0xffccc5b8,
  ),
  'cranberry': Colorway(
    'Cranberry',
    'christmas_red',
    0xfffff9f7,
    0xffffffff,
    0xffac092c,
    0xff4c1220,
    0xff74515a,
  ),
  'ultraviolet': Colorway(
    'Ultraviolet',
    'korlix_blue',
    0xff110e29,
    0xff211d40,
    0xffc5aeff,
    0xfffaf8ff,
    0xffcec9e6,
  ),
  'paper': Colorway(
    'Paper White',
    'pure_white',
    0xffffffff,
    0xffffffff,
    0xff173653,
    0xff132239,
    0xff516475,
  ),
  'tide': Colorway(
    'Night Tide',
    'ocean_blue',
    0xff071b27,
    0xff0f2935,
    0xff66eedf,
    0xffefffff,
    0xffb3cdd8,
  ),
  'evergreen': Colorway(
    'Evergreen',
    'winter_evergreen',
    0xff0b251f,
    0xff14332d,
    0xfff6d895,
    0xfffffbee,
    0xffbad5c7,
  ),
  'cobalt': Colorway(
    'Cobalt',
    'pure_white',
    0xfff3f7ff,
    0xffffffff,
    0xff154cbf,
    0xff102958,
    0xff485c78,
  ),
};

double studioContrast(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return (math.max(x, y) + .05) / (math.min(x, y) + .05);
}

String rgbText(Color color) =>
    '#${(color.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0').toUpperCase()}';
Color? parseAccent(String value) {
  final s = value.trim().replaceFirst(RegExp('^#'), '');
  return RegExp(r'^[0-9a-fA-F]{6}$').hasMatch(s)
      ? Color(0xff000000 | int.parse(s, radix: 16))
      : null;
}

Color _safeAccent(Color requested, Color ink, List<Color> surfaces) {
  final bg = surfaces.map((e) => e.computeLuminance()).toList();
  for (var step = 0; step <= 100; step++) {
    final c = Color.lerp(requested, ink, step / 100)!;
    final l = c.computeLuminance();
    if (bg.every(
      (b) => (math.max(l, b) + .05) / (math.min(l, b) + .05) >= 4.5,
    )) {
      return c;
    }
  }
  return ink;
}

KorlixSkinPalette studioPalette(String id, [Color? custom]) {
  final way = colorways[id];
  final base = korlixSkinPaletteFor(way?.base ?? id);
  if (way == null && custom == null) return base;
  final paper = way == null ? base.panel : Color(way.panel);
  final bg = way == null ? base.backgroundMid : Color(way.background);
  final ink = way == null ? base.text : Color(way.ink);
  final muted = way == null ? base.mutedText : Color(way.muted);
  final desired = custom ?? (way == null ? base.primary : Color(way.accent));
  final soft = way == null ? base.panelSoft : Color.lerp(paper, bg, .67)!;
  final surfaces = [
    paper,
    bg,
    soft,
    if (way == null) ...[
      base.backgroundBottom,
      base.backgroundTop,
      base.panelDeep,
      base.buttonFill,
      base.inputFill,
    ],
  ];
  final primary = _safeAccent(desired, ink, surfaces);
  final on = studioContrast(primary, Colors.white) >= 4.5
      ? Colors.white
      : Colors.black;
  final quiet = way == null ? muted : _safeAccent(muted, ink, surfaces);
  return KorlixSkinPalette(
    id: base.id,
    label: way?.name ?? base.label,
    isLight: base.isLight,
    backgroundTop: way == null ? base.backgroundTop : bg,
    backgroundMid: bg,
    backgroundBottom: way == null ? base.backgroundBottom : soft,
    panel: paper,
    panelSoft: soft,
    panelDeep: way == null ? base.panelDeep : soft,
    inputFill: way == null ? base.inputFill : paper,
    buttonFill: way == null ? base.buttonFill : soft,
    primary: primary,
    secondary: way == null ? base.secondary : quiet,
    tertiary: way == null ? base.tertiary : primary,
    border: way == null ? base.border : Color.lerp(ink, paper, .53)!,
    glow: primary,
    text: ink,
    mutedText: quiet,
    hintText: way == null ? base.hintText : quiet,
    textOnAccent: on,
    success: _safeAccent(base.success, ink, surfaces),
    danger: _safeAccent(base.danger, ink, surfaces),
    premium: _safeAccent(base.premium, ink, surfaces),
  );
}

@immutable
class HubLook {
  const HubLook({
    this.color = 'lagoon',
    this.skin = 'studio_pearl',
    this.keys = KeyFinish.crystal,
    this.layout = HomeLayout.everyday,
    this.accent,
    this.intensity = 100,
    this.match = true,
    this.subtitles = false,
    this.motion = true,
    this.pins = const [],
    this.december = false,
  });
  final String color, skin;
  final KeyFinish keys;
  final HomeLayout layout;
  final int? accent;
  final int intensity;
  final bool match, subtitles, motion, december;
  final List<String> pins;
  StudioSkin? get material => StudioSkin.forId(skin);
  String get skinName => material?.title ?? korlixScreenSkinLabel(skin);
  String get base => colorways[color]?.base ?? color;
  String get wrapper => material?.wrapper ?? skin;
  KorlixSkinPalette get palette =>
      studioPalette(color, accent == null ? null : Color(accent!));
  ThemeData get theme => korlixBuildTheme(
    base,
    palette: colorways.containsKey(color) || accent != null ? palette : null,
  );
  HubLook copy({
    String? color,
    String? skin,
    KeyFinish? keys,
    HomeLayout? layout,
    int? accent,
    bool clearAccent = false,
    int? intensity,
    bool? match,
    bool? subtitles,
    bool? motion,
    List<String>? pins,
    bool? december,
  }) => HubLook(
    color: color ?? this.color,
    skin: skin ?? this.skin,
    keys: keys ?? this.keys,
    layout: layout ?? this.layout,
    accent: clearAccent ? null : (accent ?? this.accent),
    intensity: (intensity ?? this.intensity).clamp(0, 100),
    match: match ?? this.match,
    subtitles: subtitles ?? this.subtitles,
    motion: motion ?? this.motion,
    pins: pins == null ? this.pins : List.unmodifiable(pins.take(4)),
    december: december ?? this.december,
  );
  HubLook chooseSkin(String id) {
    final material = StudioSkin.forId(id);
    if (material == null) return copy(skin: korlixNormalizeScreenSkin(id));
    return copy(
      skin: id,
      color: match ? material.palette : null,
      clearAccent: match,
    );
  }

  HubLook chooseColor(String id) =>
      copy(color: id, match: false, clearAccent: true);
  HubLook scheduled(DateTime local) => december && local.month == 12
      ? copy(
          color: 'cranberry',
          skin: 'studio_silk',
          clearAccent: true,
          intensity: 100,
        )
      : this;
  Map<String, Object?> toJson() => {
    'color': color,
    'skin': skin,
    'keys': keys.name,
    'layout': layout.name,
    'accent': accent,
    'intensity': intensity,
    'match': match,
    'subtitles': subtitles,
    'motion': motion,
    'pins': pins,
    'december': december,
  };
  static bool hasPalette(Object? id) =>
      id is String &&
      (colorways.containsKey(id) || korlixThemeIds.contains(id));
  static bool hasSkin(Object? id) =>
      id is String &&
      (StudioSkin.forId(id) != null || korlixScreenSkinIds.contains(id));
  static HubLook? decode(Object? data) {
    if (data is! Map || !hasPalette(data['color']) || !hasSkin(data['skin'])) {
      return null;
    }
    final a = data['accent'], amount = data['intensity'], raw = data['pins'];
    return HubLook(
      color: data['color'],
      skin: data['skin'],
      keys:
          KeyFinish.values.where((k) => k.name == data['keys']).firstOrNull ??
          KeyFinish.crystal,
      layout:
          HomeLayout.values
              .where((k) => k.name == data['layout'])
              .firstOrNull ??
          HomeLayout.original,
      accent: a is int && a >= 0xff000000 && a <= 0xffffffff ? a : null,
      intensity: amount is int ? amount.clamp(0, 100) : 100,
      match: data['match'] == true,
      subtitles: data['subtitles'] == true,
      motion: data['motion'] != false,
      december: data['december'] == true,
      pins: List.unmodifiable(
        raw is List
            ? raw
                  .whereType<String>()
                  .where((e) => e.isNotEmpty && e.length < 100)
                  .toSet()
                  .take(4)
            : const <String>[],
      ),
    );
  }
}

class HubLookScope extends InheritedWidget {
  const HubLookScope({super.key, required this.look, required super.child});
  final HubLook look;
  static HubLook? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<HubLookScope>()?.look;
  @override
  bool updateShouldNotify(HubLookScope oldWidget) => look != oldWidget.look;
}
